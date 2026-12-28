import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { contextConfigSchema, type RunSnapshot } from '../src/domain.js'
import { fetchExternalContext, renderExternalContext } from '../src/external-context.js'
import { HeliosService } from '../src/runner.js'
import { approveProjectConfig, stageReply, startTestRun } from './helpers.js'

const payload = {
  ok: true,
  resolved: { project: { projectCode: 'DEMO' } },
  detail: {
    issueNumber: 'er-1001',
    summary: '【stage-中控-示例】示例页面文案重复（示例）',
    projectName: '示例项目',
    status: '待处理',
    priority: '中',
    environment: 'Stage',
    assigneeName: '测试用户A',
    creationTimeBeijing: '2000-01-02 03:04:05',
    parentIssueNum: 'er-1000',
    textContent: 'stage 的示例页面文案重复（示例）\n预期是选择之后预览和历史记录都只展示一次文案',
    imageUrls: ['https://cdn.example.com/a.png', 'https://cdn.example.com/b.png'],
    comments: [
      { userName: '测试用户A', content: '这个中控还需要改造。比 APP 少掉了接口 /example-service/api/demo/aliases/{vendorType}/{code}' },
      { userName: '测试用户B', content: '请再确认' },
    ],
  },
}

const settings = (overrides: Partial<ReturnType<typeof contextConfigSchema.parse>> = {}) => contextConfigSchema.parse({ enabled: true, ...overrides })

describe('external context rendering', () => {
  it('renders the RDC shape as labelled reference text', () => {
    const text = renderExternalContext(payload, 'zh', 20000)
    expect(text).toContain('标题：【stage-中控-示例】示例页面文案重复（示例）')
    expect(text).toContain('项目：示例项目')
    expect(text).toContain('父需求：er-1000')
    expect(text).toContain('正文：')
    expect(text).toContain('评论：')
    expect(text).toContain('- 测试用户A：这个中控还需要改造')
    expect(text).toContain('附图 2 张（宿主代查未下载）')
    expect(text).not.toContain('cdn.example.com')
  })

  it('keeps multi-line comments on a single bullet', () => {
    const text = renderExternalContext({ detail: { comments: [{ userName: '测试用户A', content: '第一行\n\n第二行' }] } }, 'zh', 20000)
    expect(text).toContain('- 测试用户A：第一行 第二行')
  })

  it('keeps unknown scalar facts instead of dropping them', () => {
    const text = renderExternalContext({ detail: { summary: '标题', customField: '自定义值', count: 3 } }, 'zh', 20000)
    expect(text).toContain('customField：自定义值')
    expect(text).toContain('count：3')
  })

  it('caps the text and says it was truncated', () => {
    const long = 'x'.repeat(500)
    const text = renderExternalContext({ detail: { textContent: long } }, 'zh', 100)
    expect(text.length).toBeLessThanOrEqual(100)
    expect(text).toContain('已截断')
    const maximal = renderExternalContext({ detail: { textContent: 'x'.repeat(200100) } }, 'zh', 200000)
    expect(maximal.length).toBe(200000)
  })

  it('follows the run language for labels', () => {
    expect(renderExternalContext(payload, 'en', 20000)).toContain('Title:')
  })
})

