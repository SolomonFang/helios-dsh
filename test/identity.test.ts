import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadResolvedConfig } from '../src/config.js'
import { cardCheckConfigSchema } from '../src/domain.js'
import { checkRequirementCard, titlesMatch } from '../src/card-check.js'
import { DEFAULT_IDENTITY_PATTERN, compileIdentityPattern, expandBranchCandidates, findIssueNumber, parseIdentityInput, parseRequirementIdentity } from '../src/identity.js'
import { isAncestor, resolveBaselineBranch } from '../src/identity-git.js'
import { publicRun } from '../src/format.js'
import { HeliosService } from '../src/runner.js'
import { makeRun, startTestRun } from './helpers.js'

const title = 'er-1002【260100】【APP】示例功能显示优化'

describe('requirement identity parsing', () => {
  it('reads the default title grammar', () => {
    expect(parseRequirementIdentity(title)).toEqual({
      requirementId: 'er-1002',
      iterationId: '260100',
      platform: 'APP',
      title: '示例功能显示优化',
    })
  })

  it('scans past leading context lines', () => {
    const text = ['请处理下面这个需求：', '', title, '', '背景说明'].join('\n')
    expect(parseRequirementIdentity(text)?.requirementId).toBe('er-1002')
  })

  it('falls back to labelled ids when the title grammar does not match', () => {
    const text = ['优化 tab 显示', '需求号：er-1002', '迭代号：260100'].join('\n')
    expect(parseRequirementIdentity(text)).toMatchObject({ requirementId: 'er-1002', iterationId: '260100' })
  })

  it('accepts real requirement titles with a spaced or embedded identity', () => {
    expect(parseRequirementIdentity('er-212158 【270115】【中控 后端】支持解析波兰电子发票xml文件-丁浩')).toEqual({
      requirementId: 'er-212158',
      iterationId: '270115',
      platform: '中控 后端',
      title: '支持解析波兰电子发票xml文件-丁浩',
    })
    expect(parseRequirementIdentity('需求单：er-210857 【270115】【APP】新老账本添加入口显示优化（提出人：李娜娜）')).toEqual({
      requirementId: 'er-210857',
      iterationId: '270115',
      platform: 'APP',
      title: '新老账本添加入口显示优化（提出人：李娜娜）',
    })
    expect(parseRequirementIdentity('- 标题：er-210857-【270115】【APP】标题')).toMatchObject({
      requirementId: 'er-210857', iterationId: '270115', platform: 'APP', title: '标题',
    })
  })

  it('combines an issue number and iteration title written on separate lines', () => {
    const text = [
      '开始需求 er-210907。',
      '',
      '- 编号：er-210907',
      '- 标题：【270115】【APP】账本动画效果优化-马永康',
    ].join('\n')
    expect(parseRequirementIdentity(text)).toEqual({
      requirementId: 'er-210907',
      iterationId: '270115',
      platform: 'APP',
      title: '账本动画效果优化-马永康',
    })
  })

  it('does not guess when cross-line identity candidates are ambiguous', () => {
    expect(parseRequirementIdentity([
      '处理 er-210907 与 er-210908',
      '【270115】【APP】标题甲',
      '【270116】【APP】标题乙',
    ].join('\n'))).toBeUndefined()
    expect(parseRequirementIdentity([
      '处理 er-210907',
      '【270115】【APP】标题甲',
      '【270115】【H5】标题乙',
    ].join('\n'))).toBeUndefined()
  })

  it('validates the structured requirement-card fields extracted by the calling AI', () => {
    expect(parseIdentityInput(undefined)).toBeUndefined()
    expect(parseIdentityInput({})).toBeUndefined()
    expect(parseIdentityInput({
      requirementId: ' ER-212158 ',
      iterationId: ' 270115 ',
      title: ' 支持解析波兰电子发票xml文件-丁浩 ',
      platform: ' 中控 后端 ',
    })).toEqual({
      requirementId: 'er-212158',
      iterationId: '270115',
      platform: '中控 后端',
      title: '支持解析波兰电子发票xml文件-丁浩',
    })
    expect(() => parseIdentityInput({ requirementId: 'er-212158' })).toThrow(/together/)
    expect(() => parseIdentityInput({ requirementId: 'er-212158', iterationId: '270115' })).toThrow(/requirement_title/)
    expect(() => parseIdentityInput({ requirementId: '212158', iterationId: '270115', title: '标题' })).toThrow(/er-123456/)
    expect(() => parseIdentityInput({ requirementId: 'er-212158', iterationId: '2701', title: '标题' })).toThrow(/6 digits/)
  })

  it('rejects ids that do not match the expected shape', () => {
    expect(parseRequirementIdentity('er-1002【2701】【APP】标题')).toBeUndefined()
    expect(parseRequirementIdentity('ER_1002【260100】【APP】标题')).toBeUndefined()
    expect(parseRequirementIdentity('随便一段任务描述')).toBeUndefined()
  })

  it('compiles a custom pattern and rejects one without the required groups', () => {
    const custom = '^\\[(?<req>[a-z]+-[0-9]+)\\]\\[(?<iter>[0-9]{6})\\] (?<title>.+)$'
    expect(parseRequirementIdentity('[er-1][260100] 标题', custom)).toMatchObject({ requirementId: 'er-1', iterationId: '260100', title: '标题' })
    expect(() => compileIdentityPattern('^(?<title>.+)$')).toThrow(/missing named group/)
    expect(() => compileIdentityPattern('^(?<req>.+$')).toThrow(/Invalid identity.titlePattern/)
  })

  it('expands branch candidates and removes duplicates', () => {
    const identity = parseRequirementIdentity(title)
    expect(identity).toBeTruthy()
    expect(expandBranchCandidates(identity!, ['master-{iter}-fast', 'master-{iter}', 'release/{iter}', 'master-{iter}']))
      .toEqual(['master-260100-fast', 'master-260100', 'release/260100'])
  })
})

