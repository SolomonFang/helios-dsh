import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it } from 'vitest'
import { RunStore } from '../src/run-store.js'
import { INTEGRATION_SESSION_UNAVAILABLE_ERROR } from '../src/integration-jobs.js'
import { makeRun } from './helpers.js'

let root = ''

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
})

describe('durable integration jobs', () => {
  it('persists and reuses one unfinished request for a run across store reloads', () => {
    root = mkdtempSync(join(tmpdir(), 'helios-jobs-'))
    const path = join(root, 'helios.sqlite')
    const run = makeRun({ status: 'completed', deliveryState: 'pending', sessionId: 'session-1', deliveryProtocol: 'queue-v1' })
    const agent = { session: { id: run.sessionId } } as unknown as Agent
    const target = { sourcePath: '/repo', targetRef: 'refs/heads/main' }

    let store = new RunStore(path)
    store.save(agent, run)
    const created = store.ensureIntegrationJob(run, target)
    expect(created).toMatchObject({
      runId: run.id,
      sessionId: run.sessionId,
      sourcePath: '/repo',
      targetRef: 'refs/heads/main',
      state: 'queued',
    })
    const waiting = store.updateIntegrationJob(created.id, 'needs_revalidation', 'review evidence is stale')
    expect(waiting).toMatchObject({ state: 'needs_revalidation', error: 'review evidence is stale' })
    expect(store.requeueRevalidationJobs(run.id)).toBe(1)
    expect(store.latestIntegrationJob(run.id)).toMatchObject({ id: created.id, state: 'queued' })
    expect(store.requeueRevalidationJobs(run.id)).toBe(0)
    const reused = store.ensureIntegrationJob(run, target)
    expect(reused.id).toBe(created.id)
    expect(reused.state).toBe('queued')
    expect(reused.error).toBeUndefined()
    store.close()

    store = new RunStore(path)
    expect(store.latestIntegrationJob(run.id)).toMatchObject({ id: created.id, state: 'queued' })
    store.updateIntegrationJob(created.id, 'applied')
    expect(store.latestIntegrationJob(run.id)?.state).toBe('applied')
    const next = store.ensureIntegrationJob(run, target)
    expect(next.id).not.toBe(created.id)
    expect(store.listIntegrationJobs()).toHaveLength(2)
    store.close()
  })

  it('leases only one job per target-branch queue and requeues a crashed owner', () => {
    root = mkdtempSync(join(tmpdir(), 'helios-jobs-lease-'))
    const path = join(root, 'helios.sqlite')
    const runA = makeRun({ id: '00000000-0000-4000-8000-000000000011', status: 'completed', deliveryState: 'pending', deliveryProtocol: 'queue-v1' })
    const runB = makeRun({ id: '00000000-0000-4000-8000-000000000012', status: 'completed', deliveryState: 'pending', deliveryProtocol: 'queue-v1' })
    const agent = { session: { id: runA.sessionId } } as unknown as Agent
    const target = { sourcePath: '/repo', targetRef: 'refs/heads/main' }

    const store = new RunStore(path)
    store.save(agent, runA)
    store.save(agent, runB)
    const jobA = store.ensureIntegrationJob(runA, target)
    const jobB = store.ensureIntegrationJob(runB, target)
    const claimedA = store.claimIntegrationJob(jobA.id)
    expect(claimedA).toMatchObject({ id: jobA.id, state: 'processing', leaseOwner: expect.any(String), leaseToken: expect.any(String) })
    expect(store.claimIntegrationJob(jobA.id)).toBeUndefined()
    expect(store.claimIntegrationJob(jobB.id)).toBeUndefined()
    expect(store.claimNextIntegrationJob()).toBeUndefined()
    expect(store.refreshIntegrationJobLease(jobA.id, claimedA!.leaseToken!)).toBe(true)
    expect(store.releaseIntegrationJob(jobA.id, claimedA!.leaseToken!, 'integrated', undefined, {
      queueRef: 'refs/heads/helios/queue/test',
      head: 'a'.repeat(40),
      base: 'b'.repeat(40),
    })).toMatchObject({ state: 'integrated', queueRef: 'refs/heads/helios/queue/test' })
    expect(store.claimIntegrationJob(jobB.id)).toBeUndefined()
    const integratedAgain = store.claimNextIntegrationJob()
    expect(integratedAgain).toMatchObject({ id: jobA.id, state: 'processing' })
    expect(store.claimIntegrationJob(jobB.id)).toBeUndefined()
    expect(store.releaseIntegrationJob(jobA.id, integratedAgain!.leaseToken!, 'applied')).toMatchObject({ state: 'applied' })

    const claimedB = store.claimNextIntegrationJob()
    expect(claimedB?.id).toBe(jobB.id)
    store.close()

    const reopened = new RunStore(path)
    expect(reopened.latestIntegrationJob(runB.id)).toMatchObject({ id: jobB.id, state: 'queued', error: 'Interrupted integration job was requeued.' })
    expect(reopened.latestIntegrationJob(runB.id)?.leaseOwner).toBeUndefined()
    reopened.close()
  })

  it('claims queued jobs in target-branch FIFO order even when a newer job is requested directly', () => {
    root = mkdtempSync(join(tmpdir(), 'helios-jobs-fifo-'))
    const path = join(root, 'helios.sqlite')
    const runA = makeRun({ id: '00000000-0000-4000-8000-000000000021', status: 'completed', deliveryState: 'pending', deliveryProtocol: 'queue-v1' })
    const runB = makeRun({ id: '00000000-0000-4000-8000-000000000022', status: 'completed', deliveryState: 'pending', deliveryProtocol: 'queue-v1' })
    const agent = { session: { id: runA.sessionId } } as unknown as Agent
    const target = { sourcePath: '/repo', targetRef: 'refs/heads/main' }
    const store = new RunStore(path)
    try {
      store.save(agent, runA)
      store.save(agent, runB)
      const first = store.ensureIntegrationJob(runA, target)
      const second = store.ensureIntegrationJob(runB, target)
      expect(store.claimIntegrationJob(second.id)).toBeUndefined()
      const claimed = store.claimNextIntegrationJob()
      expect(claimed?.id).toBe(first.id)
      expect(store.claimIntegrationJob(second.id)).toBeUndefined()
      expect(store.releaseIntegrationJob(first.id, claimed!.leaseToken!, 'applied')).toMatchObject({ state: 'applied' })
      const next = store.claimIntegrationJob(second.id)
      expect(next?.id).toBe(second.id)
      store.releaseIntegrationJob(second.id, next!.leaseToken!, 'applied')
    } finally {
      store.close()
    }
  })

  it('reclaims a dead worker lease inside a live store before another claim', () => {
    root = mkdtempSync(join(tmpdir(), 'helios-jobs-dead-lease-'))
    const path = join(root, 'helios.sqlite')
    const run = makeRun({ id: '00000000-0000-4000-8000-000000000023', status: 'completed', deliveryState: 'pending', deliveryProtocol: 'queue-v1' })
    const agent = { session: { id: run.sessionId } } as unknown as Agent
    const target = { sourcePath: '/repo', targetRef: 'refs/heads/main' }
    const first = new RunStore(path)
    const second = new RunStore(path)
    try {
      first.save(agent, run)
      const job = first.ensureIntegrationJob(run, target)
      expect(first.claimIntegrationJob(job.id)?.state).toBe('processing')
      first.close()
      const reclaimed = second.claimIntegrationJob(job.id)
      expect(reclaimed).toMatchObject({ id: job.id, state: 'processing', leaseOwner: expect.any(String) })
      if (reclaimed?.leaseToken) second.releaseIntegrationJob(job.id, reclaimed.leaseToken, 'applied')
    } finally {
      second.close()
    }
  })

  it('defers an unavailable-session head and can rejoin the tail when the session returns', () => {
    root = mkdtempSync(join(tmpdir(), 'helios-jobs-deferred-'))
    const path = join(root, 'helios.sqlite')
    const run = makeRun({ id: '00000000-0000-4000-8000-000000000024', status: 'completed', deliveryState: 'pending', deliveryProtocol: 'queue-v1' })
    const agent = { session: { id: run.sessionId } } as unknown as Agent
    const target = { sourcePath: '/repo', targetRef: 'refs/heads/main' }
    const store = new RunStore(path)
    try {
      store.save(agent, run)
      const job = store.ensureIntegrationJob(run, target)
      expect(store.deferSessionUnavailableJob(job.id)).toMatchObject({ state: 'blocked', error: INTEGRATION_SESSION_UNAVAILABLE_ERROR })
      expect(store.claimNextIntegrationJob()).toBeUndefined()
      expect(store.requeueSessionDeferredJob(job.id)).toMatchObject({ id: job.id, state: 'queued' })
      store.updateIntegrationJob(job.id, 'integrated')
      expect(store.deferSessionUnavailableJob(job.id)).toMatchObject({ state: 'blocked', error: INTEGRATION_SESSION_UNAVAILABLE_ERROR })
      expect(store.requeueSessionDeferredJob(job.id)).toMatchObject({ id: job.id, state: 'queued' })
      expect(store.claimNextIntegrationJob()?.id).toBe(job.id)
    } finally {
      store.close()
    }
  })
})
