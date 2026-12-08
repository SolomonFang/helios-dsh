import type { RunSnapshot } from '../domain.js'
import type { DisplayStatus } from './copy.js'

export type RunCenterAttentionKind = 'approval' | 'apply' | 'retry' | 'clarification' | 'paused'

export interface RunCenterState {
  status: RunSnapshot['status']
  currentStage?: string | undefined
  deliveryState?: RunSnapshot['deliveryState']
  error?: string | undefined
  attentionKind?: RunCenterAttentionKind | undefined
}

export const runCenterColumnIds = ['analysis', 'design', 'coding', 'review', 'done', 'cancelled'] as const
export type RunCenterColumnId = typeof runCenterColumnIds[number]

export interface RunCenterMove {
  action: 'approve' | 'reject' | 'cancel'
}

export function runCenterColumn(run: RunCenterState): RunCenterColumnId {
  if (run.status === 'cancelled') return 'cancelled'
  if (run.status === 'completed') return 'done'
  const stage = run.currentStage ?? 'requirements'
  if (stage === 'design' || /design/i.test(stage)) return 'design'
  if (stage === 'development' || /develop|coding|implementation/i.test(stage)) return 'coding'
  if (stage === 'review' || stage === 'testing' || /review|test|verification/i.test(stage)) return 'review'
  return 'analysis'
}

export function runCenterMove(run: RunCenterState, target: RunCenterColumnId): RunCenterMove | undefined {
  const source = runCenterColumn(run)
  if (source === target) return undefined
  if (target === 'cancelled') {
    return ['queued', 'running', 'waiting_approval', 'paused'].includes(run.status) ? { action: 'cancel' } : undefined
  }
  if (run.status !== 'waiting_approval') return undefined
  const sourceIndex = runCenterColumnIds.indexOf(source)
  const targetIndex = runCenterColumnIds.indexOf(target)
  if (targetIndex === sourceIndex - 1) return { action: 'reject' }
  if (targetIndex === sourceIndex + 1 && (target !== 'done' || run.currentStage === 'testing')) return { action: 'approve' }
  return undefined
}

export function canDeleteRun(run: RunCenterState): boolean {
  return ['completed', 'cancelled', 'failed'].includes(run.status) && run.deliveryState !== 'pending'
}

export function quickCommandFor(run: RunCenterState): 'retry' | 'resume' | 'merge' | undefined {
  if (run.status === 'failed') return 'retry'
  if (run.status === 'paused' && run.error) return 'resume'
  if (run.status === 'completed' && run.deliveryState === 'pending') return 'merge'
  return undefined
}

export function runCenterDisplayStatus(run: RunCenterState): DisplayStatus {
  if (run.attentionKind === 'clarification') return 'needsClarification'
  if (run.deliveryState === 'pending') return 'pending'
  return run.status === 'paused' && run.error ? 'pausedError' : run.status
}

export function runCenterStateKey(run: RunCenterState): string {
  return `${run.status}:${run.deliveryState ?? ''}:${run.attentionKind ?? ''}`
}

export function shouldPollRunCenter(hidden: boolean, permission: NotificationPermission): boolean {
  return !hidden || permission === 'granted'
}

export function runCenterPollDelay(failures: number): number {
  return failures === 0 ? 5000 : Math.min(5000 * 2 ** failures, 60000)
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
  if (!previous || !hidden || permission !== 'granted') return false
  const current = runCenterStateKey(run)
  if (previous === current) return false
  return ['waiting_approval', 'completed', 'failed'].includes(run.status)
    || (run.status === 'paused' && Boolean(run.error || run.attentionKind === 'clarification'))
}
