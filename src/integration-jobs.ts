import type { RepositoryTarget } from './domain.js'

/**
 * Durable target-branch integration requests. This is the queue record of a
 * user's merge intent; Git work stays in the run's isolated worktree until the
 * short final apply. A later worker can claim `queued` jobs without changing
 * the record's meaning.
 */
export const integrationJobStates = [
  'queued',
  'processing',
  'integrated',
  'needs_revalidation',
  'conflict',
  'blocked',
  'applied',
  'cancelled',
] as const

export type IntegrationJobState = (typeof integrationJobStates)[number]

export interface IntegrationJob {
  id: string
  runId: string
  sessionId: string
  queueKey: string
  sourcePath: string
  targetRef: string
  state: IntegrationJobState
  error?: string
  createdAt: string
  updatedAt: string
  /** Tail position in the target queue; preserved while processing/integrated. */
  queuedAt?: string
  /** Present while a worker owns the target-branch queue lease. */
  leaseOwner?: string
  leaseToken?: string
  heartbeatAt?: string
  /** Helios-owned ref that pins an integrated candidate until publication. */
  queueRef?: string
  candidateHead?: string
  candidateBase?: string
}

export function integrationQueueTarget(target: RepositoryTarget): { sourcePath: string; targetRef: string } | undefined {
  if (!target.sourceBranch?.startsWith('refs/heads/')) return undefined
  return { sourcePath: target.sourcePath, targetRef: target.sourceBranch }
}

/** Stable key for a repository target branch, independent of the run's worktree. */
export function integrationQueueKey(sourcePath: string, targetRef: string): string {
  return JSON.stringify([sourcePath, targetRef])
}

export const INTEGRATION_SESSION_UNAVAILABLE_ERROR = 'Session agent is not loaded; job deferred.'

/** Only single-repository queue-v1 deliveries are durable queue jobs in v1. */
export function singletonQueueTarget(targets: readonly RepositoryTarget[]): RepositoryTarget | undefined {
  return targets.length === 1 ? targets[0] : undefined
}
