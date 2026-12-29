import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { RunSnapshot } from '../src/domain.js'
import * as isolation from '../src/isolation.js'
import * as revision from '../src/revision.js'
import { prepareRunTargets } from '../src/target-preparation.js'
import { makeRun } from './helpers.js'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-target-profile-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('target preparation profiles', () => {
  it.each(['before', 'after', 'unrelated', 'consent'] as const)('protects selected baselines at creation: %s', async scenario => {
    const folder = join(root, 'secondary')
    mkdirSync(folder)
    const sourcePath = realpathSync(folder)
    const run = makeRun({
      baseBranch: 'main',
      repositoryDiscovery: { roots: [root], complete: true, warnings: [], repositories: [{ name: 'secondary', path: sourcePath, primary: false }] },
      baselineDecisions: [{ sourcePath, requested: 'main', branch: 'release', head: 'old', source: 'human', confirmedAt: new Date().toISOString() }],
    })
    vi.spyOn(revision, 'captureWorkspaceBaseline').mockResolvedValue({ dirty: false, revision: 'base' })
    vi.spyOn(isolation, 'localBranchHead').mockResolvedValueOnce('old').mockResolvedValue(scenario === 'after' ? 'new' : 'old')
    const create = vi.spyOn(isolation, 'createRepositoryTarget')
    if (scenario === 'before') create.mockRejectedValue(new isolation.BaselineChangedError('moved'))
    else if (scenario === 'unrelated') create.mockRejectedValue(new Error('no disk space'))
    else create.mockResolvedValue({ sourcePath, path: join(root, 'worktree'), isolated: scenario !== 'consent' })
    const cleanup = vi.fn(async () => {})
    const profileFor = vi.fn(() => undefined)
    const result = prepareRunTargets({
      agent: {} as Agent, run, workspace: () => root, isolationEnabled: () => true,
      isolationRequired: () => scenario === 'consent', canPrepare: () => true, save: vi.fn(), cleanup, profileFor,
    }, [sourcePath])
    if (scenario === 'unrelated') await expect(result).rejects.toThrow('no disk space')
    else if (scenario === 'consent') await expect(result).rejects.toThrow('lacks isolation consent')
    else {
      expect(await result).toBe(false)
      expect(run.baselineBlock).toMatchObject({ sourcePath, reason: 'changed' })
      expect(profileFor).not.toHaveBeenCalled()
    }
    expect(run.repositoryTargets).toEqual([])
    expect(cleanup).toHaveBeenCalledTimes(scenario === 'after' || scenario === 'consent' ? 1 : 0)
  })

  it('copies and initializes a selected repository through its registered profile', async () => {
    const source = join(root, 'source')
    const worktree = join(root, 'worktree')
    mkdirSync(source, { recursive: true })
    mkdirSync(worktree, { recursive: true })
    const run = makeRun({
      baseBranch: 'main',
      repositoryDiscovery: { roots: [root], complete: true, warnings: [], repositories: [{ name: 'repo', path: source, primary: true }] },
    })
    vi.spyOn(revision, 'captureWorkspaceBaseline').mockResolvedValue({ dirty: false, revision: 'base' })
    vi.spyOn(isolation, 'createRepositoryTarget').mockResolvedValue({
      sourcePath: realpathSync(source),
      path: realpathSync(worktree),
      isolated: true,
      checkpointed: true,
    })
    const cleanup = vi.fn(async () => {})
    const language = vi.fn(() => 'en' as const)
    const bootstrapCalls: string[] = []
    const profileFor = vi.fn(() => ({
      copyIgnored: [],
      init: {
        command: [process.execPath, '-e', 'process.stdout.write("ready")'],
        cwd: 'worktree' as const,
        timeoutMs: 10_000,
        shell: false,
      },
    }))

    const ok = await prepareRunTargets({
      agent: { session: { id: 'session-1' } } as Agent,
      run: run as RunSnapshot,
      canPrepare: () => true,
      workspace: () => root,
      isolationEnabled: () => true,
      isolationRequired: () => false,
      profileFor,
      withBootstrapLease: async (sourcePath, operation) => {
        bootstrapCalls.push(sourcePath)
        return operation()
      },
      language,
      save: () => {},
      cleanup,
    }, [source])

    expect(ok).toBe(true)
    expect(profileFor).toHaveBeenCalledWith(realpathSync(source))
    expect(bootstrapCalls).toEqual([realpathSync(source), realpathSync(source)])
    expect(language).toHaveBeenCalled()
    expect(cleanup).not.toHaveBeenCalled()
    expect(run.repositoryTargets[0]?.setup?.init?.status).toBe('passed')
  })

  it.each([undefined, 'pending'] as const)('restores the snapshot and clears new targets when the checkpoint save fails (initial delivery state: %s)', async initial => {
    const source = join(root, 'source-save')
    mkdirSync(source, { recursive: true })
    const target = {
      sourcePath: realpathSync(source),
      path: join(root, 'worktree-save'),
      isolated: true,
      checkpointed: true,
    }
    const run = makeRun({
      baseBranch: 'main',
      repositoryDiscovery: { roots: [root], complete: true, warnings: [], repositories: [{ name: 'repo', path: source, primary: true }] },
    })
    if (initial) run.deliveryState = initial
    const before = run.repositoryTargets
    vi.spyOn(revision, 'captureWorkspaceBaseline').mockResolvedValue({ dirty: false, revision: 'base' })
    vi.spyOn(isolation, 'createRepositoryTarget').mockResolvedValue(target)
    const cleanup = vi.fn(async () => {})
    const save = vi.fn(() => { throw new Error('checkpoint save failed') })

    await expect(prepareRunTargets({
      agent: { session: { id: 'session-save' } } as Agent,
      run: run as RunSnapshot,
      canPrepare: () => true,
      workspace: () => root,
      isolationEnabled: () => true,
      isolationRequired: () => false,
      save,
      cleanup,
    }, [source])).rejects.toThrow('checkpoint save failed')

    expect(run.repositoryTargets).toBe(before)
    expect(run.deliveryState).toBe(initial)
    expect(cleanup).toHaveBeenCalledWith([target])
  })
})
