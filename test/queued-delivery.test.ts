import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { RepositoryTarget, RunSnapshot } from '../src/domain.js'
import { DeliveryOperations, type DeliveryOperationsHost } from '../src/delivery/delivery-operations.js'
import { deliveryTokenFor } from '../src/delivery-confirmation.js'
import { checkpointDelivery, createRepositoryTarget } from '../src/isolation.js'
import { mergeRun, queuedDeliveryNeedsRebase, rebaseRun, type IntegrationDependencies } from '../src/integration.js'
import { deliveryDecision } from '../src/integration-rules.js'
import { integrationQueueKey, type IntegrationJob } from '../src/integration-jobs.js'
import type { RunStore } from '../src/run-store.js'
import { makeExecution, makeRun } from './helpers.js'

let root = ''
let repo = ''
let baseBranch = ''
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

function initRepo(path: string): void {
  mkdirSync(path, { recursive: true })
  git(path, ['init', '-q'])
  writeFileSync(join(path, 'app.txt'), 'v1\n')
  commitRepo(path, 'init')
  git(path, ['config', 'user.name', 'Repo User'])
  git(path, ['config', 'user.email', 'repo@example.com'])
}

function deps(): IntegrationDependencies {
  return { persist: () => {} }
}

function queuedRun(targets: RepositoryTarget[]): RunSnapshot {
  const run = makeRun({
    status: 'completed',
    currentStage: 'testing',
    deliveryState: 'pending',
    deliveryProtocol: 'queue-v1',
    repositoryTargets: targets,
  })
  // Mechanics fixture: the scenario isolates delivery behaviour from the
  // review/testing workflow, which has its own coverage.
  run.workflow.stages.development!.on.completed = '@complete'
  run.stages.development!.history.push(makeExecution(1, {
    repositoryRevisions: Object.fromEntries(targets.map(target => [target.sourcePath, target.deliveryHead!])),
  }))
  return run
}

async function deliveredTarget(runId: string): Promise<RepositoryTarget> {
  const target = await createRepositoryTarget(repo, `${runId}-${randomUUID().slice(0, 8)}`, 0, true, undefined, undefined, baseBranch)
  writeFileSync(join(target.path, 'app.txt'), 'delivered\n')
  await checkpointDelivery(target, 'implement')
  return target
}

function operationsFor(run: RunSnapshot, onLock?: () => void) {
  const locks: string[][] = []
  const saves: RunSnapshot[] = []
  const jobs: IntegrationJob[] = []
  const host: DeliveryOperationsHost = {
    ctx: { logger: { warn: vi.fn() } } as unknown as DeliveryOperationsHost['ctx'],
    store: {
      save: (_agent: Agent, snapshot: RunSnapshot) => { saves.push(snapshot) },
      acquireRepositoryLocks: (_runId: string, keys: readonly string[]) => {
        locks.push([...keys])
        onLock?.()
        return { token: 'test-lock', keys }
      },
      releaseRepositoryLocks: () => {},
      ensureIntegrationJob: (snapshot: RunSnapshot, target: { sourcePath: string; targetRef: string }) => {
        let job = jobs.find(item => item.runId === snapshot.id && item.state !== 'applied' && item.state !== 'cancelled')
        if (job) {
          if (job.leaseOwner || job.state === 'processing') return { ...job }
          const now = new Date().toISOString()
          job.state = 'queued'
          job.targetRef = target.targetRef
          job.queueKey = integrationQueueKey(target.sourcePath, target.targetRef)
          delete job.error
          job.updatedAt = now
          job.queuedAt = now
          return { ...job }
        }
        const now = new Date().toISOString()
        job = {
          id: `job-${jobs.length + 1}`,
          runId: snapshot.id,
          sessionId: snapshot.sessionId,
          queueKey: integrationQueueKey(target.sourcePath, target.targetRef),
          sourcePath: target.sourcePath,
          targetRef: target.targetRef,
          state: 'queued',
          createdAt: now,
          updatedAt: now,
          queuedAt: now,
        }
        jobs.push(job)
        return { ...job }
      },
      updateIntegrationJob: (id: string, state: IntegrationJob['state'], error?: string) => {
        const job = jobs.find(item => item.id === id)
        if (!job) return undefined
        job.state = state
        if (error) job.error = error
        else delete job.error
        job.updatedAt = new Date().toISOString()
        return { ...job }
      },
      claimIntegrationJob: (id: string) => {
        const index = jobs.findIndex(item => item.id === id)
        const job = index >= 0 ? jobs[index] : undefined
        if (!job || (job.state !== 'queued' && job.state !== 'integrated') || job.leaseOwner) return undefined
        if (jobs.some(item => item.queueKey === job.queueKey && item.id !== job.id && (item.leaseOwner || item.state === 'integrated'))) return undefined
        if (job.state === 'queued' && jobs.some((item, itemIndex) => itemIndex < index
          && item.queueKey === job.queueKey && item.state === 'queued' && !item.leaseOwner)) return undefined
        job.state = 'processing'
        job.leaseOwner = 'test-owner'
        job.leaseToken = `token-${job.id}`
        job.heartbeatAt = new Date().toISOString()
        return { ...job }
      },
      releaseIntegrationJob: (
        id: string,
        token: string,
        state: IntegrationJob['state'],
        error?: string,
        candidate?: { queueRef: string; head: string; base: string },
      ) => {
        const job = jobs.find(item => item.id === id && item.leaseToken === token)
        if (!job) return undefined
        job.state = state
        delete job.leaseOwner
        delete job.leaseToken
        delete job.heartbeatAt
        if (candidate) {
          job.queueRef = candidate.queueRef
          job.candidateHead = candidate.head
          job.candidateBase = candidate.base
        }
        if (error) job.error = error
        else delete job.error
        if (state === 'queued') job.queuedAt = new Date().toISOString()
        job.updatedAt = new Date().toISOString()
        return { ...job }
      },
    } as unknown as RunStore,
    language: () => 'zh',
    config: () => { throw new Error('configuration is not needed for the delivery fixture') },
    workspaceFor: () => repo,
    isStopping: () => false,
    serialized: async (_agent, operation) => operation(),
    read: async () => run,
    drive: vi.fn(),
  }
  return { ops: new DeliveryOperations(host), locks, jobs, saves }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-queued-'))
  process.env.DSH_HOME = join(root, 'home')
  repo = join(root, 'repo')
  initRepo(repo)
  baseBranch = git(repo, ['symbolic-ref', '--short', 'HEAD']).trim()
})

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

