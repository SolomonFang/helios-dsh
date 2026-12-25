import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HeliosService } from '../src/runner.js'
import { workspaceBranchesSchema } from '../src/start-check-schema.js'
import { runSnapshotSchema, type RunSnapshot, type UserRole } from '../src/domain.js'
import { removeRepositoryTargets } from '../src/isolation.js'
import { confirmBaseline, prepareRunTargets } from '../src/target-preparation.js'
import { renderRun } from '../src/format.js'
import { parseProjectRegistry } from '../src/project-schema.js'
import { workbenchGroup } from '../src/client/run-center-logic.js'
import { makeRun } from './helpers.js'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

function initRepo(path: string, branch: string): void {
  mkdirSync(path, { recursive: true })
  git(path, 'init', '-q', '-b', branch)
  git(path, 'config', 'user.email', 'test@example.com')
  git(path, 'config', 'user.name', 'test')
  git(path, 'commit', '--allow-empty', '-qm', 'init')
}

describe('internal convergence start inputs', () => {
  let root = ''
  let workspace = ''
  let previousHome: string | undefined
  let services: HeliosService[] = []

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-convergence-'))
    workspace = join(root, 'workspace')
    initRepo(workspace, 'main')
    git(workspace, 'branch', 'release/260100')
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
  })

  afterEach(async () => {
    for (const service of services) {
      await service.close()
    }
    services = []
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  })

  function initRepoPath(name: string): string {
    const path = join(root, name)
    initRepo(path, name === 'primary' ? 'release/260100' : 'main')
    return path
  }

  function makeService(options: { defaultRole?: UserRole; isolation?: boolean } = {}): { service: HeliosService; agent: Agent } {
    const agent = { session: { id: `session-${services.length + 1}`, header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('subagents', { rootOf: () => agent, startActivation: async () => { throw new Error('no model call expected') } } as unknown as Context['subagents'])
    const service = new HeliosService(ctx, {
      isolationEnabled: () => options.isolation ?? true,
      enabledFor: () => false,
      intakeHooks: [],
      beforeStageHooks: [],
      gates: [],
      ...(options.defaultRole ? { defaultRole: () => options.defaultRole } : {}),
    })
    services.push(service)
    return { service, agent }
  }

  it('resolves role by explicit input > session option > defaultRole and never guesses a branch', async () => {
    const { service, agent } = makeService({ defaultRole: 'backend' })
    await expect(service.start(agent, 'no branch yet')).rejects.toThrow(/必须确认本次基于哪个分支/)
    expect(service.sessionStartOptions(agent).baseBranch).toBeNull()

    const fromDefaultRole = await service.start(agent, 'uses default role', 'default', { baseBranch: 'main' })
    expect(fromDefaultRole.role).toBe('backend')
    expect(fromDefaultRole.baseBranch).toBe('main')
    expect(fromDefaultRole.mode).toBe('standard')

    const fromSessionBar = await service.start(agent, 'overrides default role via session bar', 'default', { role: 'frontend' })
    expect(fromSessionBar.role).toBe('frontend')
    expect(fromSessionBar.baseBranch).toBe('main')
    expect(service.sessionStartOptions(agent)).toMatchObject({ role: 'frontend', baseBranch: 'main' })

    expect(service.setSessionStartOptions(agent, { baseBranch: 'missing-local-branch' })).toMatchObject({ baseBranch: 'missing-local-branch' })
    await expect(service.start(agent, 'session branch does not exist')).rejects.toThrow(/基线分支不存在/)
  })

  it('updates remembered branch through setSessionStartOptions and lists local branches', async () => {
    const { service, agent } = makeService()
    service.setSessionStartOptions(agent, { baseBranch: 'release/260100' })
    const run = await service.start(agent, 'branch picked in bar', 'default', { role: 'fullstack' })
    expect(run.baseBranch).toBe('release/260100')
    expect(run.role).toBe('fullstack')

    const branchInfo = await service.workspaceBranches(agent)
    expect(branchInfo.currentBranch).toBe('main')
    expect(branchInfo.branches).toEqual(expect.arrayContaining(['main', 'release/260100']))
    expect(() => service.setSessionStartOptions(agent, { baseBranch: 'bad branch name' })).toThrow(/Invalid base branch/)
  })

  it('reports only verifiable runtime and integration diagnostics without executing external commands', async () => {
    const { service, agent } = makeService()
    writeFileSync(join(workspace, '.helios.yml'), 'spec:\n  enabled: true\ncontext:\n  enabled: true\npublish:\n  mode: preview\n')
    const result = workspaceBranchesSchema.parse(await service.workspaceBranches(agent))
    expect(result.configuration).toBe('review')
    expect(result.diagnostics).toEqual({
      node: process.version,
      dshRemote: 'ready',
      sandbox: 'unverified',
      untrustedCount: 1,
      integrations: [
        { id: 'requirementCard', state: 'disabled' },
        { id: 'requirementsPackage', state: 'review' },
        { id: 'externalFacts', state: 'invalid' },
        { id: 'interfacePublish', state: 'preview' },
      ],
    })
    expect(JSON.stringify(result)).not.toContain('lark-cli')
  })

  it('checks exact saved refs beyond the picker limit, not tags or an earlier green check', async () => {
    const { service, agent } = makeService()
    const oid = git(workspace, 'rev-parse', 'HEAD')
    execFileSync('git', ['update-ref', '--stdin'], { cwd: workspace,
      input: Array.from({ length: 501 }, (_, i) => `create refs/heads/a${i} ${oid}\n`).join('') })
    git(workspace, 'tag', 'release/260100')
    service.setSessionStartOptions(agent, { role: 'frontend', baseBranch: 'release/260100' })
    const result = workspaceBranchesSchema.parse(await service.workspaceBranches(agent))
    expect(result).toMatchObject({ currentBranch: 'main', configuration: 'valid', truncated: true, baseline: 'verified', checkedBranch: 'release/260100' })
    expect(result.branches).toContain('main')
    expect(result.branches).not.toContain('release/260100')
    git(workspace, 'update-ref', '-d', 'refs/heads/release/260100')
    await expect(service.start(agent, 'recheck on start')).rejects.toThrow(/基线分支不存在/)
    expect(await service.workspaceBranches(agent)).toMatchObject({ baseline: 'missing', checkedBranch: 'release/260100' })
    expect(service.sessionStartOptions(agent).baseBranch).toBe('release/260100')
    expect(service.store.list(String(agent.session.id))).toHaveLength(0)
  })

  it('checks checkout alignment when isolation is off and does not switch the branch', async () => {
    const { service, agent } = makeService({ isolation: false })
    service.setSessionStartOptions(agent, { role: 'backend', baseBranch: 'release/260100' })
    expect(await service.workspaceBranches(agent)).toMatchObject({ isolation: 'off', baseline: 'mismatch', currentBranch: 'main' })
    await expect(service.start(agent, 'wrong checkout')).rejects.toThrow(/当前检出不是所选分支/)
    service.setSessionStartOptions(agent, { baseBranch: 'main' })
    expect((await service.workspaceBranches(agent)).baseline).toBe('verified')
    git(workspace, 'checkout', '-q', '--detach')
    expect(await service.workspaceBranches(agent)).toMatchObject({ currentBranch: null, baseline: 'mismatch' })
    expect(git(workspace, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD')
  })

  it('distinguishes an unborn branch and a non-repository, without guessing or disclosing YAML', async () => {
    workspace = join(root, 'empty')
    mkdirSync(workspace)
    const { service, agent } = makeService()
    service.setSessionStartOptions(agent, { baseBranch: 'main' })
    expect(await service.workspaceBranches(agent)).toMatchObject({ repository: null, baseline: 'unknown', branches: [] })
    git(workspace, 'init', '-q', '-b', 'main')
    writeFileSync(join(workspace, '.helios.yml'), 'private: [do-not-disclose')
    const result = await service.workspaceBranches(agent)
    expect(result).toMatchObject({ configuration: 'invalid', baseline: 'missing', branches: [], currentBranch: 'main' })
    expect(JSON.stringify(result)).not.toContain('do-not-disclose')
    writeFileSync(join(workspace, '.helios.yml'), 'repositoryRoots: [../private-repo]')
    expect(await service.workspaceBranches(agent)).toMatchObject({ configuration: 'review' })
    await expect(service.workspaceBranches({ session: { id: 'nested' } } as Agent)).rejects.toThrow(/Nested agents/)
  })

  it('pauses before setup, binds fallback consent to one repository and commit, and recovers after a moved tip', async () => {
    const primary = realpathSync(initRepoPath('primary'))
    const secondary = realpathSync(initRepoPath('secondary'))
    let run = makeRun({
      baseBranch: 'release/260100',
      preflight: { workspace: primary, stages: [], repositoryCount: 2, repositoryScanComplete: true, hasGitBaseline: true, warnings: [], checkedAt: new Date().toISOString() },
      repositoryDiscovery: {
        roots: [root],
        complete: true,
        warnings: [],
        repositories: [
          { name: 'primary', path: primary, primary: true },
          { name: 'secondary', path: secondary, primary: false },
        ],
      },
    }) as RunSnapshot

    const setup: string[] = []
    const prepare = () => prepareRunTargets({
      agent: { session: { id: 'session-targets' } } as Agent,
      run,
      canPrepare: () => true,
      workspace: () => primary,
      isolationEnabled: () => true,
      isolationRequired: () => true,
      profileFor: path => { setup.push(path); return undefined },
      save: () => {},
      cleanup: async targets => { await removeRepositoryTargets(targets) },
    }, [primary, secondary])

    try {
      expect(await prepare()).toBe(false)
      expect(run.status).toBe('paused')
      expect(run.repositoryTargets).toEqual([])
      expect(setup).toEqual([])
      const first = run.baselineBlock!
      expect(first.sourcePath).toBe(secondary)
      expect(first.choices).toEqual([{ branch: 'main', head: git(secondary, 'rev-parse', 'main') }])
      expect(renderRun(run)).toContain(`/helios resume --run ${run.id} --baseline ${first.id} 1`)
      expect(renderRun(run)).toContain(`/helios resume --run ${run.id} --refresh-baseline ${first.id}`)
      expect(() => confirmBaseline(run, `--baseline ${first.id} 2`)).toThrow(/invalid/)
      git(secondary, 'commit', '--allow-empty', '-qm', 'move')
      confirmBaseline(run, `--baseline ${first.id} 1`)
      run.status = 'running'
      expect(await prepare()).toBe(false)
      expect(setup).toEqual([])
      run = runSnapshotSchema.parse(JSON.parse(JSON.stringify(run)))
      const next = run.baselineBlock!
      expect(next.reason).toBe('changed')
      expect(next.id).not.toBe(first.id)
      expect(() => confirmBaseline(run, `--baseline ${first.id} 1`)).toThrow(/Stale/)
      confirmBaseline(run, `--baseline ${next.id} 1`)
      run.status = 'running'
      expect(await prepare()).toBe(true)
      expect(run.baselineBlock).toBeUndefined()
      expect(run.baselineDecisions?.at(-1)).toMatchObject({ sourcePath: secondary, requested: 'release/260100', branch: 'main', source: 'human', head: git(secondary, 'rev-parse', 'main') })
      expect(run.repositoryTargets).toHaveLength(2)
      expect(run.repositoryTargets[0]?.baseBranch).toBe('release/260100')
      expect(run.repositoryTargets[1]?.baseBranch).toBe('main')
      expect(run.repositoryTargets[1]?.baseHead).toBe(next.choices[0]?.head)
      expect(await prepare()).toBe(true)
      expect(setup).toEqual([primary, secondary])
    } finally {
      await removeRepositoryTargets(run.repositoryTargets)
    }
  })
})

describe('internal convergence compatibility and workbench mapping', () => {
  it('prioritizes human decisions regardless of custom stage ids', () => {
    expect(workbenchGroup({ status: 'running', currentStage: 'build', currentStageKind: 'development' })).toBe('active')
    expect(workbenchGroup({ status: 'waiting_approval', currentStage: 'qa', currentStageKind: 'testing' })).toBe('attention')
    expect(workbenchGroup({ status: 'running', currentStage: 'security', currentStageKind: 'review' })).toBe('active')
    expect(workbenchGroup({ status: 'failed', currentStage: 'custom-unknown' })).toBe('attention')
  })

  it('still parses legacy snapshots carrying fast mode, policyProfile and lanes', () => {
    const legacy = makeRun({
      mode: 'fast',
      policyProfile: 'minimal',
      lanes: { lanes: [{ id: 'lane-1', repository: '', ends: ['frontend'], owner: '张三' }], createdAt: new Date().toISOString() },
    })
    const parsed = runSnapshotSchema.parse(legacy)
    expect(parsed.mode).toBe('fast')
    expect(parsed.policyProfile).toBe('minimal')
    expect(parsed.lanes?.lanes[0]?.owner).toBe('张三')
  })

  it('still parses legacy repository registry preview config without any execution path', () => {
    const json = JSON.stringify({
      version: 2,
      repositories: [{
        id: 'repo-legacy',
        name: 'legacy',
        path: '/work/legacy',
        kind: 'git',
        description: '',
        tags: [],
        profile: {
          copyIgnored: [],
          preview: { command: ['npm', 'run', 'dev'], cwd: 'repository', timeoutMs: 600000, shell: false },
        },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      }],
    })
    const parsed = parseProjectRegistry(json)
    expect(parsed.error).toBeUndefined()
    expect(parsed.registry.repositories[0]?.profile.preview?.command).toEqual(['npm', 'run', 'dev'])
  })
})
