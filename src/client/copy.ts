/** Shared label formatting so the run card and run center never diverge. */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { DeliveryMode, RunStatus } from '../domain.js'
import type { HeliosKey } from './locales/index.js'

export type HeliosTranslate = TranslateNS<'helios'>

export type DisplayStatus = RunStatus | 'pending' | 'applied' | 'discarded' | 'pausedError' | 'needsClarification' | 'needsBaseline' | 'needsVerification'
  | 'integrationConflict' | 'integrationFailed' | 'integrating'

const STATUS_KEYS: Record<DisplayStatus, HeliosKey> = {
  queued: 'status.queued',
  running: 'status.running',
  waiting_approval: 'status.waiting_approval',
  paused: 'status.paused',
  completed: 'status.completed',
  cancelled: 'status.cancelled',
  failed: 'status.failed',
  pending: 'status.pending',
  applied: 'card.status.applied',
  discarded: 'card.status.discarded',
  pausedError: 'status.pausedError',
  needsClarification: 'status.needsClarification',
  needsBaseline: 'card.baseline.title',
  needsVerification: 'status.needsVerification',
  integrationConflict: 'card.status.integrationConflict',
  integrationFailed: 'card.status.integrationFailed',
  integrating: 'card.status.integrating',
}

const STAGE_KEYS: Record<string, HeliosKey> = {
  requirements: 'stage.requirements',
  design: 'stage.design',
  development: 'stage.development',
  review: 'stage.review',
  testing: 'stage.testing',
}

const MODE_KEYS: Record<DeliveryMode, HeliosKey> = {
  fast: 'mode.fast',
  standard: 'mode.standard',
  strict: 'mode.strict',
}

const ACTION_KEYS: Record<string, HeliosKey> = {
  approve: 'action.approve',
  reviewApproval: 'action.reviewApproval',
  reviewBaseline: 'action.reviewBaseline',
  clarify: 'action.clarify',
  inspectPause: 'action.inspectPause',
  reviewChanges: 'action.reviewChanges',
  reviewDelivery: 'action.reviewDelivery',
  inspectChecks: 'card.inspectChecks',
  inspectBlock: 'card.inspectBlock',
  reject: 'action.reject',
  apply: 'action.apply',
  merge: 'action.merge',
  discard: 'action.discard',
  retry: 'action.retry',
  resume: 'action.resume',
  pause: 'action.pause',
  cancel: 'action.cancel',
  delete: 'action.delete',
  detail: 'action.detail',
  openSession: 'action.openSession',
  refresh: 'action.refresh',
}

export function statusLabel(t: HeliosTranslate, status: DisplayStatus): string {
  return t(STATUS_KEYS[status] ?? 'status.unknown')
}

/** Known built-in stages translate; custom stage ids stay verbatim. */
export function stageLabel(t: HeliosTranslate, stageId: string): string {
  const key = STAGE_KEYS[stageId]
  return key ? t(key) : stageId
}

export function modeLabel(t: HeliosTranslate, mode: DeliveryMode): string {
  return t(MODE_KEYS[mode] ?? 'mode.standard')
}

export function actionLabel(t: HeliosTranslate, action: string): string {
  const key = ACTION_KEYS[action]
  return key ? t(key) : action
}

let activeLocale = 'en'

/** Track the active DSH locale so Intl formatting follows the same preference. */
export function setActiveLocale(locale: string): void {
  activeLocale = locale
}

export function getActiveLocale(): string {
  return activeLocale
}

let formatterLocale = ''
let dateFormatter: Intl.DateTimeFormat | undefined

function currentDateFormatter(): Intl.DateTimeFormat | undefined {
  if (formatterLocale === activeLocale) return dateFormatter
  formatterLocale = activeLocale
  try {
    dateFormatter = new Intl.DateTimeFormat(activeLocale, {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
  } catch {
    dateFormatter = undefined
  }
  return dateFormatter
}

export function formatDateTime(t: HeliosTranslate, iso: string | undefined): string {
  if (!iso) return t('time.unknown')
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return t('time.unknown')
  try {
    return currentDateFormatter()?.format(date) ?? date.toISOString()
  } catch {
    return date.toISOString()
  }
}

export function formatDuration(t: HeliosTranslate, seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return t('time.unknown')
  const total = Math.floor(seconds)
  const hours = Math.floor(total / 3600)
  if (hours) return t('duration.hoursMinutes', { hours, minutes: Math.floor((total % 3600) / 60) })
  const minutes = Math.floor(total / 60)
  return minutes
    ? t('duration.minutesSeconds', { minutes, seconds: total % 60 })
    : t('duration.seconds', { seconds: total })
}
