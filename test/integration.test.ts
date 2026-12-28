import { createLegacyTarget } from './legacy-target.js'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runSnapshotSchema, type AgentDefinition, type IntegrationState, type RepositoryTarget, type RunSnapshot } from '../src/domain.js'
import { abortRun, completeConflictFix, mergeRun, rebaseRun, reconcileInterruptedIntegration, refreshBranchLists, refreshChanges, revalidateRun, resolveConflictWithAgent, startConflictFix, type FixRunner, type IntegrationDependencies } from '../src/integration.js'
import { historicalFileDiff } from '../src/historical-diff.js'
import { deliveryDecision } from '../src/integration-rules.js'
import { checkpointDelivery, createRepositoryTarget, applyPreparedTarget, applyRepositoryTargets, mergeInProgress, prepareRepositoryApply, rebaseInProgress, rebaseRepositoryTarget, removeRepositoryTargets } from '../src/isolation.js'
import { captureRevision } from '../src/revision.js'
import { makeExecution, makeRun } from './helpers.js'

let root = ''
let repo = ''
const previousHome = process.env.DSH_HOME

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'helios-test',
      GIT_AUTHOR_EMAIL: 'helios@example.com',
      GIT_COMMITTER_NAME: 'helios-test',
      GIT_COMMITTER_EMAIL: 'helios@example.com',
    },
  })
}

function commitRepo(cwd: string, message: string): void {
  git(cwd, ['add', '-A'])
  git(cwd, ['commit', '-m', message])
}

function initRepo(path: string, file = 'app.txt', content = 'v1\n'): void {
  mkdirSync(path, { recursive: true })
  git(path, ['init', '-q'])
  writeFileSync(join(path, file), content)
  commitRepo(path, 'init')
  git(path, ['config', 'user.name', 'Repo User'])
  git(path, ['config', 'user.email', 'repo@example.com'])
}

function deps(overrides: Partial<IntegrationDependencies> = {}): IntegrationDependencies {
  return { persist: () => {}, ...overrides }
}

/** The persisted snapshot must survive the schema used by store.save and the card. */
function expectPersistable(run: RunSnapshot): void {
  expect(() => runSnapshotSchema.parse(JSON.parse(JSON.stringify(run)))).not.toThrow()
}

function completedRun(targets: RepositoryTarget[], overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return makeRun({
    status: 'completed',
    currentStage: 'testing',
    deliveryState: 'pending',
    repositoryTargets: targets,
    ...overrides,
  })
}

const fixProfile: AgentDefinition = {
  description: 'conflict fix',
  instructions: '',
  preset: 'helios-development',
  backend: 'spawn',
  timeoutMs: 600000,
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-integration-'))
  repo = join(root, 'repo')
  process.env.DSH_HOME = join(root, 'home')
  initRepo(repo)
})

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

