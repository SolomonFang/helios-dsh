import { describe, expect, it } from 'vitest'
import type { IntegrationJob, IntegrationJobState } from '../src/integration-jobs.js'
import { planIntegrationJobs, selectIntegrationJobs } from '../src/integration-queue-scheduler.js'

function job(id: string, state: IntegrationJobState, queueKey: string, overrides: Partial<IntegrationJob> = {}): IntegrationJob {
  return {
    id,
    runId: `run-${id}`,
    sessionId: `session-${id}`,
    queueKey,
    sourcePath: '/repo',
    targetRef: 'refs/heads/main',
    state,
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
    ...overrides,
  }
}

describe('integration queue scheduler', () => {
  it('selects at most one runnable job per target queue', () => {
    const jobs = [
      job('a1', 'queued', 'queue-a'),
      job('a2', 'queued', 'queue-a'),
      job('b1', 'queued', 'queue-b'),
    ]
    expect(selectIntegrationJobs(jobs, () => true, new Set(), 3)).toEqual([
      { id: 'a1', queueKey: 'queue-a', sessionId: 'session-a1' },
      { id: 'b1', queueKey: 'queue-b', sessionId: 'session-b1' },
    ])
  })

  it('skips an occupied queue and defers an unavailable queued head without selecting its successor', () => {
    const jobs = [
      job('a', 'processing', 'queue-a', { leaseOwner: 'host', leaseToken: 'token' }),
      job('a2', 'queued', 'queue-a'),
      job('b1', 'queued', 'queue-b', { sessionId: 'missing' }),
      job('b2', 'queued', 'queue-b'),
      job('c1', 'queued', 'queue-c'),
    ]
    const plan = planIntegrationJobs(jobs, sessionId => sessionId !== 'missing', new Set(), 4)
    expect(plan.selected).toEqual([
      { id: 'c1', queueKey: 'queue-c', sessionId: 'session-c1' },
    ])
    expect(plan.deferred.map(job => job.id)).toEqual(['b1'])
  })

  it('defers an unavailable integrated candidate and lets another target queue continue', () => {
    const jobs = [
      job('a1', 'integrated', 'queue-a', { sessionId: 'missing' }),
      job('a2', 'queued', 'queue-a'),
      job('b1', 'queued', 'queue-b'),
    ]
    const plan = planIntegrationJobs(jobs, sessionId => sessionId !== 'missing', new Set(), 4)
    expect(plan.selected).toEqual([{ id: 'b1', queueKey: 'queue-b', sessionId: 'session-b1' }])
    expect(plan.deferred.map(job => job.id)).toEqual(['a1'])
  })

  it('prioritizes an integrated queue head and respects in-flight and limit caps', () => {
    const jobs = [
      job('a1', 'integrated', 'queue-a'),
      job('a2', 'queued', 'queue-a'),
      job('b1', 'queued', 'queue-b'),
      job('c1', 'queued', 'queue-c'),
    ]
    expect(selectIntegrationJobs(jobs, () => true, new Set(['queue-b']), 1)).toEqual([
      { id: 'a1', queueKey: 'queue-a', sessionId: 'session-a1' },
    ])
    expect(selectIntegrationJobs(jobs, () => true, new Set(), 2)).toEqual([
      { id: 'a1', queueKey: 'queue-a', sessionId: 'session-a1' },
      { id: 'b1', queueKey: 'queue-b', sessionId: 'session-b1' },
    ])
  })
})
