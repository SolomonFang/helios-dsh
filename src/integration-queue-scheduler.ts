import type { IntegrationJob } from './integration-jobs.js'

export interface ScheduledIntegrationJob {
  id: string
  queueKey: string
  sessionId: string
}

export interface IntegrationSchedule {
  selected: ScheduledIntegrationJob[]
  /** Queue heads whose owning session is not loaded on this Host. */
  deferred: IntegrationJob[]
}

/**
 * Choose at most one runnable job per target-branch queue. Jobs of other
 * queues remain eligible, so one busy target cannot consume every worker slot.
 */
export function planIntegrationJobs(
  jobs: readonly IntegrationJob[],
  hasAgent: (sessionId: string) => boolean,
  inFlightQueues: ReadonlySet<string>,
  limit: number,
): IntegrationSchedule {
  if (limit <= 0) return { selected: [], deferred: [] }
  const byQueue = new Map<string, IntegrationJob[]>()
  for (const job of jobs) {
    const group = byQueue.get(job.queueKey)
    if (group) group.push(job)
    else byQueue.set(job.queueKey, [job])
  }
  const selected: ScheduledIntegrationJob[] = []
  const deferred: IntegrationJob[] = []
  for (const [queueKey, group] of byQueue) {
    if (inFlightQueues.has(queueKey)) continue
    if (group.some(job => job.leaseOwner || job.state === 'processing')) continue
    const runnable = group.filter(job => job.state === 'queued' || job.state === 'integrated')
    if (!runnable.length) continue
    const integrated = runnable.filter(job => job.state === 'integrated')
    if (integrated.length > 1) continue
    const chosen = integrated[0] ?? runnable[0]!
    if (!hasAgent(chosen.sessionId)) {
      // The caller removes any QueueRef for an integrated candidate and moves
      // the request out of the head so one unloaded session cannot stall every
      // later run on the target branch. Its delivery checkpoint is retained.
      deferred.push(chosen)
      continue
    }
    selected.push({ id: chosen.id, queueKey, sessionId: chosen.sessionId })
    if (selected.length >= limit) break
  }
  return { selected, deferred }
}

export function selectIntegrationJobs(
  jobs: readonly IntegrationJob[],
  hasAgent: (sessionId: string) => boolean,
  inFlightQueues: ReadonlySet<string>,
  limit: number,
): ScheduledIntegrationJob[] {
  return planIntegrationJobs(jobs, hasAgent, inFlightQueues, limit).selected
}
