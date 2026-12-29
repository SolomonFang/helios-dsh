import type { ChangeFile, RunSnapshot } from '../../domain.js'
import type { DeliveryDecision, IntegrationBlockReason, IntegrationNoticeKind } from '../../integration-rules.js'
import type { HeliosTranslate } from '../copy.js'
import type { CardKey } from '../locales/card.js'
import { theme } from '../theme.js'

export const reasonKeys: Record<IntegrationBlockReason, CardKey> = {
  runNotCompleted: 'card.integration.reason.runNotCompleted',
  deliveryApplied: 'card.integration.reason.deliveryApplied',
  deliveryDiscarded: 'card.integration.reason.deliveryDiscarded',
  deliveryNotPending: 'card.integration.reason.deliveryNotPending',
  noIsolation: 'card.integration.reason.noIsolation',
  operationInProgress: 'card.integration.reason.operationInProgress',
  recoveryRequired: 'card.integration.reason.recoveryRequired',
  resolveConflictFirst: 'card.integration.reason.resolveConflictFirst',
  reapprovalRequired: 'card.integration.reason.reapprovalRequired',
  verificationRequired: 'card.integration.reason.verificationRequired',
  noActiveOperation: 'card.integration.reason.noActiveOperation',
  fixLimitReached: 'card.integration.reason.fixLimitReached',
}

export const changeTypeKeys: Record<ChangeFile['changeType'], CardKey> = {
  added: 'card.changes.type.added',
  modified: 'card.changes.type.modified',
  deleted: 'card.changes.type.deleted',
  renamed: 'card.changes.type.renamed',
}

export const noticeTitleKeys: Record<Exclude<IntegrationNoticeKind, 'none' | 'inProgress'>, CardKey> = {
  queued: 'card.integration.notice.queued',
  integrated: 'card.integration.notice.integrated',
  rebaseConflict: 'card.integration.notice.rebaseConflict',
  rebaseFailed: 'card.integration.notice.rebaseFailed',
  mergeFailed: 'card.integration.notice.mergeFailed',
  fixFailed: 'card.integration.notice.fixFailed',
  succeeded: 'card.integration.notice.succeeded',
  aborted: 'card.integration.notice.aborted',
}

export function reasonText(t: HeliosTranslate, availability: { reason?: IntegrationBlockReason }): string | undefined {
  return availability.reason ? t(reasonKeys[availability.reason]) : undefined
}

export function noticeTone(kind: IntegrationNoticeKind): string {
  if (kind === 'mergeFailed' || kind === 'rebaseFailed' || kind === 'fixFailed') return theme.error
  if (kind === 'succeeded' || kind === 'integrated') return theme.success
  if (kind === 'inProgress' || kind === 'queued') return theme.business
  return theme.warning
}

export function noticeIcon(kind: IntegrationNoticeKind): 'check' | 'alert' | 'sparkles' | 'refresh' {
  if (kind === 'succeeded' || kind === 'integrated') return 'check'
  if (kind === 'inProgress') return 'sparkles'
  if (kind === 'aborted' || kind === 'queued') return 'refresh'
  return 'alert'
}

export function shortSourceBranch(ref: string | undefined): string {
  return ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref ?? ''
}

/** Limit the repair path to the actions the Host offers, in order of urgency. */
export function recoveryGuide({ notice, actions, recoveryActions }: DeliveryDecision) {
  const conflict = notice === 'rebaseConflict' || notice === 'fixFailed'
  if (!conflict && notice !== 'rebaseFailed' && notice !== 'mergeFailed') return undefined
  const required = actions.merge.reason === 'recoveryRequired' || actions.discard.reason === 'recoveryRequired'
  const next = recoveryActions.includes('revalidate') ? 'revalidate'
    : recoveryActions.find(action => action === 'fix' || action === 'merge' || action === 'rebase')
  const rebase = conflict || notice === 'rebaseFailed'
  const abort = recoveryActions.includes('abort')
    ? required ? 'card.integration.recover' : rebase ? 'card.integration.abortRebase' : 'card.integration.endAttempt'
    : undefined
  return { conflict, required, next, rebase, abort } as const
}

export function basename(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean)
  return parts.at(-1) ?? value
}

export interface ChangeStatusInfo {
  label: string
  color: string
}

/** The compact status shown in the changed-files header. */
export function changeStatus(run: RunSnapshot, { notice, attention }: DeliveryDecision, t: HeliosTranslate): ChangeStatusInfo | undefined {
  if (run.deliveryState === 'applied') return { label: t('card.status.applied'), color: theme.success }
  if (run.deliveryState === 'discarded') return { label: t('card.status.discarded'), color: theme.tertiary }
  if (notice === 'rebaseConflict' || notice === 'fixFailed') return { label: t('card.changes.status.conflict'), color: theme.error }
  if (notice === 'rebaseFailed' || notice === 'mergeFailed') {
    return {
      label: notice === 'rebaseFailed' ? t('card.changes.status.rebaseFailed') : t('card.changes.status.mergeFailed'),
      color: theme.error,
    }
  }
  if (notice === 'inProgress') {
    return { label: t('card.changes.status.inProgress'), color: theme.business }
  }
  if (run.status !== 'completed') return { label: t('card.changes.status.preview'), color: theme.secondary }
  if (attention === 'verify') return { label: t('status.needsVerification'), color: theme.warning }
  if (attention === 'recover') return { label: t('card.status.integrationFailed'), color: theme.error }
  if (notice === 'aborted') return { label: t('card.changes.status.aborted'), color: theme.warning }
  if (notice === 'succeeded' && run.deliveryState === 'pending') {
    return {
      label: run.integration?.action === 'rebase' ? t('card.changes.status.rebasedPending') : t('card.changes.status.pending'),
      color: theme.warning,
    }
  }
  if (run.deliveryState === 'pending') return { label: t('card.changes.status.pending'), color: theme.warning }
  return undefined
}
