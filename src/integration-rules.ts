import type { RepositoryTarget, RunSnapshot } from './domain.js'

/**
 * Pure availability rules shared by the host (it must reject the same actions)
 * and the client (it must disable them with the same reason). Keeping them in a
 * module without Node built-ins lets the browser bundle import it directly.
 */

export type IntegrationBlockReason =
  | 'runNotCompleted'
  | 'deliveryApplied'
  | 'deliveryDiscarded'
  | 'deliveryNotPending'
  | 'noIsolation'
  | 'operationInProgress'
  | 'resolveConflictFirst'
  | 'recoveryRequired'
  | 'reapprovalRequired'
  | 'noActiveOperation'
  | 'fixLimitReached'

export interface Availability {
  enabled: boolean
  reason?: IntegrationBlockReason
}

export type ChangesMode = 'full' | 'preview' | 'empty' | 'discarded' | 'unavailable'

export interface ChangesVisibility {
  visible: boolean
  mode: ChangesMode
}

export type IntegrationNoticeKind = 'none' | 'inProgress' | 'rebaseConflict' | 'rebaseFailed' | 'mergeFailed' | 'fixFailed' | 'succeeded' | 'aborted'

export const MAX_FIX_ATTEMPTS = 3

export function isolatedTargets(run: RunSnapshot) {
  return (run.repositoryTargets ?? []).filter(target => target.isolated)
}

export function hasIsolatedTargets(run: RunSnapshot): boolean {
  return isolatedTargets(run).length > 0
}

/** True while the host is executing a rebase, merge, or conflict fix. */
export function integrationBusy(run: RunSnapshot): boolean {
  const status = run.integration?.status
  return status === 'rebasing' || status === 'merging' || status === 'fixing'
}

function deliveryBlock(run: RunSnapshot): IntegrationBlockReason | undefined {
  if (run.deliveryState === 'applied') return 'deliveryApplied'
  if (run.deliveryState === 'discarded') return 'deliveryDiscarded'
  return undefined
}

function pendingBlock(run: RunSnapshot): IntegrationBlockReason | undefined {
  return run.deliveryState !== 'pending' ? 'deliveryNotPending' : undefined
}

function operationBlock(run: RunSnapshot): IntegrationBlockReason | undefined {
  if (integrationBusy(run)) return 'operationInProgress'
  return undefined
}

/** True while a rebase changed the approved content and awaits confirmation. */
export function deliveryRevalidationRequired(target: RepositoryTarget): boolean {
  return target.deliveryRebase?.contentChanged === true && !target.deliveryRebase.revalidatedAt
}

export function hasPendingRevalidation(run: RunSnapshot): boolean {
  return isolatedTargets(run).some(deliveryRevalidationRequired)
}

export function rebaseAvailability(run: RunSnapshot): Availability {
  if (run.status !== 'completed') return { enabled: false, reason: 'runNotCompleted' }
  const delivery = deliveryBlock(run)
  if (delivery) return { enabled: false, reason: delivery }
  const operation = operationBlock(run)
  if (operation) return { enabled: false, reason: operation }
  if (run.integration?.resumePoints?.some(point => point.action === 'merge')) return { enabled: false, reason: 'recoveryRequired' }
  if (run.integration?.status === 'conflict') return { enabled: false, reason: 'resolveConflictFirst' }
  if (!hasIsolatedTargets(run)) return { enabled: false, reason: 'noIsolation' }
  if (hasPendingRevalidation(run)) return { enabled: false, reason: 'reapprovalRequired' }
  const pending = pendingBlock(run)
  if (pending) return { enabled: false, reason: pending }
  return { enabled: true }
}

export function mergeAvailability(run: RunSnapshot): Availability {
  if (run.status !== 'completed') return { enabled: false, reason: 'runNotCompleted' }
  const delivery = deliveryBlock(run)
  if (delivery) return { enabled: false, reason: delivery }
  const operation = operationBlock(run)
  if (operation) return { enabled: false, reason: operation }
  if (run.integration?.resumePoints?.some(point => point.action === 'merge')) return { enabled: false, reason: 'recoveryRequired' }
  if (run.integration?.status === 'conflict') return { enabled: false, reason: 'resolveConflictFirst' }
  if (!hasIsolatedTargets(run)) return { enabled: false, reason: 'noIsolation' }
  if (hasPendingRevalidation(run)) return { enabled: false, reason: 'reapprovalRequired' }
  const pending = pendingBlock(run)
  if (pending) return { enabled: false, reason: pending }
  return { enabled: true }
}

export function revalidateAvailability(run: RunSnapshot): Availability {
  if (run.status !== 'completed') return { enabled: false, reason: 'runNotCompleted' }
  const delivery = deliveryBlock(run)
  if (delivery) return { enabled: false, reason: delivery }
  const operation = operationBlock(run)
  if (operation) return { enabled: false, reason: operation }
  if (run.integration?.resumePoints?.some(point => point.action === 'merge')) return { enabled: false, reason: 'recoveryRequired' }
  if (run.integration?.status === 'conflict') return { enabled: false, reason: 'resolveConflictFirst' }
  if (!hasIsolatedTargets(run)) return { enabled: false, reason: 'noIsolation' }
  const pending = pendingBlock(run)
  if (pending) return { enabled: false, reason: pending }
  if (!hasPendingRevalidation(run)) return { enabled: false, reason: 'noActiveOperation' }
  return { enabled: true }
}