describe('baseline branch resolution', () => {
  let root = ''
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-identity-'))
    git(root, 'init', '-q', '-b', 'main')
    git(root, 'config', 'user.email', 'test@example.com')
    git(root, 'config', 'user.name', 'test')
    writeFileSync(join(root, 'file.txt'), 'one')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'init')
  })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  it('returns the single matching branch', async () => {
    git(root, 'branch', 'master-260100-fast')
    const resolved = await resolveBaselineBranch(root, ['master-260100-fast', 'master-260100'])
    expect(resolved.branch).toBe('master-260100-fast')
  })

  it('reports ambiguity instead of guessing', async () => {
    git(root, 'branch', 'master-260100-fast')
    git(root, 'branch', 'master-260100')
    const resolved = await resolveBaselineBranch(root, ['master-260100-fast', 'master-260100'])
    expect(resolved.branch).toBeUndefined()
    expect(resolved.matches).toEqual(['master-260100', 'master-260100-fast'])
  })

  it('reports no match and non-repository directories', async () => {
    expect((await resolveBaselineBranch(root, ['release/260100'])).matches).toEqual([])
    const plain = mkdtempSync(join(tmpdir(), 'helios-nogit-'))
    try {
      expect((await resolveBaselineBranch(plain, ['release/260100'])).error).toBe('not a Git work tree')
    } finally { rmSync(plain, { recursive: true, force: true }) }
  })

  it('answers ancestry questions', async () => {
    git(root, 'branch', 'side')
    expect(await isAncestor(root, 'main')).toBe(true)
    git(root, 'checkout', '-q', 'side')
    writeFileSync(join(root, 'side.txt'), 'side')
    git(root, 'add', '.')
    git(root, 'commit', '-q', '-m', 'side')
    expect(await isAncestor(root, 'main')).toBe(true)
    git(root, 'checkout', '-q', 'main')
    expect(await isAncestor(root, 'side')).toBe(false)
  })
})