describe('queued delivery protocol', () => {
  it('replays onto the target branch while the source checkout is on another dirty branch, then advances only that ref', async () => {
    const target = await deliveredTarget('queued-move')
    git(repo, ['switch', '-qc', 'operator-work'])
    writeFileSync(join(repo, 'upstream.txt'), 'incoming\n')
    commitRepo(repo, 'advance target branch')
    const advanced = git(repo, ['rev-parse', 'HEAD']).trim()
    git(repo, ['update-ref', `refs/heads/${baseBranch}`, advanced])
    writeFileSync(join(repo, 'app.txt'), 'operator dirty edit\n')
    const operatorHead = git(repo, ['rev-parse', 'HEAD']).trim()

    const run = queuedRun([target])
    expect(await queuedDeliveryNeedsRebase(run)).toBe(true)
    await rebaseRun(run, deps())

    expect(run.integration?.status).toBe('succeeded')
    const rebased = run.repositoryTargets[0]!
    expect(rebased.deliveryBase).toBe(advanced)
    expect(rebased.deliveryHead).not.toBe(target.deliveryHead)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('operator dirty edit\n')
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(operatorHead)
    expect(deliveryDecision(run).actions.merge.enabled).toBe(true)

    await mergeRun(run, deps())
    expect(run.deliveryState).toBe('applied')
    expect(git(repo, ['rev-parse', `refs/heads/${baseBranch}`]).trim()).toBe(rebased.deliveryHead)
    // The operator's checkout and dirty edit are untouched.
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(operatorHead)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('operator dirty edit\n')
  })

  it('defers the final checked-out fast-forward while that checkout is dirty instead of rebasing from scratch', async () => {
    const target = await deliveredTarget('queued-dirty')
    writeFileSync(join(repo, 'upstream.txt'), 'incoming\n')
    commitRepo(repo, 'advance checked-out target')
    const advanced = git(repo, ['rev-parse', 'HEAD']).trim()
    writeFileSync(join(repo, 'app.txt'), 'uncommitted operator edit\n')

    const run = queuedRun([target])
    const { ops, jobs } = operationsFor(run)
    await ops.merge({} as Agent, run.id, deliveryTokenFor(run))
    expect(run.integration?.status).toBe('succeeded')
    expect(run.integration?.stage).toBe('integrated')
    expect(run.repositoryTargets[0]!.deliveryBase).toBe(advanced)
    expect(run.deliveryState).toBe('pending')
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(advanced)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('uncommitted operator edit\n')
    expect(jobs[0]?.state).toBe('integrated')
    const queueRef = jobs[0]!.queueRef!
    expect(git(repo, ['rev-parse', queueRef]).trim()).toBe(run.repositoryTargets[0]!.deliveryHead)
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(advanced)

    git(repo, ['checkout', '--', 'app.txt'])
    expect(await ops.resumeIntegrationJob({} as Agent, jobs[0]!.id)).toBe(true)
    expect(run.integration?.status).toBe('succeeded')
    expect(run.deliveryState).toBe('applied')
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(run.repositoryTargets[0]!.deliveryHead)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.state).toBe('applied')
    expect(() => git(repo, ['rev-parse', '--verify', '--quiet', queueRef])).toThrow()
  })

  it('auto-rebases a queued delivery on merge and takes the repository lock only for the final short apply', async () => {
    const target = await deliveredTarget('queued-auto')
    git(repo, ['switch', '-qc', 'operator-work'])
    writeFileSync(join(repo, 'upstream.txt'), 'incoming\n')
    commitRepo(repo, 'advance target branch')
    const advanced = git(repo, ['rev-parse', 'HEAD']).trim()
    git(repo, ['update-ref', `refs/heads/${baseBranch}`, advanced])
    writeFileSync(join(repo, 'app.txt'), 'operator dirty edit\n')

    const run = queuedRun([target])
    let deliveryBaseAtLock = ''
    const { ops, locks, jobs } = operationsFor(run, () => { deliveryBaseAtLock = run.repositoryTargets[0]?.deliveryBase ?? '' })
    const applied = await ops.merge({} as Agent, run.id, deliveryTokenFor(run))
    expect(applied.deliveryState).toBe('applied')
    expect(applied.integration?.status).toBe('succeeded')
    expect(git(repo, ['rev-parse', `refs/heads/${baseBranch}`]).trim()).toBe(applied.repositoryTargets[0]!.deliveryHead)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('operator dirty edit\n')
    // One repository lock for the final fast-forward; the candidate replay ran
    // in the run's isolated worktree before it was acquired.
    expect(locks).toHaveLength(1)
    expect(deliveryBaseAtLock).toBe(advanced)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.state).toBe('applied')
  })

  it('parks the durable job for revalidation when replay makes reviewed evidence stale', async () => {
    const target = await deliveredTarget('queued-revalidate')
    const run = queuedRun([target])
    run.workflow.stages.development!.on.completed = 'review'
    run.workflow.stages.review!.on.approved = '@complete'
    run.stages.review!.history.push(makeExecution(1, {
      repositoryRevisions: { [repo]: target.deliveryHead! },
      output: {
        outcome: 'approved', summary: 'reviewed', artifact: 'reviewed', findings: [], checks: [],
        acceptanceCriteria: [], repositoryPaths: [],
      },
    }))
    expect(deliveryDecision(run).actions.merge.enabled).toBe(true)

    writeFileSync(join(repo, 'upstream.txt'), 'incoming\n')
    commitRepo(repo, 'advance target branch')
    const advanced = git(repo, ['rev-parse', 'HEAD']).trim()
    const { ops, jobs } = operationsFor(run)
    const waiting = await ops.merge({} as Agent, run.id, deliveryTokenFor(run))

    expect(waiting.deliveryState).toBe('pending')
    expect(waiting.repositoryTargets[0]!.deliveryBase).toBe(advanced)
    expect(deliveryDecision(waiting).actions.merge.enabled).toBe(false)
    expect(jobs[0]?.state).toBe('needs_revalidation')
    expect(jobs[0]?.error).toMatch(/revalidate|confirm the rebased delivery/i)
  })

  it('lets the background entry point consume a persisted queued job without a new merge command', async () => {
    const target = await deliveredTarget('queued-worker')
    git(repo, ['switch', '-qc', 'operator-work'])
    writeFileSync(join(repo, 'upstream.txt'), 'incoming\n')
    commitRepo(repo, 'advance target branch')
    const advanced = git(repo, ['rev-parse', 'HEAD']).trim()
    git(repo, ['update-ref', `refs/heads/${baseBranch}`, advanced])
    writeFileSync(join(repo, 'app.txt'), 'operator dirty edit\n')

    const run = queuedRun([target])
    const { ops, jobs } = operationsFor(run)
    const queued: IntegrationJob = {
      id: 'worker-job',
      runId: run.id,
      sessionId: run.sessionId,
      queueKey: integrationQueueKey(target.sourcePath, target.sourceBranch!),
      sourcePath: target.sourcePath,
      targetRef: target.sourceBranch!,
      state: 'queued',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    jobs.push(queued)

    const applied = await ops.resumeIntegrationJob({} as Agent, queued.id)
    expect(applied).toBe(true)
    expect(run.deliveryState).toBe('applied')
    expect(run.repositoryTargets[0]!.deliveryBase).toBe(advanced)
    expect(jobs[0]?.state).toBe('applied')
    expect(git(repo, ['rev-parse', `refs/heads/${baseBranch}`]).trim()).toBe(run.repositoryTargets[0]!.deliveryHead)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('operator dirty edit\n')
  })

  it('returns a visible queued state when another job owns the target branch, then resumes it', async () => {
    const target = await deliveredTarget('queued-wait')
    const run = queuedRun([target])
    const { ops, jobs } = operationsFor(run)
    const queueKey = integrationQueueKey(target.sourcePath, target.sourceBranch!)
    jobs.push({
      id: 'blocker',
      runId: '00000000-0000-4000-8000-000000000099',
      sessionId: 'other-session',
      queueKey,
      sourcePath: target.sourcePath,
      targetRef: target.sourceBranch!,
      state: 'processing',
      leaseOwner: 'other-host',
      leaseToken: 'other-token',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })

    const waiting = await ops.merge({} as Agent, run.id, deliveryTokenFor(run))
    expect(waiting.deliveryState).toBe('pending')
    expect(waiting.integration).toMatchObject({ action: 'merge', status: 'idle', stage: 'queued' })
    expect(jobs).toHaveLength(2)
    expect(jobs[1]?.state).toBe('queued')

    jobs[0]!.state = 'applied'
    delete jobs[0]!.leaseOwner
    delete jobs[0]!.leaseToken
    expect(await ops.resumeIntegrationJob({} as Agent, jobs[1]!.id)).toBe(true)
    expect(run.deliveryState).toBe('applied')
    expect(jobs[1]?.state).toBe('applied')
  })

  it('does not overwrite the run snapshot when another host already leased the same job', async () => {
    const target = await deliveredTarget('queued-leased')
    const run = queuedRun([target])
    const { ops, jobs, saves } = operationsFor(run)
    const now = new Date().toISOString()
    jobs.push({
      id: 'leased-job',
      runId: run.id,
      sessionId: run.sessionId,
      queueKey: integrationQueueKey(target.sourcePath, target.sourceBranch!),
      sourcePath: target.sourcePath,
      targetRef: target.sourceBranch!,
      state: 'processing',
      leaseOwner: 'other-host',
      leaseToken: 'other-token',
      createdAt: now,
      updatedAt: now,
    })

    await expect(ops.merge({} as Agent, run.id, deliveryTokenFor(run))).rejects.toThrow(/already being processed/)
    expect(run.integration).toBeUndefined()
    expect(saves).toHaveLength(0)
    expect(jobs[0]?.state).toBe('processing')
  })

  it('removes the QueueRef when an integrated candidate needs revalidation after the target moved', async () => {
    const target = await deliveredTarget('queued-integrated-revalidate')
    const run = queuedRun([target])
    run.workflow.stages.development!.on.completed = 'review'
    run.workflow.stages.review!.on.approved = '@complete'
    run.stages.review!.history.push(makeExecution(1, {
      repositoryRevisions: { [repo]: target.deliveryHead! },
      output: {
        outcome: 'approved', summary: 'reviewed', artifact: 'reviewed', findings: [], checks: [],
        acceptanceCriteria: [], repositoryPaths: [],
      },
    }))
    writeFileSync(join(repo, 'app.txt'), 'dirty target checkout\n')
    const { ops, jobs } = operationsFor(run)

    await ops.merge({} as Agent, run.id, deliveryTokenFor(run))
    expect(jobs[0]?.state).toBe('integrated')
    const queueRef = jobs[0]!.queueRef!
    expect(git(repo, ['rev-parse', queueRef]).trim()).toBe(run.repositoryTargets[0]!.deliveryHead)

    git(repo, ['checkout', '--', 'app.txt'])
    writeFileSync(join(repo, 'upstream.txt'), 'incoming\n')
    commitRepo(repo, 'advance target while integrated')
    const advanced = git(repo, ['rev-parse', 'HEAD']).trim()

    expect(await ops.resumeIntegrationJob({} as Agent, jobs[0]!.id)).toBe(false)
    expect(jobs[0]?.state).toBe('needs_revalidation')
    expect(run.repositoryTargets[0]!.deliveryBase).toBe(advanced)
    expect(() => git(repo, ['rev-parse', '--verify', '--quiet', queueRef])).toThrow()
  })
})
