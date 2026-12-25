import type { IntegrationStatus, RunSnapshot } from '../domain.js'
import { attentionKindOf, type RunCenterItem } from '../format.js'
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
  integration?: RunSnapshot['integration'] | undefined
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
  const fullRun = 'stages' in run ? run as RunSnapshot : undefined
  const attentionKind = run.attentionKind ?? (fullRun ? attentionKindOf(fullRun) : undefined)
  const integrationStatus = run.integrationStatus ?? fullRun?.integration?.status
  return `${run.status}:${run.deliveryState ?? ''}:${attentionKind ?? ''}:${integrationStatus ?? ''}`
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

export function runCenterTitle(run: Pick<RunCenterItem, 'task' | 'title'>, limit?: number): string {
  return conciseTaskLabel(run.title?.trim() || run.task, limit)
}

export function workspaceDisplayLabels(workspaces: readonly string[]): ReadonlyMap<string, string> {
  const items = [...new Set(workspaces.filter(Boolean))].map(value => {
    const parts = value.split(/[\\/]+/).filter(Boolean)
    return { value, parts: parts.length ? parts : [value] }
  })
  const labels = new Map<string, string>()
  for (const item of items) {
    const siblings = items.filter(other => other !== item && other.parts.at(-1)!.toLowerCase() === item.parts.at(-1)!.toLowerCase())
    for (let length = 1; length <= item.parts.length; length += 1) {
      const candidate = item.parts.slice(-length).join('/')
      if (siblings.some(other => other.parts.slice(-length).join('/').toLowerCase() === candidate.toLowerCase())) continue
      labels.set(item.value, candidate)
      break
    }
  }
  return labels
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

const notificationLedger = new Map<string, string>()

/** Coordinate every mounted surface that can notify for the same run. */
export function claimRunNotification(
  run: RunCenterState & { id: string },
  previous: string | undefined,
  permission: NotificationPermission,
  hidden: boolean,
  clarificationPending = false,
): boolean {
  const current = runCenterStateKey(run)
  const eligible = shouldNotifyRunTransition(run, previous, permission, hidden)
    || (clarificationPending && previous !== current && permission === 'granted' && hidden)
  if (!eligible || notificationLedger.get(run.id) === current) return false
  notificationLedger.delete(run.id)
  notificationLedger.set(run.id, current)
  while (notificationLedger.size > 500) {
    const oldest = notificationLedger.keys().next().value
    if (oldest === undefined) break
    notificationLedger.delete(oldest)
  }
  return true
}

/** Test-only reset for the shared browser-session notification ledger. */
export function clearRunNotificationLedger(): void {
  notificationLedger.clear()
}