describe('identity configuration', () => {
  let root = ''
  let home = ''
  let project = ''
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-identity-config-'))
    home = join(root, 'home')
    project = join(root, 'project')
    mkdirSync(home, { recursive: true })
    mkdirSync(project, { recursive: true })
    process.env.DSH_HOME = home
  })
  afterEach(() => {
    delete process.env.DSH_HOME
    rmSync(root, { recursive: true, force: true })
  })

  it('applies built-in identity defaults', () => {
    const config = loadResolvedConfig(project)
    expect(config.identity).toEqual({
      require: false,
      titlePattern: DEFAULT_IDENTITY_PATTERN,
      branchPatterns: ['master-{iter}-fast', 'master-{iter}', 'release/{iter}'],
      baseline: 'warn',
      cardCheck: {
        enabled: false,
        command: [],
        project: 'default',
        timeoutMs: 30000,
        mismatch: 'warn',
      },
    })
  })

  it('merges a partial identity override without dropping defaults', () => {
    writeFileSync(join(project, '.helios.yml'), ['identity:', '  require: true', '  baseline: block', '  branchPatterns: ["release/{iter}"]'].join('\n'))
    const config = loadResolvedConfig(project)
    expect(config.identity.require).toBe(true)
    expect(config.identity.baseline).toBe('block')
    expect(config.identity.branchPatterns).toEqual(['release/{iter}'])
    expect(config.identity.titlePattern).toBe(DEFAULT_IDENTITY_PATTERN)
  })

  it('rejects an invalid title pattern at load time', () => {
    writeFileSync(join(project, '.helios.yml'), ['identity:', '  titlePattern: "^(?<title>.+)$"'].join('\n'))
    expect(() => loadResolvedConfig(project)).toThrow(/missing named group/)
  })
})

describe('issue number fallback', () => {
  it('finds the issue number in free text', () => {
    expect(findIssueNumber('修复缺陷：er-1001 现象：城市显示错误')).toBe('er-1001')
    expect(findIssueNumber('bug-12345')).toBe('bug-12345')
  })

  it('ignores ids that are not issue-shaped', () => {
    expect(findIssueNumber('master-260100 分支上的问题')).toBeUndefined()
    expect(findIssueNumber('版本 er-1')).toBeUndefined()
    expect(findIssueNumber('example-refactoring-v2')).toBeUndefined()
  })
})

describe('identity at run start', () => {
  let root = ''
  let workspace = ''
  let previousHome: string | undefined
  let service: HeliosService | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-identity-run-'))
    workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
  })
  afterEach(() => {
    service?.store.close()
    service = undefined
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  })

  function setup(): Agent {
    const agent = { session: { id: 'session-identity', header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('subagents', { rootOf: () => agent, startActivation: async () => { throw new Error('not expected') } } as unknown as Context['subagents'])
    service = new HeliosService(ctx, { isolationEnabled: () => false })
    return agent
  }

  it('blocks the run when card verification is enabled without a command', async () => {
    writeFileSync(join(workspace, '.helios.yml'), ['identity:', '  cardCheck:', '    enabled: true'].join('\n'))
    const agent = setup()
    await expect(startTestRun(service!, agent, title)).rejects.toThrow(/需求卡校验失败/)
  })

  it('requires a role and a base branch before creating a run', async () => {
    const agent = setup()
    await expect(service!.start(agent, title)).rejects.toThrow(/必须确认当前用户角色/)
    await expect(service!.start(agent, title, 'default', undefined, { role: 'qa', baseBranch: 'main' })).rejects.toThrow(/无效的用户角色/)
    await expect(service!.start(agent, title, 'default', undefined, { role: 'frontend' })).rejects.toThrow(/必须确认本次基于哪个分支/)
    await expect(service!.start(agent, title, 'default', undefined, { role: 'frontend', baseBranch: '-bad' })).rejects.toThrow(/无效的基线分支名/)
  })

  it('uses the explicit base branch instead of legacy branch patterns', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'test')
    writeFileSync(join(workspace, 'base'), 'base')
    git('add', 'base')
    git('commit', '-qm', 'base')
    git('checkout', '-qb', 'release/260100')
    writeFileSync(join(workspace, 'release'), 'release')
    git('add', 'release')
    git('commit', '-qm', 'release advanced')
    git('checkout', '-q', 'main')
    writeFileSync(join(workspace, '.helios.yml'), ['identity:', '  baseline: block', '  branchPatterns: ["release/{iter}"]'].join('\n'))
    const agent = setup()
    await expect(service!.start(agent, title, 'default', undefined, { role: 'frontend', baseBranch: 'missing-branch' })).rejects.toThrow(/基线分支不存在/)
    const started = await service!.start(agent, title, 'default', undefined, { role: 'frontend', baseBranch: 'refs/heads/main' })
    expect(started.role).toBe('frontend')
    expect(started.baseBranch).toBe('main')
    expect(started.identity?.baselineBranch).toBe('main')
    expect(started.preflight?.warnings.join('\n') ?? '').not.toContain('不是基线分支')
  })

  it('blocks the run when identity is required but the title has no ids', async () => {
    writeFileSync(join(workspace, '.helios.yml'), ['identity:', '  require: true'].join('\n'))
    const agent = setup()
    await expect(startTestRun(service!, agent, '普通的一句话需求')).rejects.toThrow(/无法从任务文本解析需求号与迭代号/)
  })
})

