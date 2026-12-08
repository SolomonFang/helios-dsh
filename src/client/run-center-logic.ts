import type { RunSnapshot } from '../domain.js'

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
  run: { status: RunSnapshot['status']; deliveryState?: RunSnapshot['deliveryState']; error?: string | undefined },
  previous: string | undefined,
  permission: NotificationPermission,
  hidden: boolean,
): boolean {
  if (!previous || !hidden || permission !== 'granted') return false
  const current = `${run.status}:${run.deliveryState ?? ''}`
  if (previous === current) return false
  return ['waiting_approval', 'completed', 'failed'].includes(run.status) || (run.status === 'paused' && Boolean(run.error))
}
