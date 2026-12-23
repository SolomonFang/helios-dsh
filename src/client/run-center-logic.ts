import type { IntegrationStatus, RunSnapshot } from '../domain.js'
import type { RunCenterItem } from '../format.js'
import { deliveryDecision, integrationBusy } from '../integration-rules.js'
import type { DisplayStatus } from './copy.js'

export type RunCenterAttentionKind = ReturnType<typeof import('../format.js').attentionKindOf>

export interface RunCenterState {
  status: RunSnapshot['status']
  currentStage?: string | undefined
  currentStageKind?: string | null | undefined
  deliveryState?: RunSnapshot['deliveryState']
  integrationStatus?: IntegrationStatus | undefined
  error?: string | undefined
  attentionKind?: RunCenterAttentionKind | undefined
  attentionSince?: string | undefined
}

export const workbenchGroups = ['attention', 'active', 'history'] as const
type WorkbenchGroup = typeof workbenchGroups[number]

export function workbenchGroup(run: RunCenterState): WorkbenchGroup {
  if (integrating(run)) return 'active'
  if (run.status === 'waiting_approval' || run.status === 'failed' || run.status === 'paused'
    || (run.status === 'completed' && run.deliveryState === 'pending')) return 'attention'
  return run.status === 'running' || run.status === 'queued' ? 'active' : 'history'
}

/** Mirror the Host ordering. Missing timestamps are never displayed as measured waits. */
export function groupRuns<T extends RunCenterState & { updatedAt: string; riskLevel?: string | undefined }>(runs: readonly T[]) {
  const groups: Record<WorkbenchGroup, T[]> = { attention: [], active: [], history: [] }
  for (const run of runs) groups[workbenchGroup(run)].push(run)
  groups.attention.sort((a, b) => (b.riskLevel ?? '').localeCompare(a.riskLevel ?? '')
    || (a.attentionSince ?? a.updatedAt).localeCompare(b.attentionSince ?? b.updatedAt))
  return groups
}

export function canDeleteRun(run: RunCenterState): boolean {
  return ['completed', 'cancelled', 'failed'].includes(run.status) && run.deliveryState !== 'pending'
}

function integrating(run: RunCenterState): boolean {
  return run.status === 'completed' && run.deliveryState === 'pending' && integrationBusy(run.integrationStatus)
}

/** Full snapshots and projected workbench rows share the same delivery labels. */
export function deliveryDisplayStatus(run: RunSnapshot): DisplayStatus {
  return runCenterDisplayStatus({
    status: run.status,
    deliveryState: run.deliveryState,
    integrationStatus: run.integration?.status,
    attentionKind: deliveryDecision(run).attention,
  })
}

export function runCenterDisplayStatus(run: RunCenterState): DisplayStatus {
  if (integrating(run)) return 'integrating'
  if (run.status === 'completed' && run.deliveryState === 'pending') {
    if (run.integrationStatus === 'conflict') return 'integrationConflict'
    if (run.integrationStatus === 'failed' || run.attentionKind === 'recover') return 'integrationFailed'
  }
  if (run.status === 'completed' && run.attentionKind === 'verify') return 'needsVerification'
  if (run.status === 'paused' && run.attentionKind === 'baseline') return 'needsBaseline'
  if (run.status === 'paused' && run.attentionKind === 'clarification') return 'needsClarification'
  if (run.status === 'completed' && run.deliveryState) return run.deliveryState
  return run.status === 'paused' && run.error ? 'pausedError' : run.status
}

export function nextActionFor(run: RunCenterState) {
  const status = runCenterDisplayStatus(run)
  switch (status) {
    case 'needsBaseline': return 'reviewBaseline'
    case 'needsVerification': return 'inspectChecks'
    case 'failed':
    case 'pausedError':
    case 'integrationFailed':
    case 'integrationConflict': return 'inspectBlock'
    case 'needsClarification': return 'clarify'
    case 'waiting_approval': return 'reviewApproval'
    case 'pending': return 'reviewDelivery'
    case 'paused': return 'inspectPause'
    case 'cancelled': return run.deliveryState === 'pending' ? 'reviewChanges' : undefined
    default: return undefined
  }
}

export function runCenterStateKey(run: RunCenterState): string {
  return `${run.status}:${run.deliveryState ?? ''}:${run.attentionKind ?? ''}:${run.integrationStatus ?? ''}`
}

export function shouldPollRunCenter(hidden: boolean, permission: NotificationPermission): boolean {
  return !hidden || permission === 'granted'
}

export function runCenterPollDelay(failures: number): number {
  return failures === 0 ? 5000 : Math.min(5000 * 2 ** failures, 60000)
}

export function sameRunCenterItems(left: readonly RunCenterItem[], right: readonly RunCenterItem[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  return left.every((item, index) => JSON.stringify(item) === JSON.stringify(right[index]))
}

export function conciseTaskLabel(task: string, limit = 80): string {
  const normalized = task.replace(/\s+/g, ' ').trim()
  const characters = normalized[Symbol.iterator]()
  let label = ''
  for (let count = 0; count < limit; count += 1) {
    const next = characters.next()
    if (next.done) return normalized
    label += next.value
  }
  if (characters.next().done) return normalized
  return `${label.trimEnd()}…`
}

export function shouldNotifyRunTransition(
  run: RunCenterState,
  previous: string | undefined,
  permission: NotificationPermission,
  hidden: boolean,
): boolean {
  if (!previous || !hidden || permission !== 'granted' || integrating(run)) return false
  const current = runCenterStateKey(run)
  if (previous === current) return false
  return ['waiting_approval', 'completed', 'failed'].includes(run.status)
    || (run.status === 'paused' && Boolean(run.error || run.attentionKind === 'clarification' || run.attentionKind === 'baseline'))
}
