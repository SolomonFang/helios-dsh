import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HeliosService } from '../src/runner.js'
import { runSnapshotSchema, type RunSnapshot, type UserRole } from '../src/domain.js'
import { removeRepositoryTargets } from '../src/isolation.js'
import { prepareRunTargets } from '../src/target-preparation.js'
import { parseProjectRegistry } from '../src/project-schema.js'
import { runCenterColumn } from '../src/client/run-center-logic.js'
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
      service.store.close()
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

  function makeService(options: { defaultRole?: UserRole } = {}): { service: HeliosService; agent: Agent } {
    const agent = { session: { id: `session-${services.length + 1}`, header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('subagents', { rootOf: () => agent, startActivation: async () => { throw new Error('no model call expected') } } as unknown as Context['subagents'])
    const service = new HeliosService(ctx, {
      isolationEnabled: () => true,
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

  it('falls back to a secondary repository current branch when the shared base branch is absent there', async () => {
    const primary = realpathSync(initRepoPath('primary'))
    const secondary = realpathSync(initRepoPath('secondary'))
    const run = makeRun({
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

    const ok = await prepareRunTargets({
      agent: { session: { id: 'session-targets' } } as Agent,
      run,
      canPrepare: () => true,
      workspace: () => primary,
      isolationEnabled: () => true,
      isolationRequired: () => false,
      save: () => {},
      cleanup: async targets => { await removeRepositoryTargets(targets) },
    }, [primary, secondary])

    try {
      expect(ok).toBe(true)
      expect(run.repositoryTargets).toHaveLength(2)
      expect(run.repositoryTargets[0]?.baseBranch).toBe('release/260100')
      expect(run.repositoryTargets[1]?.baseBranch).toBe('main')
      expect(run.preflight?.warnings.join('\n')).toContain(secondary)
      expect(run.preflight?.warnings.join('\n')).toContain('release/260100')
    } finally {
      await removeRepositoryTargets(run.repositoryTargets)
    }
  })
})

describe('internal convergence compatibility and board mapping', () => {
  it('maps custom stage ids to kanban columns by currentStageKind', () => {
    expect(runCenterColumn({ status: 'running', currentStage: 'build', currentStageKind: 'development' })).toBe('coding')
    expect(runCenterColumn({ status: 'waiting_approval', currentStage: 'qa', currentStageKind: 'testing' })).toBe('review')
    expect(runCenterColumn({ status: 'running', currentStage: 'security', currentStageKind: 'review' })).toBe('review')
    expect(runCenterColumn({ status: 'running', currentStage: 'custom-unknown' })).toBe('analysis')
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