describe('identity in tool output', () => {
  it('serializes optional identity fields as null', () => {
    const run = makeRun({
      identity: { requirementId: 'er-1002', iterationId: '260100', title: '标题', baselineCandidates: [], warnings: [] },
    })
    const output = publicRun(run)
    expect(output.identity).toEqual({
      requirementId: 'er-1002',
      iterationId: '260100',
      title: '标题',
      baselineCandidates: [],
      warnings: [],
      platform: null,
      baselineBranch: null,
      card: null,
    })
  })
})
describe('requirement card verification', () => {
  let root = ''
  let workspace = ''
  const settingsFor = (scriptPath: string) => cardCheckConfigSchema.parse({ enabled: true, command: ['python3', scriptPath], project: 'default' })

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-card-'))
    workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
  })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  function fakeScript(name: string, body: string): string {
    const path = join(root, name)
    writeFileSync(path, body)
    return path
  }

  it('accepts a matching requirement card', async () => {
    const script = fakeScript('ok.py', [
      'import json',
      'print(json.dumps({"ok": True, "resolved": {"project": {"projectCode": "DEMO"}}, "detail": {"issueNumber": "er-1002", "title": "【260100】【APP】示例功能显示优化-测试用户A", "status": "已设计待评审", "priority": "紧急"}}))',
    ].join('\n'))
    const identity = parseRequirementIdentity(title)
    const result = await checkRequirementCard(identity!, settingsFor(script))
    expect(result).toMatchObject({ ok: true, mismatch: false, project: 'DEMO', status: '已设计待评审', priority: '紧急' })
    expect(result.title).toContain('示例功能显示优化')
  })

  it('flags an iteration mismatch inside the card title', async () => {
    const script = fakeScript('iteration.py', [
      'import json',
      'print(json.dumps({"ok": True, "detail": {"issueNumber": "er-1002", "title": "【260101】【APP】示例功能显示优化"}}))',
    ].join('\n'))
    const identity = parseRequirementIdentity(title)
    const result = await checkRequirementCard(identity!, settingsFor(script))
    expect(result.mismatch).toBe(true)
    expect(result.mismatchReason).toContain('iteration')
  })

  it('flags a title mismatch', async () => {
    const script = fakeScript('mismatch.py', [
      'import json',
      'print(json.dumps({"ok": True, "detail": {"issueNum": "er-1002", "title": "完全不同的标题"}}))',
    ].join('\n'))
    const identity = parseRequirementIdentity(title)
    const result = await checkRequirementCard(identity!, settingsFor(script))
    expect(result.ok).toBe(true)
    expect(result.mismatch).toBe(true)
  })

  it('surfaces a rejected lookup', async () => {
    const script = fakeScript('reject.py', [
      'import json, sys',
      'print(json.dumps({"ok": False, "message": "项目不存在"}))',
      'sys.exit(1)',
    ].join('\n'))
    const identity = parseRequirementIdentity(title)
    const result = await checkRequirementCard(identity!, settingsFor(script))
    expect(result.ok).toBe(false)
    expect(result.error).toContain('项目不存在')
  })

  it('rejects a non-zero command even when it prints ok=true JSON', async () => {
    const script = fakeScript('exit.py', [
      'import json, sys',
      'print(json.dumps({"ok": True, "detail": {"title": "【260100】【APP】示例功能显示优化"}}))',
      'sys.exit(7)',
    ].join('\n'))
    const identity = parseRequirementIdentity(title)
    const result = await checkRequirementCard(identity!, settingsFor(script))
    expect(result.ok).toBe(false)
  })

  it('reports an empty card-check command', async () => {
    const identity = parseRequirementIdentity(title)
    const result = await checkRequirementCard(identity!, cardCheckConfigSchema.parse({ enabled: true }))
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/command is empty/)
  })

  it('normalizes brackets and separators when comparing titles', () => {
    expect(titlesMatch('示例功能显示优化', 'er-1002-【260100】【APP】示例功能显示优化')).toBe(true)
    expect(titlesMatch('示例功能显示优化', '示例功能显示优化-测试用户A')).toBe(true)
    expect(titlesMatch('示例功能显示优化', '完全不同')).toBe(false)
  })
})