describe('external context lookup', () => {
  let root = ''

  const writeScript = (body: string): string => {
    root = mkdtempSync(join(tmpdir(), 'helios-context-'))
    const script = join(root, 'lookup.mjs')
    writeFileSync(script, body)
    return script
  }

  it('substitutes {reqId} and {project} and renders the payload', async () => {
    const script = writeScript(`
      const [req, project] = process.argv.slice(2)
      console.log(JSON.stringify({ ok: true, detail: { summary: '缺陷 ' + req, projectName: project } }))
    `)
    const result = await fetchExternalContext('er-1001', settings({ command: [process.execPath, script, '{reqId}', '{project}'], project: 'DEMO' }), 'zh')
    expect(result.status).toBe('ok')
    expect(result.text).toContain('缺陷 er-1001')
    expect(result.text).toContain('项目：DEMO')
    expect(result.command).toContain('er-1001')
  })

  it('runs inside the workspace so a relative script path works', async () => {
    const script = writeScript("console.log(JSON.stringify({ ok: true, detail: { summary: 'from workspace' } }))")
    const result = await fetchExternalContext('er-1', settings({ command: [process.execPath, 'lookup.mjs'] }), 'zh', join(script, '..'))
    expect(result.status).toBe('ok')
    expect(result.text).toContain('from workspace')
  })

  it('reports a non-JSON payload as a failure', async () => {
    const script = writeScript("console.log('not json')")
    const result = await fetchExternalContext('er-1', settings({ command: [process.execPath, script] }), 'zh')
    expect(result.status).toBe('failed')
    expect(result.reason).toMatch(/non-JSON|不是 JSON/)
  })

  it('fails a non-zero command even when stdout contains valid JSON', async () => {
    const script = writeScript("console.log(JSON.stringify({ ok: true, detail: { summary: 'partial' } })); process.exit(7)")
    const result = await fetchExternalContext('er-1', settings({ command: [process.execPath, script] }), 'zh')
    expect(result.status).toBe('failed')
    expect(result.text).toBe('')
  })

  it('reports ok=false with the remote message', async () => {
    const script = writeScript("console.log(JSON.stringify({ ok: false, message: '需求号不存在' }))")
    const result = await fetchExternalContext('er-1', settings({ command: [process.execPath, script] }), 'zh')
    expect(result.status).toBe('failed')
    expect(result.reason).toBe('需求号不存在')
  })

  it('skips the lookup when {reqId} has nothing to substitute', async () => {
    const result = await fetchExternalContext('', settings({ command: ['node', 'x.mjs', '{reqId}'] }), 'zh')
    expect(result.status).toBe('failed')
    expect(result.reason).toContain('{reqId}')
  })
})