describe('rebaseRun', () => {
  it('rebases the delivery onto the new source HEAD without touching the source', async () => {
    const target = await createLegacyTarget(repo, 'run-rebase-1', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      writeFileSync(join(repo, 'other.txt'), 'source move\n')
      commitRepo(repo, 'advance source')
      const sourceHead = git(repo, ['rev-parse', 'HEAD']).trim()
      const snapshots: string[] = []
      const run = completedRun([target], {
        task: 'er-123456【260100】【APP】修复支付回调重复入账',
        identity: {
          requirementId: 'er-123456',
          iterationId: '260100',
          title: '修复支付回调重复入账',
          baselineCandidates: [],
          warnings: [],
        },
      })
      await rebaseRun(run, deps({ persist: () => { if (run.integration) snapshots.push(structuredClone(run.integration).status) } }))

      expect(run.integration?.status).toBe('succeeded')
      expect(snapshots).toContain('rebasing')
      expect(snapshots.at(-1)).toBe('succeeded')
      const updated = run.repositoryTargets[0] as RepositoryTarget
      expect(updated.deliveryHead).toBe(git(target.path, ['rev-parse', 'HEAD']).trim())
      expect(updated.deliveryBase).toBe(sourceHead)
      expect(updated.deliveryBaseRevision).toBeTruthy()
      expect(updated.deliveryBranch).toBe('helios-er-123456')
      expect(git(target.path, ['log', '-1', '--pretty=%B']).trim()).toBe('feat(er-123456): 修复支付回调重复入账')
      expect(git(target.path, ['show', 'HEAD:app.txt']).trim()).toBe('v2')
      expect(git(target.path, ['rev-parse', `${updated.deliveryHead}^`]).trim()).toBe(sourceHead)
      // The source repository keeps its own content and stays clean.
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
      expect(git(repo, ['status', '--porcelain']).trim()).toBe('')
      expect(run.changes?.sets[0]?.files).toEqual([expect.objectContaining({ path: 'app.txt', changeType: 'modified' })])
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('reports a conflict with its files and raw git output', async () => {
    const target = await createLegacyTarget(repo, 'run-rebase-conflict', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'worktree\n')
      writeFileSync(join(repo, 'app.txt'), 'source\n')
      commitRepo(repo, 'source edit')
      const run = completedRun([target])
      await rebaseRun(run, deps())

      expect(run.integration?.status).toBe('conflict')
      expect(run.integration?.action).toBe('rebase')
      expect(run.integration?.conflicts).toEqual([{ sourcePath: repo, path: 'app.txt' }])
      expect(run.integration?.rawOutput).toBeTruthy()
      expect(run.integration?.message).toMatch(/conflict/i)
      const updated = run.repositoryTargets[0] as RepositoryTarget
      expect(updated.deliveryHead).toBeTruthy()
      expect(updated.deliveryBase).toBe(target.baseHead)
      expect(run.integration?.resumePoints?.[0]).toMatchObject({
        action: 'rebase',
        sourcePath: repo,
        worktree: target.path,
        base: git(repo, ['rev-parse', 'HEAD']).trim(),
        branch: expect.stringMatching(/^helios-/),
      })
      expect(run.integration?.resumePoints?.[0]?.recordedAt).toBeTruthy()
      expect(await rebaseInProgress(target.path)).toBe(true)
      expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toContain('<<<<<<<')
      expect(git(repo, ['status', '--porcelain']).trim()).toBe('')
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('refuses to rebase while the source repository is dirty', async () => {
    const target = await createLegacyTarget(repo, 'run-rebase-dirty', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      writeFileSync(join(repo, 'app.txt'), 'user edit\n')
      const run = completedRun([target])
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('failed')
      expect(run.integration?.message).toMatch(/uncommitted changes/)
      expect(await rebaseInProgress(target.path)).toBe(false)
      expect(git(repo, ['status', '--porcelain'])).toMatch(/app\.txt/)
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('user edit\n')
    } finally {
      await removeRepositoryTargets([target])
    }
  })
})

describe('abortRun', () => {
  it('aborts the rebase, keeps the delivery and is idempotent', async () => {
    const target = await createLegacyTarget(repo, 'run-abort', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'worktree\n')
      writeFileSync(join(repo, 'app.txt'), 'source\n')
      commitRepo(repo, 'source edit')
      const run = completedRun([target])
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('conflict')

      await abortRun(run, deps())
      expect(run.integration?.status).toBe('aborted')
      expect(run.integration?.rollback).toEqual({ attempted: true, complete: true, errors: [] })
      expect(run.integration?.resumePoints).toEqual([])
      expect(await rebaseInProgress(target.path)).toBe(false)
      expect(await mergeInProgress(target.path)).toBe(false)
      expect(git(repo, ['status', '--porcelain']).trim()).toBe('')
      expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toBe('worktree\n')
      expect(git(target.path, ['status', '--porcelain']).trim()).toBe('')

      await abortRun(run, deps())
      expect(run.integration?.status).toBe('aborted')
      expect(run.integration?.rollback?.complete).toBe(true)
      expect(run.deliveryState).toBe('pending')
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('does not claim a rollback when there was nothing to roll back', async () => {
    const target = await createLegacyTarget(repo, 'run-abort-noop', 0, true)
    try {
      const run = completedRun([target], {
        integration: { action: 'merge', status: 'failed', attempt: 1, conflicts: [], fixAttempts: [] },
      })
      await abortRun(run, deps())
      expect(run.integration?.status).toBe('aborted')
      expect(run.integration?.rollback).toEqual({ attempted: false, complete: true, errors: [] })
      expect(run.integration?.action).toBeUndefined()
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
      expect(git(repo, ['status', '--porcelain']).trim()).toBe('')
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('reverses a merge patch and its copied files left by an interrupted host', async () => {
    const target = await createLegacyTarget(repo, 'run-abort-merge', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      writeFileSync(join(target.path, 'new.txt'), 'delivered\n')
      const plan = await prepareRepositoryApply(target)
      // Model a host crash right after the patch reached the source repository:
      // the inline rollback never ran and the patch file is still on disk.
      await applyPreparedTarget(plan)
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v2\n')
      expect(existsSync(join(repo, 'new.txt'))).toBe(true)

      const run = completedRun([target], {
        integration: {
          action: 'merge',
          status: 'failed',
          attempt: 1,
          conflicts: [],
          fixAttempts: [],
          resumePoints: [{
            action: 'merge',
            sourcePath: repo,
            worktree: target.path,
            patchPath: plan.patchPath,
            copiedFiles: plan.copied.slice(0, 200),
            sourceStatus: '',
            recordedAt: '2026-12-01T00:00:00.000Z',
          }],
        },
      })

      await abortRun(run, deps())

      expect(run.integration?.status).toBe('aborted')
      expect(run.integration?.rollback).toEqual({ attempted: true, complete: true, errors: [] })
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
      expect(existsSync(join(repo, 'new.txt'))).toBe(false)
      expect(existsSync(plan.patchPath)).toBe(false)
      expect(git(repo, ['status', '--porcelain']).trim()).toBe('')
      expect(run.deliveryState).toBe('pending')
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })
})

describe('mergeRun', () => {
  it('applies the rebased delivery without creating a commit', async () => {
    const target = await createLegacyTarget(repo, 'run-merge', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      writeFileSync(join(target.path, 'new.txt'), 'brand new\n')
      writeFileSync(join(repo, 'other.txt'), 'source move\n')
      commitRepo(repo, 'advance source')
      const commitCount = git(repo, ['rev-list', '--count', 'HEAD']).trim()
      const run = completedRun([target])
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('succeeded')

      await mergeRun(run, deps())

      expect(run.integration?.status).toBe('succeeded')
      expect(run.deliveryState).toBe('applied')
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v2\n')
      expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('brand new\n')
      expect(git(repo, ['rev-list', '--count', 'HEAD']).trim()).toBe(commitCount)
      expect(existsSync(target.path)).toBe(false)
      expect(git(repo, ['branch', '--list', 'helios-*']).trim()).toBe('')
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('blocks on baseline drift and rolls back without writing', async () => {
    const target = await createLegacyTarget(repo, 'run-merge-blocked', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      writeFileSync(join(target.path, 'new.txt'), 'brand new\n')
      const run = completedRun([target])
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('succeeded')

      writeFileSync(join(repo, 'app.txt'), 'user edit\n')
      await mergeRun(run, deps())

      expect(run.integration?.status).toBe('failed')
      expect(run.integration?.stage).toBe('precheck')
      expect(run.integration?.message).toMatch(/Source repository changed/)
      expect(run.integration?.rollback).toEqual({ attempted: false, complete: true, errors: [] })
      expect(run.deliveryState).toBe('pending')
      expectPersistable(run)
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('user edit\n')
      expect(existsSync(join(repo, 'new.txt'))).toBe(false)

      await abortRun(run, deps())
      expect(run.integration?.status).toBe('aborted')
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('user edit\n')
      expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toBe('v2\n')
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('keeps the delivery mergeable after a failed rebase', async () => {
    const target = await createLegacyTarget(repo, 'run-merge-after-failure', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      const result = await rebaseRepositoryTarget(target, {
        targetHead: 'refs/heads/does-not-exist',
        branch: 'helios/failed-delivery',
        message: 'delivery',
      })
      expect(result.status).toBe('failed')
      expect(result.deliveryHead).toBeTruthy()
      expect(result.deliveryBase).toBe(git(repo, ['rev-parse', 'HEAD']).trim())

      const updated: RepositoryTarget = {
        ...target,
        ...(result.branch ? { deliveryBranch: result.branch } : {}),
        ...(result.deliveryHead ? { deliveryHead: result.deliveryHead } : {}),
        ...(result.deliveryBase ? { deliveryBase: result.deliveryBase } : {}),
      }
      const run = completedRun([updated])
      await mergeRun(run, deps())
      expect(run.deliveryState).toBe('applied')
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v2\n')
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('keeps the file patch after cleanup and reconstructs listed files for legacy cards', async () => {
    const target = await createLegacyTarget(repo, 'diff-preview', 0, true)
    writeFileSync(join(target.path, 'new file.txt'), 'added line\n')
    const run = completedRun([target])
    await mergeRun(run, deps())
    expect(existsSync(target.path)).toBe(false)
    await refreshChanges(run, deps())
    const file = run.changes?.sets[0]?.files[0]
    expect(file?.diffPreview?.text).toContain('+added line')
    const query = { runId: run.id, sourcePath: repo, path: 'new file.txt' }
    if (file) delete file.diffPreview // legacy metadata-only run
    expect(await historicalFileDiff(run, query)).toContain('+added line')
    await expect(historicalFileDiff(run, { ...query, path: 'unlisted.txt' })).rejects.toThrow(/unavailable/)
  })

  it('rejects merges without isolation', async () => {
    const target: RepositoryTarget = { sourcePath: repo, path: repo, isolated: false }
    const run = completedRun([target], { deliveryState: undefined })
    await expect(mergeRun(run, deps())).rejects.toThrow(/no isolated worktree/)
    await expect(rebaseRun(run, deps())).rejects.toThrow(/no isolated worktree/)
  })

  // Regression (review F1): a retry after cancelling a conflict has no new changes
  // to commit, so the delivery baseline must be derived from the delivery commit
  // that already exists. Dropping it made `prepareRepositoryApply` refuse the
  // delivery forever and degraded the change list to an empty one.
  it('keeps the delivery mergeable after cancelling a rebase conflict and retrying', async () => {
    const target = await createLegacyTarget(repo, 'run-rebase-retry', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'worktree\n')
      writeFileSync(join(repo, 'app.txt'), 'source\n')
      commitRepo(repo, 'source edit')
      const run = completedRun([target])

      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('conflict')
      const deliveryHead = (run.repositoryTargets[0] as RepositoryTarget).deliveryHead
      await abortRun(run, deps())
      expect(run.integration?.status).toBe('aborted')

      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('conflict')
      const retried = run.repositoryTargets[0] as RepositoryTarget
      expect(retried.deliveryHead).toBe(deliveryHead)
      // The retry committed nothing new, but the patch baseline of the existing
      // delivery commit must survive.
      expect(retried.deliveryBase).toBe(target.baseHead)
      await abortRun(run, deps())
      expect((run.repositoryTargets[0] as RepositoryTarget).deliveryBase).toBe(target.baseHead)

      // Model the source commit being reverted before the delivery is merged, so
      // the recorded baseline (not the conflict) is what decides the merge.
      git(repo, ['reset', '--hard', target.baseHead as string])

      await mergeRun(run, deps())
      expect(run.integration?.status).toBe('succeeded')
      expect(run.deliveryState).toBe('applied')
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('worktree\n')
      expect(run.changes?.sets[0]?.files).toEqual([expect.objectContaining({ path: 'app.txt', changeType: 'modified' })])
      expect(run.changes?.warnings.join('\n') ?? '').not.toMatch(/without a recorded delivery baseline/)
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  // Regression (review F2): the patch reaches the source working tree before the
  // untracked files are copied, so a copy failure must roll that plan back instead
  // of reporting that nothing was written.
  it('rolls back the patch when copying an untracked file fails', async () => {
    writeFileSync(join(repo, '.gitignore'), 'blocked.txt\n')
    commitRepo(repo, 'ignore blocked')
    writeFileSync(join(repo, 'blocked.txt'), 'existing\n')
    const target = await createLegacyTarget(repo, 'run-merge-copy-fail', 0, true)
    try {
      writeFileSync(join(target.path, '.gitignore'), '')
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      writeFileSync(join(target.path, 'blocked.txt'), 'delivered\n')
      const run = completedRun([target])

      await mergeRun(run, deps())

      expect(run.integration?.status).toBe('failed')
      expect(run.integration?.stage).toBe('apply')
      expect(run.integration?.message).toMatch(/EEXIST|exists/i)
      // The patch was written before the copy failed, so the rollback really ran
      // and must be reported as such.
      expect(run.integration?.rollback).toEqual({ attempted: true, complete: true, errors: [] })
      expect(run.deliveryState).toBe('pending')
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
      expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('blocked.txt\n')
      expect(readFileSync(join(repo, 'blocked.txt'), 'utf8')).toBe('existing\n')
      expect(git(repo, ['status', '--porcelain']).trim()).toBe('')
      expect(existsSync(`${target.path}.patch`)).toBe(false)
      // The delivery stays retryable: the worktree and its changes survive.
      expect(existsSync(target.path)).toBe(true)
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  // Regression (review F1): an empty delivery used to leave the worktree on the
  // old baseline while `deliveryBase` was re-anchored at the new source HEAD, so
  // `git diff <base>` was the source commit in reverse and merging it silently
  // reverted the user's committed work.
  it('merges an empty delivery without touching the advanced source repository', async () => {
    const target = await createLegacyTarget(repo, 'run-empty-delivery', 0, true)
    try {
      writeFileSync(join(repo, 'new.txt'), 'source commit\n')
      writeFileSync(join(repo, 'app.txt'), 'v2\n')
      commitRepo(repo, 'advance source')
      const sourceHead = git(repo, ['rev-parse', 'HEAD']).trim()
      const commitCount = git(repo, ['rev-list', '--count', 'HEAD']).trim()
      const run = completedRun([target])
      await rebaseRun(run, deps())

      expect(run.integration?.status).toBe('succeeded')
      const rebased = run.repositoryTargets[0] as RepositoryTarget
      expect(rebased.deliveryBase).toBe(sourceHead)
      expect(rebased.deliveryHead).toBe(git(target.path, ['rev-parse', 'HEAD']).trim())

      await mergeRun(run, deps())

      expect(run.integration?.status).toBe('succeeded')
      expect(run.deliveryState).toBe('applied')
      // The source repository keeps its own commit: no reversed patch, no
      // deleted files, no commit and no stray working-tree changes.
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v2\n')
      expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('source commit\n')
      expect(git(repo, ['status', '--porcelain']).trim()).toBe('')
      expect(git(repo, ['rev-list', '--count', 'HEAD']).trim()).toBe(commitCount)
      expect(run.changes?.totalFiles).toBe(0)
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('records no patch baseline when the delivery is empty', async () => {
    // Two commits so `HEAD^` exists: a wrong baseline would be a real commit.
    writeFileSync(join(repo, 'base.txt'), 'baseline\n')
    commitRepo(repo, 'baseline')
    const target = await createLegacyTarget(repo, 'run-empty-baseline', 0, true)
    try {
      writeFileSync(join(repo, 'moved.txt'), 'x\n')
      commitRepo(repo, 'advance source')
      const result = await rebaseRepositoryTarget(target, {
        targetHead: git(repo, ['rev-parse', 'HEAD']).trim(),
        branch: 'helios/empty-delivery',
        message: 'delivery',
      })
      expect(result.status).toBe('succeeded')
      expect(result.committed).toBe(false)
      expect(result.deliveryBase).toBeUndefined()
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('blocks a stale delivery base instead of applying a reversed patch', async () => {
    const target = await createLegacyTarget(repo, 'run-empty-stale', 0, true)
    try {
      writeFileSync(join(repo, 'new.txt'), 'source commit\n')
      commitRepo(repo, 'advance source')
      const sourceHead = git(repo, ['rev-parse', 'HEAD']).trim()
      // Model the pre-fix record: the worktree kept the old baseline while the
      // patch baseline pointed at the new source HEAD.
      const revision = await captureRevision(repo)
      const stale: RepositoryTarget = {
        ...target,
        deliveryHead: target.baseHead,
        deliveryBase: sourceHead,
        ...(revision ? { deliveryBaseRevision: revision } : {}),
      }
      const run = completedRun([stale])

      await mergeRun(run, deps())

      expect(run.integration?.status).toBe('failed')
      expect(run.integration?.message).toMatch(/not an ancestor/)
      expect(run.deliveryState).toBe('pending')
      expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('source commit\n')
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
      expect(git(repo, ['status', '--porcelain']).trim()).toBe('')
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })
})

describe('conflict fix', () => {
  async function conflicted(): Promise<{ target: RepositoryTarget; run: RunSnapshot }> {
    const target = await createLegacyTarget(repo, `run-fix-${Math.random().toString(16).slice(2, 8)}`, 0, true)
    writeFileSync(join(target.path, 'app.txt'), 'worktree\n')
    writeFileSync(join(repo, 'app.txt'), 'source\n')
    commitRepo(repo, 'source edit')
    const run = completedRun([target])
    await rebaseRun(run, deps())
    expect(run.integration?.status).toBe('conflict')
    return { target, run }
  }

  it('runs the fix agent in the worktree and continues the rebase automatically', async () => {
    const { target, run } = await conflicted()
    try {
      const calls: string[] = []
      const fixRunner: FixRunner = async ({ cwd }) => {
        calls.push(cwd)
        writeFileSync(join(cwd, 'app.txt'), 'resolved\n')
        writeFileSync(join(cwd, 'generated.tmp'), 'do not deliver\n')
        return { result: { stopReason: 'completed' }, dispose: async () => {} }
      }
      const dependencies = deps({ fixRunner, fixProfile: () => fixProfile })

      await startConflictFix(run, dependencies)
      expect(run.integration?.status).toBe('fixing')
      expect(run.integration?.fixAttempts.at(-1)?.status).toBe('running')

      const resolution = await resolveConflictWithAgent(run, dependencies, { signal: new AbortController().signal })
      expect(resolution.status).toBe('succeeded')
      await completeConflictFix(run, dependencies, resolution)

      expect(calls).toEqual([target.path])
      expect(run.integration?.status).toBe('succeeded')
      expect(run.integration?.conflicts).toEqual([])
      expect(run.integration?.fixAttempts.at(-1)?.status).toBe('succeeded')
      expect(await rebaseInProgress(target.path)).toBe(false)
      expect(git(target.path, ['show', 'HEAD:app.txt']).trim()).toBe('resolved')
      expect(() => git(target.path, ['show', 'HEAD:generated.tmp'])).toThrow()
      expect(git(target.path, ['status', '--porcelain'])).toContain('?? generated.tmp')
      const updated = run.repositoryTargets[0] as RepositoryTarget
      expect(updated.deliveryHead).toBe(git(target.path, ['rev-parse', 'HEAD']).trim())
      expect(updated.deliveryBase).toBe(git(repo, ['rev-parse', 'HEAD']).trim())
      expect(git(repo, ['status', '--porcelain']).trim()).toBe('')

      await mergeRun(run, dependencies)
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('resolved\n')
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('records a failed fix and keeps the conflict recoverable', async () => {
    const { target, run } = await conflicted()
    try {
      const fixRunner: FixRunner = async () => ({ result: { stopReason: 'error', diagnostic: 'model exploded' }, dispose: async () => {} })
      const dependencies = deps({ fixRunner, fixProfile: () => fixProfile })

      await startConflictFix(run, dependencies)
      const resolution = await resolveConflictWithAgent(run, dependencies, { signal: new AbortController().signal })
      expect(resolution.status).toBe('failed')
      await completeConflictFix(run, dependencies, resolution)

      expect(run.integration?.status).toBe('conflict')
      expect(run.integration?.fixAttempts.at(-1)?.status).toBe('failed')
      expect(run.integration?.fixAttempts.at(-1)?.error).toMatch(/model exploded/)
      expectPersistable(run)
      expect(await rebaseInProgress(target.path)).toBe(true)

      await abortRun(run, dependencies)
      expect(run.integration?.status).toBe('aborted')
      expect(await rebaseInProgress(target.path)).toBe(false)
      expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toBe('worktree\n')
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('explains a conflict-fix interruption without a diagnostic', async () => {
    const { target, run } = await conflicted()
    try {
      const fixRunner: FixRunner = async () => ({ result: { stopReason: 'aborted' }, dispose: async () => {} })
      const dependencies = deps({ fixRunner, fixProfile: () => fixProfile })
      await startConflictFix(run, dependencies)
      const resolution = await resolveConflictWithAgent(run, dependencies, { signal: new AbortController().signal })
      expect(resolution.status).toBe('failed')
      expect(resolution.error).toContain('interrupted before returning a final result')
      expect(resolution.error).toContain('pause, cancellation, timeout, or disposal')
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('reports a missing fix runner instead of hanging', async () => {
    const { target, run } = await conflicted()
    try {
      const dependencies = deps()
      await startConflictFix(run, dependencies)
      const resolution = await resolveConflictWithAgent(run, dependencies, { signal: new AbortController().signal })
      expect(resolution.status).toBe('failed')
      await completeConflictFix(run, dependencies, resolution)
      expect(run.integration?.status).toBe('conflict')
      expect(run.integration?.message).toMatch(/not available/)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  // Regression (review F3): the attempt limit used to survive «cancel the edit
  // and retry», so after three failed fixes the guidance in the card was a dead
  // end and AI fix stayed disabled forever.
  it('resets the fix budget when the edit is cancelled and the rebase retried', async () => {
    const { target, run } = await conflicted()
    try {
      const fixRunner: FixRunner = async () => ({ result: { stopReason: 'error', diagnostic: 'gave up' }, dispose: async () => {} })
      const dependencies = deps({ fixRunner, fixProfile: () => fixProfile })
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await startConflictFix(run, dependencies)
        await completeConflictFix(run, dependencies, await resolveConflictWithAgent(run, dependencies, { signal: new AbortController().signal }))
      }
      expect(run.integration?.fixAttempts).toHaveLength(3)
      expect(deliveryDecision(run).actions.fix).toEqual({ enabled: false, reason: 'fixLimitReached' })

      await abortRun(run, dependencies)
      expect(run.integration?.status).toBe('aborted')
      expect(run.integration?.fixAttempts).toEqual([])

      await rebaseRun(run, dependencies)
      expect(run.integration?.status).toBe('conflict')
      expect(deliveryDecision(run).actions.fix).toEqual({ enabled: true })
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('refuses to continue when the fix agent returned completed but left the conflict markers', async () => {
    const { target, run } = await conflicted()
    try {
      const before = git(target.path, ['rev-parse', 'HEAD']).trim()
      // A "successful" agent run that never touches the conflicted file.
      const fixRunner: FixRunner = async () => ({ result: { stopReason: 'completed' }, dispose: async () => {} })
      const dependencies = deps({ fixRunner, fixProfile: () => fixProfile })

      await startConflictFix(run, dependencies)
      const resolution = await resolveConflictWithAgent(run, dependencies, { signal: new AbortController().signal })
      expect(resolution.status).toBe('succeeded')
      await completeConflictFix(run, dependencies, resolution)

      expect(run.integration?.status).toBe('conflict')
      expect(run.integration?.fixAttempts.at(-1)?.status).toBe('failed')
      expect(run.integration?.fixAttempts.at(-1)?.error).toMatch(/did not resolve|conflict markers/)
      // Nothing was staged or committed, so no marker content reached the delivery.
      expect(git(target.path, ['rev-parse', 'HEAD']).trim()).toBe(before)
      expect(await rebaseInProgress(target.path)).toBe(true)
      expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toContain('<<<<<<<')
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('fails when the fix aborted the worktree rebase instead of resolving it', async () => {
    const { target, run } = await conflicted()
    try {
      const baseBefore = (run.repositoryTargets[0] as RepositoryTarget).deliveryBase
      // A rogue agent that runs `git rebase --abort` must never be reported as a
      // successful fix, and the patch baseline must not be re-anchored to the new
      // source HEAD (that would reverse the source commits on merge).
      const fixRunner: FixRunner = async ({ cwd }) => {
        git(cwd, ['rebase', '--abort'])
        return { result: { stopReason: 'completed' }, dispose: async () => {} }
      }
      const dependencies = deps({ fixRunner, fixProfile: () => fixProfile })

      await startConflictFix(run, dependencies)
      const resolution = await resolveConflictWithAgent(run, dependencies, { signal: new AbortController().signal })
      await completeConflictFix(run, dependencies, resolution)

      expect(run.integration?.status).toBe('failed')
      expect(run.integration?.message).toMatch(/not based on the rebase target/)
      expect(run.integration?.fixAttempts.at(-1)?.status).toBe('failed')
      expect((run.repositoryTargets[0] as RepositoryTarget).deliveryBase).toBe(baseBefore)
      expect(await rebaseInProgress(target.path)).toBe(false)
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('accepts a retried fix for the files a previous attempt left unresolved', async () => {
    writeFileSync(join(repo, 'lib.txt'), 'lib v1\n')
    commitRepo(repo, 'add lib')
    const target = await createLegacyTarget(repo, 'run-fix-partial', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'worktree\n')
      writeFileSync(join(target.path, 'lib.txt'), 'worktree lib\n')
      writeFileSync(join(repo, 'app.txt'), 'source\n')
      writeFileSync(join(repo, 'lib.txt'), 'source lib\n')
      commitRepo(repo, 'source edit')
      const run = completedRun([target])
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('conflict')
      expect(run.integration?.conflicts.map(conflict => conflict.path).sort()).toEqual(['app.txt', 'lib.txt'])

      // First attempt resolves one file and stops.
      let dependencies = deps({
        fixRunner: async ({ cwd }) => {
          writeFileSync(join(cwd, 'app.txt'), 'resolved app\n')
          return { result: { stopReason: 'error', diagnostic: 'gave up' }, dispose: async () => {} }
        },
        fixProfile: () => fixProfile,
      })
      await startConflictFix(run, dependencies)
      await completeConflictFix(run, dependencies, await resolveConflictWithAgent(run, dependencies, { signal: new AbortController().signal }))
      expect(run.integration?.status).toBe('conflict')
      expect(run.integration?.fixAttempts.at(-1)?.status).toBe('failed')

      // Second attempt only finishes the remaining file: the already resolved one
      // must not be rejected for "file was not modified".
      dependencies = deps({
        fixRunner: async ({ cwd }) => {
          writeFileSync(join(cwd, 'lib.txt'), 'resolved lib\n')
          return { result: { stopReason: 'completed' }, dispose: async () => {} }
        },
        fixProfile: () => fixProfile,
      })
      await startConflictFix(run, dependencies)
      await completeConflictFix(run, dependencies, await resolveConflictWithAgent(run, dependencies, { signal: new AbortController().signal }))

      expect(run.integration?.status).toBe('succeeded')
      expect(git(target.path, ['show', 'HEAD:app.txt']).trim()).toBe('resolved app')
      expect(git(target.path, ['show', 'HEAD:lib.txt']).trim()).toBe('resolved lib')
      expect(await rebaseInProgress(target.path)).toBe(false)
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('rejects a fix when there is no conflict', async () => {
    const target = await createLegacyTarget(repo, 'run-fix-none', 0, true)
    try {
      const run = completedRun([target])
      await expect(startConflictFix(run, deps())).rejects.toThrow(/no conflicted or failed/)
    } finally {
      await removeRepositoryTargets([target])
    }
  })
})

describe('multi-repository integration', () => {
  it('continues onto the next conflicted repository after each fix', async () => {
    const repoB = join(root, 'repo-b')
    initRepo(repoB)
    const targets = await Promise.all([repo, repoB].map((path, index) => createLegacyTarget(path, 'run-multi-fix', index, true)))
    try {
      for (const target of targets) {
        writeFileSync(join(target.path, 'app.txt'), 'delivery\n')
        writeFileSync(join(target.sourcePath, 'app.txt'), 'source\n')
        commitRepo(target.sourcePath, 'advance source')
      }
      const run = completedRun(targets)
      await rebaseRun(run, deps())
      for (const target of targets) {
        expect(run.integration?.status).toBe('conflict')
        expect(run.integration?.conflicts[0]?.sourcePath).toBe(target.sourcePath)
        await startConflictFix(run, deps())
        writeFileSync(join(target.path, 'app.txt'), 'resolved\n')
        await completeConflictFix(run, deps(), { status: 'succeeded' })
      }
      expect(run.integration?.status).toBe('succeeded')
      expect(run.integration?.attempt).toBe(1)
      expect(run.integration?.fixAttempts).toHaveLength(2)
      await mergeRun(run, deps())
      expect(run.deliveryState).toBe('applied')
      for (const target of targets) expect(readFileSync(join(target.sourcePath, 'app.txt'), 'utf8')).toBe('resolved\n')
    } finally {
      await removeRepositoryTargets(targets)
    }
  })

  it('rebases and merges every repository', async () => {
    const repoB = join(root, 'repo-b')
    initRepo(repoB, 'app.txt', 'b1\n')
    const targetA = await createLegacyTarget(repo, 'run-multi', 0, true)
    const targetB = await createLegacyTarget(repoB, 'run-multi', 1, true)
    try {
      writeFileSync(join(targetA.path, 'app.txt'), 'a2\n')
      writeFileSync(join(targetB.path, 'app.txt'), 'b2\n')
      writeFileSync(join(repo, 'moved-a.txt'), 'a\n')
      commitRepo(repo, 'advance a')
      writeFileSync(join(repoB, 'moved-b.txt'), 'b\n')
      commitRepo(repoB, 'advance b')

      const resumeCounts: number[] = []
      const run = completedRun([targetA, targetB])
      await rebaseRun(run, deps({ persist: () => resumeCounts.push(run.integration?.resumePoints?.length ?? 0) }))
      expect(Math.max(...resumeCounts)).toBe(2)
      expect(run.integration?.status).toBe('succeeded')
      expect(run.integration?.resumePoints).toEqual([])
      expect(run.repositoryTargets[0]?.deliveryBase).toBe(git(repo, ['rev-parse', 'HEAD']).trim())
      expect(run.repositoryTargets[1]?.deliveryBase).toBe(git(repoB, ['rev-parse', 'HEAD']).trim())
      expect(run.changes?.sets).toHaveLength(2)

      await mergeRun(run, deps())
      expect(run.integration?.status).toBe('succeeded')
      expect(run.deliveryState).toBe('applied')
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('a2\n')
      expect(readFileSync(join(repoB, 'app.txt'), 'utf8')).toBe('b2\n')
    } finally {
      await removeRepositoryTargets([targetA, targetB])
    }
  })
})

describe('delivery baseline after a rebase (AC-023)', () => {
  it('applies the diff from the recorded delivery base', async () => {
    const target = await createLegacyTarget(repo, 'run-apply-recorded', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      writeFileSync(join(repo, 'other.txt'), 'source move\n')
      commitRepo(repo, 'advance source')
      const commitCount = git(repo, ['rev-list', '--count', 'HEAD']).trim()
      const run = completedRun([target])
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('succeeded')
      expect(run.repositoryTargets[0]?.deliveryBaseRevision).toBeTruthy()

      await applyRepositoryTargets(run.repositoryTargets)

      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v2\n')
      expect(git(repo, ['rev-list', '--count', 'HEAD']).trim()).toBe(commitCount)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('still blocks an unrecorded worktree commit', async () => {
    const target = await createLegacyTarget(repo, 'run-apply-blocked', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      git(target.path, ['add', '-A'])
      git(target.path, ['commit', '-m', 'unexpected commit'])
      const run = completedRun([target])
      await rebaseRun(run, deps())
      // A successful rebase records deliveryHead; corrupt it to model an unknown move.
      const updated = run.repositoryTargets[0] as RepositoryTarget
      const recorded = updated.deliveryHead
      updated.deliveryHead = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
      await expect(applyRepositoryTargets(run.repositoryTargets)).rejects.toThrow(/contains new commits/)
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
      updated.deliveryHead = recorded
    } finally {
      await removeRepositoryTargets([target])
    }
  })
})

describe('change capture', () => {
  it('marks a running preview and stores the list', async () => {
    const target = await createLegacyTarget(repo, 'run-preview', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      const run = makeRun({ status: 'running', currentStage: 'review', repositoryTargets: [target] })
      const states: IntegrationState[] = []
      await refreshChanges(run, deps({ persist: () => { if (run.integration) states.push(run.integration) } }))
      expect(run.changes?.preview).toBe(true)
      expect(run.changes?.sets[0]?.files[0]?.path).toBe('app.txt')
      expect(states).toHaveLength(0)
    } finally {
      await removeRepositoryTargets([target])
    }
  })
})

describe('interrupted integration recovery', () => {
  it('turns an orphaned busy state into a recoverable one', () => {
    const base = completedRun([{ sourcePath: repo, path: repo, isolated: true }])
    const rebasing: RunSnapshot = { ...base, integration: { action: 'rebase', status: 'rebasing', attempt: 1, conflicts: [], fixAttempts: [] } }
    expect(reconcileInterruptedIntegration(rebasing, false)).toBe(true)
    expect(rebasing.integration?.status).toBe('failed')
    expect(rebasing.integration?.stage).toBe('interrupted')
    expect(rebasing.integration?.message).toMatch(/interrupted/)

    const fixing: RunSnapshot = { ...base, integration: { action: 'rebase', status: 'fixing', attempt: 1, conflicts: [], fixAttempts: [{ status: 'running', startedAt: '2026-12-01T00:00:00.000Z' }] } }
    expect(reconcileInterruptedIntegration(fixing, false)).toBe(true)
    expect(fixing.integration?.status).toBe('conflict')
    expect(reconcileInterruptedIntegration(fixing, true)).toBe(false)

    const conflicted: RunSnapshot = { ...base, integration: { action: 'rebase', status: 'conflict', attempt: 1, conflicts: [], fixAttempts: [] } }
    expect(reconcileInterruptedIntegration(conflicted, false)).toBe(false)
  })
})


describe('checkpointed delivery', () => {
  async function ready(sourcePath: string) {
    const target = await createRepositoryTarget(sourcePath, 'checkpoint-run', 0, true)
    writeFileSync(join(target.path, 'app.txt'), 'delivered\n')
    await checkpointDelivery(target, 'implement')
    return target
  }

  function reviewed(targets: RepositoryTarget[]) {
    const run = completedRun(targets)
    // Git mechanics fixture: a custom development-only delivery. Default workflow
    // verification and re-entry are exercised separately with real stage outputs.
    run.workflow.stages.development!.on.completed = '@complete'
    run.stages.development!.history.push(makeExecution(1, {
      repositoryRevisions: Object.fromEntries(targets.map(t => [t.sourcePath, t.deliveryHead!])),
    }))
    return run
  }

  it('rejects changed review SHAs and only advances the approved source branch', async () => {
    const target = await ready(repo)
    const run = reviewed([target])
    const execution = run.stages.development!.history[0]!
    execution.repositoryRevisions[repo] = target.baseHead!
    await mergeRun(run, deps())
    expect(run.integration?.status).toBe('failed')
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(target.baseHead)
    execution.repositoryRevisions[repo] = target.deliveryHead!
    git(repo, ['switch', '-qc', 'different-branch'])
    await mergeRun(run, deps())
    expect(run.integration?.status).toBe('failed')
    git(repo, ['switch', '-q', '-'])
    await rebaseRun(run, deps())
    expect(run.integration?.status).toBe('succeeded')
    await mergeRun(run, deps())
    expect(run.deliveryState).toBe('applied')
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(target.deliveryHead)
  })

  it('refuses stale verification evidence even when the stage has no human gate', async () => {
    const target = await ready(repo)
    const run = reviewed([target])
    run.stages.review!.history.push(makeExecution(1, {
      output: { outcome: 'approved', summary: 'review', artifact: 'review', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
      repositoryRevisions: { [repo]: target.baseHead! },
    }))
    await expect(mergeRun(run, deps())).rejects.toThrow('/helios revalidate')
    expect(run.integration).toBeUndefined()
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(target.baseHead)
    await removeRepositoryTargets([target])
  })

  it('rebases a single delivery commit on the baseline', async () => {
    const target = await ready(repo)
    try {
      const first = target.deliveryHead!
      writeFileSync(join(target.path, 'refined.txt'), 'refined\n')
      const second = await checkpointDelivery(target, 'refine')
      expect(git(target.path, ['rev-parse', `${second}^`]).trim()).toBe(target.baseHead)
      expect(second).not.toBe(first)
      const run = reviewed([target])

      // Retrying on the unchanged baseline is a no-op for Git, not a failure.
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('succeeded')
      let updated = run.repositoryTargets[0]!
      expect(updated.deliveryHead).toBe(second)
      expect(updated.deliveryBase).toBe(target.baseHead)

      writeFileSync(join(repo, 'upstream.txt'), 'upstream\n')
      commitRepo(repo, 'advance source')
      const sourceHead = git(repo, ['rev-parse', 'HEAD']).trim()
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('succeeded')
      updated = run.repositoryTargets[0]!
      expect(updated.deliveryBase).toBe(sourceHead)
      expect(updated.deliveryHead).not.toBe(second)
      expect(git(target.path, ['rev-list', '--count', `${sourceHead}..${updated.deliveryHead}`]).trim()).toBe('1')
      expect(git(target.path, ['rev-parse', `${updated.deliveryHead}^`]).trim()).toBe(sourceHead)
      expect(git(target.path, ['show', '-s', '--format=%an <%ae>|%cn <%ce>', updated.deliveryHead!]).trim())
        .toBe('Repo User <repo@example.com>|Repo User <repo@example.com>')
      expect(updated.deliveryRebase).toMatchObject({ contentChanged: false, fromHead: second, toHead: updated.deliveryHead })

      await mergeRun(run, deps())
      expect(run.deliveryState).toBe('applied')
      expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(updated.deliveryHead)
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('delivered\n')
      expect(readFileSync(join(repo, 'refined.txt'), 'utf8')).toBe('refined\n')
      expect(readFileSync(join(repo, 'upstream.txt'), 'utf8')).toBe('upstream\n')
      expectPersistable(run)
    } finally {
      if (existsSync(target.path)) await removeRepositoryTargets([target])
    }
  })

  it('continues a conflict fix for a single delivery commit', async () => {
    const target = await createRepositoryTarget(repo, 'run-stacked-conflict', 0, true)
    try {
      writeFileSync(join(target.path, 'stack-first.txt'), 'first\n')
      const first = await checkpointDelivery(target, 'first round')
      writeFileSync(join(target.path, 'app.txt'), 'delivered\n')
      const second = await checkpointDelivery(target, 'second round')
      expect(git(target.path, ['rev-parse', `${second}^`]).trim()).toBe(target.baseHead)
      expect(second).not.toBe(first)
      writeFileSync(join(repo, 'app.txt'), 'source\n')
      commitRepo(repo, 'source edit')
      const sourceHead = git(repo, ['rev-parse', 'HEAD']).trim()
      const run = reviewed([target])

      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('conflict')
      await startConflictFix(run, deps())
      writeFileSync(join(target.path, 'app.txt'), 'resolved\n')
      await completeConflictFix(run, deps(), { status: 'succeeded' })

      expect(run.integration?.status).toBe('succeeded')
      const updated = run.repositoryTargets[0]!
      expect(updated.deliveryBase).toBe(sourceHead)
      expect(git(target.path, ['rev-list', '--count', `${sourceHead}..${updated.deliveryHead}`]).trim()).toBe('1')
      expect(git(target.path, ['rev-parse', `${updated.deliveryHead}^`]).trim()).toBe(sourceHead)
      expect(git(target.path, ['show', '-s', '--format=%cn <%ce>', updated.deliveryHead!]).trim())
        .toBe('Repo User <repo@example.com>')
      expect(updated.deliveryRebase).toMatchObject({ contentChanged: true, fromHead: second, toHead: updated.deliveryHead })
      expect(readFileSync(join(target.path, 'stack-first.txt'), 'utf8')).toBe('first\n')
      expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toBe('resolved\n')
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('applies a delivery whose source repository is on a detached HEAD', async () => {
    git(repo, ['checkout', '--detach'])
    const target = await ready(repo)
    expect(target.sourceBranch).toBeUndefined()
    await applyRepositoryTargets([target])
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(target.deliveryHead)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('delivered\n')
  })

  it('rolls back the first fast-forward if the next repository gains user edits', async () => {
    const repoB = join(root, 'repo-b')
    initRepo(repoB)
    const [a, b] = await Promise.all([ready(repo), ready(repoB)])
    const run = reviewed([a, b])
    await mergeRun(run, deps({ persist: () => {
      if (run.integration?.resumePoints?.[0]?.patchState === 'applied') writeFileSync(join(repoB, 'app.txt'), 'user edit\n')
    } }))
    expect(run.integration?.rollback).toMatchObject({ attempted: true, complete: true })
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(a.baseHead)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
    expect(readFileSync(join(repoB, 'app.txt'), 'utf8')).toBe('user edit\n')
  })

  it('recovers a fast-forward between write and acknowledgement, preserving user edits', async () => {
    const target = await ready(repo)
    const run = reviewed([target])
    let persisted: RunSnapshot | undefined
    await mergeRun(run, deps({ persist: () => {
      if (run.integration?.resumePoints?.[0]?.patchState === 'started') persisted = runSnapshotSchema.parse(structuredClone(run))
    } }))
    const resumed = persisted!
    expect(reconcileInterruptedIntegration(resumed, false)).toBe(true)
    writeFileSync(join(repo, 'app.txt'), 'user edit\n')
    await abortRun(resumed, deps())
    expect(resumed.integration?.rollback?.complete).toBe(false)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('user edit\n')
    git(repo, ['restore', 'app.txt'])
    await abortRun(resumed, deps())
    expect(resumed.integration?.rollback?.complete).toBe(true)
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(target.baseHead)
  })

  it('switches the source branch and rebases the approved delivery onto it', async () => {
    const target = await ready(repo)
    try {
      const originalHead = target.deliveryHead!
      const execution = makeExecution(1, {
        repositoryRevisions: { [repo]: originalHead },
        repositoryExecutions: [{
          sourcePath: repo,
          path: target.path,
          isolated: true,
          status: 'completed',
          revision: originalHead,
          startedAt: '2026-12-01T00:01:00.000Z',
          endedAt: '2026-12-01T00:02:00.000Z',
        }],
      })
      const run = completedRun([target])
      run.stages.development = { visits: 1, status: 'completed', history: [execution] }
      run.approvalHistory.push({
        stage: 'testing',
        attempt: 1,
        action: 'approved',
        outcome: 'passed',
        target: '@complete',
        repositoryRevisions: { [repo]: originalHead },
        decidedAt: '2026-12-01T00:03:00.000Z',
      })
      const baseBranch = git(repo, ['branch', '--show-current']).trim()
      git(repo, ['switch', '-qc', 'release'])
      writeFileSync(join(repo, 'release.txt'), 'release line\n')
      commitRepo(repo, 'release advance')
      const releaseHead = git(repo, ['rev-parse', 'HEAD']).trim()
      git(repo, ['switch', '-q', baseBranch])

      await rebaseRun(run, deps(), { branches: ['release'] })
      const updated = run.repositoryTargets[0]!

      expect(run.integration?.status).toBe('succeeded')
      expect(git(repo, ['branch', '--show-current']).trim()).toBe('release')
      expect(updated.sourceBranch).toBe('refs/heads/release')
      expect(updated.sourceBranches).toEqual(expect.arrayContaining([baseBranch, 'release']))
      expect(updated.deliveryHead).not.toBe(originalHead)
      expect(updated.deliveryBase).toBe(releaseHead)
      expect(updated.baseHead).toBe(releaseHead)
      expect(updated.deliveryRebase).toMatchObject({
        fromHead: originalHead,
        toHead: updated.deliveryHead,
        contentChanged: false,
      })
      expect(execution.repositoryRevisions[repo]).toBe(originalHead)
      expect(execution.repositoryExecutions[0]?.revision).toBe(originalHead)
      expect(run.approvalHistory[0]?.repositoryRevisions[repo]).toBe(originalHead)
      expect(deliveryDecision(run).actions.merge).toEqual({ enabled: false, reason: 'reapprovalRequired' })
      await revalidateRun(run, deps())
      expect(run.status).toBe('running')
      expect(deliveryDecision(run).actions.merge.enabled).toBe(false)
      expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(releaseHead)
      expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toBe('delivered\n')
      expect(readFileSync(join(repo, 'release.txt'), 'utf8')).toBe('release line\n')
      expectPersistable(run)
    } finally {
      if (existsSync(target.path)) await removeRepositoryTargets([target])
    }
  })

  it('requires confirmation when conflict resolution changes the approved content', async () => {
    const target = await ready(repo)
    try {
      const originalHead = target.deliveryHead!
      writeFileSync(join(repo, 'app.txt'), 'source\n')
      commitRepo(repo, 'source edit')
      const run = reviewed([target])
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('conflict')

      await startConflictFix(run, deps())
      writeFileSync(join(target.path, 'app.txt'), 'resolved\n')
      await completeConflictFix(run, deps(), { status: 'succeeded' })

      const updated = run.repositoryTargets[0]!
      expect(run.integration?.status).toBe('succeeded')
      expect(updated.deliveryHead).not.toBe(originalHead)
      expect(updated.deliveryRebase).toMatchObject({ contentChanged: true, fromHead: originalHead })
      expect(updated.deliveryRebase?.revalidatedAt).toBeUndefined()
      expect(run.stages.development?.history[0]?.repositoryRevisions[repo]).toBe(originalHead)
      expect(deliveryDecision(run).actions.merge).toEqual({ enabled: false, reason: 'reapprovalRequired' })
      expect(deliveryDecision(run).actions.revalidate).toEqual({ enabled: true })
      await expect(mergeRun(run, deps())).rejects.toThrow(/must be confirmed/)
      const recordedToHead = updated.deliveryRebase!.toHead
      updated.deliveryRebase!.toHead = 'f'.repeat(40)
      await expect(revalidateRun(run, deps())).rejects.toThrow(/no longer matches/)
      updated.deliveryRebase!.toHead = recordedToHead

      await revalidateRun(run, deps())
      expect(updated.deliveryRebase?.revalidatedAt).toBeTruthy()
      expect(run.stages.development?.history[0]?.repositoryRevisions[repo]).toBe(originalHead)
      expect(deliveryDecision(run).actions.merge).toEqual({ enabled: true })

      await mergeRun(run, deps())
      expect(run.deliveryState).toBe('applied')
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('resolved\n')
      expectPersistable(run)
    } finally {
      if (existsSync(target.path)) await removeRepositoryTargets([target])
    }
  })

  it('aborts a checkpointed rebase conflict without losing the delivery commit', async () => {
    const target = await ready(repo)
    try {
      const originalHead = target.deliveryHead!
      writeFileSync(join(repo, 'app.txt'), 'source\n')
      commitRepo(repo, 'source edit')
      const run = reviewed([target])
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('conflict')
      expect(await rebaseInProgress(target.path)).toBe(true)

      await abortRun(run, deps())

      const updated = run.repositoryTargets[0]!
      expect(run.integration?.status).toBe('aborted')
      expect(await rebaseInProgress(target.path)).toBe(false)
      expect(updated.deliveryHead).toBe(originalHead)
      expect(updated.deliveryRebase).toBeUndefined()
      expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toBe('delivered\n')
      expect(run.deliveryState).toBe('pending')
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('refreshes local branch choices and omits branches used by other worktrees', async () => {
    const target = await ready(repo)
    try {
      const baseBranch = git(repo, ['branch', '--show-current']).trim()
      git(repo, ['branch', 'feature'])
      const run = reviewed([target])
      await refreshBranchLists(run, deps())
      const updated = run.repositoryTargets[0]!
      expect(updated.sourceBranches).toEqual(expect.arrayContaining([baseBranch, 'feature']))
      expect(updated.sourceBranches).not.toContain(updated.deliveryBranch)
      expectPersistable(run)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('blocks an unavailable rebase branch before changing any source checkout', async () => {
    const target = await ready(repo)
    try {
      const baseBranch = git(repo, ['branch', '--show-current']).trim()
      const run = reviewed([target])
      await rebaseRun(run, deps(), { branches: ['does-not-exist'] })
      expect(run.integration?.status).toBe('failed')
      expect(run.integration?.message).toMatch(/Branch is not available/)
      expect(git(repo, ['branch', '--show-current']).trim()).toBe(baseBranch)
      expect((run.repositoryTargets[0] as RepositoryTarget).deliveryHead).toBe(target.deliveryHead)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('blocks switching to a rebase branch while the source repository is dirty', async () => {
    const target = await ready(repo)
    try {
      const baseBranch = git(repo, ['branch', '--show-current']).trim()
      git(repo, ['branch', 'release'])
      writeFileSync(join(repo, 'app.txt'), 'user edit\n')
      const run = reviewed([target])
      await rebaseRun(run, deps(), { branches: ['release'] })
      expect(run.integration?.status).toBe('failed')
      expect(run.integration?.message).toMatch(/uncommitted changes/)
      expect(git(repo, ['branch', '--show-current']).trim()).toBe(baseBranch)
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('user edit\n')
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('keeps the selected current branch for the dash placeholder and on a repeated rebase', async () => {
    const target = await ready(repo)
    try {
      const baseBranch = git(repo, ['branch', '--show-current']).trim()
      writeFileSync(join(repo, 'other.txt'), 'advance\n')
      commitRepo(repo, 'advance')
      const sourceHead = git(repo, ['rev-parse', 'HEAD']).trim()
      const run = reviewed([target])
      await rebaseRun(run, deps(), { branches: ['-'] })
      expect(run.integration?.status).toBe('succeeded')
      const updated = run.repositoryTargets[0]!
      expect(updated.sourceBranch).toBe(`refs/heads/${baseBranch}`)
      expect(updated.deliveryBase).toBe(sourceHead)

      await rebaseRun(run, deps(), { branches: [baseBranch] })
      expect(run.integration?.status).toBe('succeeded')
      expect(updated.sourceBranch).toBe(`refs/heads/${baseBranch}`)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('reports a source HEAD moved while cancelling a checkpointed rebase', async () => {
    const target = await ready(repo)
    try {
      writeFileSync(join(repo, 'app.txt'), 'source\n')
      commitRepo(repo, 'source edit')
      const run = reviewed([target])
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('conflict')
      writeFileSync(join(repo, 'later.txt'), 'later\n')
      commitRepo(repo, 'later')
      await abortRun(run, deps())
      expect(run.integration?.rollback).toMatchObject({ attempted: true, complete: false })
      expect(run.integration?.message).toMatch(/did not fully complete/)
      expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toBe('delivered\n')
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('rejects confirming a rebase when no result is waiting', async () => {
    const target = await ready(repo)
    try {
      const run = reviewed([target])
      await expect(revalidateRun(run, deps())).rejects.toThrow(/no rebase result waiting/)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('cuts the worktree from the selected base branch and applies by advancing that branch only', async () => {
    const mainBranch = git(repo, ['branch', '--show-current']).trim()
    git(repo, ['switch', '-qc', 'release/next'])
    writeFileSync(join(repo, 'release.txt'), 'release only\n')
    commitRepo(repo, 'release base')
    const releaseHead = git(repo, ['rev-parse', 'HEAD']).trim()
    git(repo, ['switch', '-q', mainBranch])
    const target = await createRepositoryTarget(repo, 'run-selected-branch', 0, true, undefined, undefined, 'release/next')
    try {
      expect(target.isolated).toBe(true)
      expect(target.baseBranch).toBe('release/next')
      expect(target.baseHead).toBe(releaseHead)
      expect(target.sourceBranch).toBe('refs/heads/release/next')
      expect(target.checkedOutBranch).toBe(`refs/heads/${mainBranch}`)
      expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toBe('v1\n')
      expect(readFileSync(join(target.path, 'release.txt'), 'utf8')).toBe('release only\n')
      expect(git(repo, ['branch', '--show-current']).trim()).toBe(mainBranch)
      writeFileSync(join(target.path, 'delivered.txt'), 'delivered\n')
      await checkpointDelivery(target, 'deliver on selected branch')
      const run = reviewed([target])
      await mergeRun(run, deps())
      expect(run.integration?.status).toBe('succeeded')
      expect(run.deliveryState).toBe('applied')
      expect(git(repo, ['rev-parse', 'refs/heads/release/next']).trim()).toBe(target.deliveryHead)
      expect(git(repo, ['branch', '--show-current']).trim()).toBe(mainBranch)
      expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
      expect(git(repo, ['show', 'release/next:release.txt']).trim()).toBe('release only')
      expect(git(repo, ['show', 'release/next:delivered.txt']).trim()).toBe('delivered')
      expect(existsSync(join(repo, 'delivered.txt'))).toBe(false)
      expectPersistable(run)
    } finally {
      if (existsSync(target.path)) await removeRepositoryTargets([target])
    }
  })

  it('refuses to create a worktree when the selected branch is missing or cannot be honoured', async () => {
    const mainBranch = git(repo, ['branch', '--show-current']).trim()
    await expect(createRepositoryTarget(repo, 'run-missing-branch', 0, true, undefined, undefined, 'missing')).rejects.toThrow(/Base branch does not exist/)
    git(repo, ['branch', 'release/dirty'])
    await expect(createRepositoryTarget(repo, 'run-non-isolated', 0, false, undefined, undefined, 'release/dirty'))
      .rejects.toThrow(/cannot be based on branch release\/dirty/)
    writeFileSync(join(repo, 'app.txt'), 'pending user change\n')
    await expect(createRepositoryTarget(repo, 'run-dirty-other-branch', 0, true, undefined, undefined, 'release/dirty'))
      .rejects.toThrow(/repository is dirty/)
    const fallback = await createRepositoryTarget(repo, 'run-dirty-same-branch', 0, true, undefined, undefined, mainBranch)
    expect(fallback).toMatchObject({ isolated: false, path: repo, baseBranch: mainBranch })
    expect(fallback.warning).toContain('Worktree')
  })

  it('rolls back a ref-only fast-forward when a later repository fails to apply', async () => {
    const mainBranch = git(repo, ['branch', '--show-current']).trim()
    git(repo, ['branch', 'release'])
    const targetA = await createRepositoryTarget(repo, 'run-ref-rollback-a', 0, true, undefined, undefined, 'release')
    const repoB = join(root, 'repo-b-ref')
    initRepo(repoB)
    const mainBranchB = git(repoB, ['branch', '--show-current']).trim()
    git(repoB, ['branch', 'release'])
    const targetB = await createRepositoryTarget(repoB, 'run-ref-rollback-b', 0, true, undefined, undefined, 'release')
    try {
      writeFileSync(join(targetA.path, 'app.txt'), 'delivered a\n')
      await checkpointDelivery(targetA, 'deliver a')
      writeFileSync(join(targetB.path, 'app.txt'), 'delivered b\n')
      await checkpointDelivery(targetB, 'deliver b')
      const beforeA = git(repo, ['rev-parse', 'refs/heads/release']).trim()
      const beforeB = git(repoB, ['rev-parse', 'refs/heads/release']).trim()
      const run = reviewed([targetA, targetB])
      let dirtied = false
      await mergeRun(run, deps({
        persist: () => {
          if (!dirtied && run.integration?.resumePoints?.length === 2) {
            dirtied = true
            writeFileSync(join(repoB, 'user-edit.txt'), 'user change\n')
          }
        },
      }))
      expect(run.integration?.status).toBe('failed')
      expect(run.integration?.rollback).toMatchObject({ attempted: true, complete: true })
      expect(run.deliveryState).toBe('pending')
      expect(git(repo, ['rev-parse', 'refs/heads/release']).trim()).toBe(beforeA)
      expect(git(repo, ['branch', '--show-current']).trim()).toBe(mainBranch)
      expect(git(repoB, ['rev-parse', 'refs/heads/release']).trim()).toBe(beforeB)
      expect(git(repoB, ['branch', '--show-current']).trim()).toBe(mainBranchB)
      expect(existsSync(join(repo, 'delivered.txt'))).toBe(false)
      expect(readFileSync(join(repoB, 'user-edit.txt'), 'utf8')).toBe('user change\n')
      expectPersistable(run)
    } finally {
      if (existsSync(targetA.path)) await removeRepositoryTargets([targetA])
      if (existsSync(targetB.path)) await removeRepositoryTargets([targetB])
    }
  })

  it('keeps a selected-branch delivery applicable after rejecting a rebase onto an unrelated base', async () => {
    const mainBranch = git(repo, ['branch', '--show-current']).trim()
    git(repo, ['switch', '-qc', 'release/rebase'])
    writeFileSync(join(repo, 'release-only.txt'), 'release\n')
    commitRepo(repo, 'release base')
    git(repo, ['switch', '-q', mainBranch])
    const target = await createRepositoryTarget(repo, 'run-ref-rebase', 0, true, undefined, undefined, 'release/rebase')
    try {
      writeFileSync(join(target.path, 'delivered.txt'), 'delivered\n')
      await checkpointDelivery(target, 'deliver from release base')
      const run = reviewed([target])
      await rebaseRun(run, deps())
      expect(run.integration?.status).toBe('failed')
      expect(run.integration?.message).toMatch(/neither the rebase target/)
      const updated = run.repositoryTargets[0]!
      expect(updated.checkedOutBranch).toBe(`refs/heads/${mainBranch}`)
      expect(updated.baseBranch).toBe('release/rebase')
      expect(updated.sourceBranch).toBe('refs/heads/release/rebase')
      expect(updated.deliveryHead).toBe(target.deliveryHead)
      expect(git(repo, ['branch', '--show-current']).trim()).toBe(mainBranch)
      expect(readFileSync(join(target.path, 'delivered.txt'), 'utf8')).toBe('delivered\n')
      await mergeRun(run, deps())
      expect(run.integration?.status).toBe('succeeded')
      expect(run.deliveryState).toBe('applied')
      expect(git(repo, ['rev-parse', 'refs/heads/release/rebase']).trim()).toBe(target.deliveryHead)
      expect(git(repo, ['branch', '--show-current']).trim()).toBe(mainBranch)
      expect(git(repo, ['show', 'release/rebase:delivered.txt']).trim()).toBe('delivered')
      expect(existsSync(join(repo, 'release-only.txt'))).toBe(false)
    } finally {
      if (existsSync(target.path)) await removeRepositoryTargets([target])
    }
  })
})