export function discardAvailability(run: RunSnapshot): Availability {
  if (!['completed', 'cancelled', 'failed'].includes(run.status)) return { enabled: false, reason: 'runNotCompleted' }
  const delivery = deliveryBlock(run)
  if (delivery) return { enabled: false, reason: delivery }
  const operation = operationBlock(run)
  if (operation) return { enabled: false, reason: operation }
  if (!hasIsolatedTargets(run)) return { enabled: false, reason: 'noIsolation' }
  const pending = pendingBlock(run)
  if (pending) return { enabled: false, reason: pending }
  return { enabled: true }
}

export function fixAvailability(run: RunSnapshot): Availability {
  const operation = operationBlock(run)
  if (operation) return { enabled: false, reason: operation }
  if (run.integration?.status !== 'conflict' || run.integration.action !== 'rebase') {
    return { enabled: false, reason: 'noActiveOperation' }
  }
  if (!hasIsolatedTargets(run)) return { enabled: false, reason: 'noIsolation' }
  if ((run.integration.fixAttempts ?? []).length >= MAX_FIX_ATTEMPTS) return { enabled: false, reason: 'fixLimitReached' }
  return { enabled: true }
}

export function abortAvailability(run: RunSnapshot): Availability {
  const delivery = deliveryBlock(run)
  if (delivery === 'deliveryApplied' || delivery === 'deliveryDiscarded') return { enabled: false, reason: delivery }
  const operation = operationBlock(run)
  if (operation) return { enabled: false, reason: operation }
  if (!hasIsolatedTargets(run)) return { enabled: false, reason: 'noIsolation' }
  const pending = pendingBlock(run)
  if (pending) return { enabled: false, reason: pending }
  const status = run.integration?.status
  if (run.integration?.resumePoints?.length || status === 'conflict' || status === 'failed') return { enabled: true }
  return { enabled: false, reason: 'noActiveOperation' }
}

/** Decide whether the card should render the changed-file section at all. */
export function changesVisibility(run: RunSnapshot): ChangesVisibility {
  if (run.deliveryState === 'discarded' && run.status === 'completed') return { visible: true, mode: 'discarded' }
  if (!(run.repositoryTargets ?? []).length) return { visible: false, mode: 'unavailable' }
  if (run.status === 'completed') return { visible: true, mode: run.changes ? 'full' : 'empty' }
  const developmentDone = (run.stages.development?.history ?? []).some(execution => execution.output)
  const laterStageRan = ['review', 'testing'].some(stageId => (run.stages[stageId]?.history ?? []).some(execution => execution.output))
  if (!developmentDone && !laterStageRan) return { visible: false, mode: 'empty' }
  return { visible: true, mode: run.changes ? 'preview' : 'empty' }
}

export function integrationNoticeKind(run: RunSnapshot): IntegrationNoticeKind {
  const integration = run.integration
  if (!integration) return 'none'
  if (integration.status === 'rebasing' || integration.status === 'merging' || integration.status === 'fixing') return 'inProgress'
  if (integration.status === 'conflict') {
    const lastFix = (integration.fixAttempts ?? []).at(-1)
    return lastFix?.status === 'failed' ? 'fixFailed' : 'rebaseConflict'
  }
  if (integration.status === 'failed') return integration.action === 'rebase' ? 'rebaseFailed' : 'mergeFailed'
  if (integration.status === 'succeeded') return 'succeeded'
  if (integration.status === 'aborted') return 'aborted'
  return 'none'
}

/** Human-readable host error for a rejected integration action. */
export function integrationBlockMessage(reason: IntegrationBlockReason | undefined, action: 'rebase' | 'merge' | 'fix' | 'abort' | 'revalidate'): string {
  switch (reason) {
    case 'runNotCompleted': return `Cannot ${action} a run that is not completed.`
    case 'deliveryApplied': return `Cannot ${action}: the delivery was already merged into the source repositories.`
    case 'deliveryDiscarded': return `Cannot ${action}: the isolated changes were discarded.`
    case 'deliveryNotPending': return `Cannot ${action}: this run has no isolated changes waiting for integration.`
    case 'noIsolation': return `Cannot ${action}: this run has no isolated worktree, so there is nothing safe to rebase or merge.`
    case 'operationInProgress': return `Cannot ${action}: another integration operation is still running. Wait for it to finish.`
    case 'recoveryRequired': return `Cancel the interrupted merge before starting another ${action}.`
    case 'reapprovalRequired': return 'Cannot continue: the rebased delivery changed content and must be confirmed first; confirm the rebase result before applying or rebasing again.'
    case 'resolveConflictFirst': return `Cannot ${action}: the rebase is still conflicted. Resolve it with AI fix or cancel the edit first.`
    case 'noActiveOperation': return `Cannot ${action}: there is no conflicted or failed rebase/merge to recover and no rebase result waiting for confirmation.`
    case 'fixLimitReached': return `Cannot ${action}: the conflict fix reached its ${MAX_FIX_ATTEMPTS}-attempt limit. Cancel the edit and retry.`
    default: return `Cannot ${action} this run.`
  }
}