describe('external context in a run', () => {
  let root = ''
  let workspace = ''
  let previousHome: string | undefined
  let service: HeliosService | undefined
  let prompts: string[] = []

  const task = 'er-1001【260100】【中控】示例页面文案重复（示例）'

  const lookupScript = (): string => {
    const script = join(root, 'rdc.mjs')
    writeFileSync(script, `
      const [req] = process.argv.slice(2)
      console.log(JSON.stringify({ ok: true, detail: {
        summary: '示例页面文案重复（示例）',
        textContent: 'stage 的示例页面文案重复（示例）',
        comments: [{ userName: '测试用户A', content: '中控比 APP 少调 /example-service/api/demo/aliases/{vendorType}/{code} ' + req }],
      } }))
    `)
    return script
  }

  const writeConfig = (lines: string[]): void => {
    writeFileSync(join(workspace, '.helios.yml'), lines.join('\n'))
    approveProjectConfig(workspace)
  }

  const setup = (): Agent => {
    const agent = { session: { id: 'session-context', header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('subagents', {
      rootOf: () => agent,
      startActivation: async (options: { prompt: Array<{ text: string }> } & Record<string, unknown>) => {
        prompts.push(options.prompt.map(part => part.text).join('\n'))
        return {
          childId: 'child-1',
          result: Promise.resolve({
            stopReason: 'completed',
            output: stageReply({ outcome: 'needs_clarification', summary: 'need details', artifact: '# need details' }),
          }),
          dispose: async () => {},
        }
      },
    } as unknown as Context['subagents'])
    service = new HeliosService(ctx, { isolationEnabled: () => false })
    return agent
  }

  const waitForPrompt = async (runId?: string): Promise<void> => {
    for (let attempt = 0; attempt < 1000 && !prompts.length; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    if (!runId) return
    for (let attempt = 0; attempt < 1000; attempt++) {
      if ((await service!.store.getGlobal(runId))?.status === 'paused') return
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error(`Run did not pause: ${runId}`)
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-context-run-'))
    workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
    prompts = []
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    await service?.close()
    service = undefined
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('injects the host-fetched facts into every stage prompt', async () => {
    const script = lookupScript()
    writeConfig([
      'context:',
      '  enabled: true',
      `  command: ${JSON.stringify([process.execPath, script, '{reqId}'])}`,
      '  project: DEMO',
    ])
    const agent = setup()
    const run = await startTestRun(service!, agent, task)
    await waitForPrompt(run.id)
    expect(prompts[0]).toContain('外部系统事实')
    expect(prompts[0]).toContain('示例页面文案重复（示例）')
    expect(prompts[0]).toContain('少调 /example-service/api/demo/aliases/{vendorType}/{code} er-1001')
    const stored: RunSnapshot | undefined = await service!.get(agent, run.id)
    expect(stored?.externalContext?.status).toBe('ok')
    expect(stored?.externalContext?.text).toContain('测试用户A')
  })

  it('uses the issue number found in the task text when the title does not parse', async () => {
    const script = lookupScript()
    writeConfig([
      'context:',
      '  enabled: true',
      `  command: ${JSON.stringify([process.execPath, script, '{reqId}'])}`,
      '  project: DEMO',
    ])
    const agent = setup()
    const run = await startTestRun(service!, agent, '修复缺陷：er-1001 现象：中控示例文案显示重复')
    await waitForPrompt(run.id)
    expect(prompts[0]).toContain('外部系统事实')
    expect(prompts[0]).toContain('er-1001')
    const stored = await service!.get(agent, run.id)
    expect(stored?.identity).toBeUndefined()
    expect(stored?.externalContext?.status).toBe('ok')
  })

  it('asks for a counterpart comparison when the task is cross-platform', async () => {
    const script = lookupScript()
    writeConfig([
      'context:',
      '  enabled: true',
      `  command: ${JSON.stringify([process.execPath, script, '{reqId}'])}`,
      '  project: DEMO',
    ])
    const agent = setup()
    const run = await startTestRun(service!, agent, '修复bug：er-1001 APP正常，中控不正常')
    await waitForPrompt(run.id)
    expect(prompts[0]).toContain('端间差异')
    expect(prompts[0]).toContain('/example-service/api/demo/aliases/{vendorType}/{code}')
    expect(prompts[0]).toContain('repositoryExclusions')
  })

  it('flags an unverified cross-platform gap when the stage pauses for a human', async () => {
    const agent = setup()
    const run = await startTestRun(service!, agent, '修复bug：er-1001 APP正常，中控不正常')
    await waitForPrompt(run.id)
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const current = await service!.get(agent, run.id)
      if (current?.status !== 'running') {
        const output = current.stages.requirements?.history.at(-1)?.output
        expect(output?.findings.some(finding => finding.message.includes('未做对端对照'))).toBe(true)
        return
      }
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error('run did not settle')
  })

  it('records a failed lookup on the snapshot and still runs by default', async () => {
    writeConfig([
      'context:',
      '  enabled: true',
      `  command: ${JSON.stringify([process.execPath, '-e', 'console.log("boom")'])}`,
      '  onError: warn',
    ])
    const agent = setup()
    const run = await startTestRun(service!, agent, task)
    await waitForPrompt(run.id)
    expect(prompts[0]).toContain('查询失败')
    const stored = await service!.get(agent, run.id)
    expect(stored?.externalContext?.status).toBe('failed')
  })

  it('blocks the run when the lookup fails and onError is block', async () => {
    writeConfig([
      'context:',
      '  enabled: true',
      `  command: ${JSON.stringify([process.execPath, '-e', 'console.log("boom")'])}`,
      '  onError: block',
    ])
    const agent = setup()
    await expect(startTestRun(service!, agent, task)).rejects.toThrow(/外部事实查询失败/)
  })

  it('leaves the prompt untouched when the lookup is disabled', async () => {
    const agent = setup()
    const run = await startTestRun(service!, agent, task)
    await waitForPrompt(run.id)
    expect(prompts[0]).not.toContain('外部系统事实')
  })
})
