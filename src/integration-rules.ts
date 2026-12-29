import type { IntegrationStatus, RepositoryTarget, RunSnapshot } from './domain.js'
import { verificationBlock } from './verification.js'
import { runStageKind } from './stage-kind.js'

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
  | 'verificationRequired'
  | 'noActiveOperation'
  | 'fixLimitReached'

export type Availability = { enabled: true; reason?: never } | { enabled: false; reason: IntegrationBlockReason }
export type DeliveryAction = 'rebase' | 'merge' | 'discard' | 'revalidate' | 'fix' | 'abort'
export type IntegrationNoticeKind = 'none' | 'inProgress' | 'queued' | 'integrated' | 'rebaseConflict' | 'rebaseFailed' | 'mergeFailed' | 'fixFailed' | 'succeeded' | 'aborted'

export interface DeliveryDecision {
  /** Both apply and merge execute the same journalled operation. */
  actions: Record<DeliveryAction, Availability>
  recoveryActions: DeliveryAction[]
  notice: IntegrationNoticeKind
  attention: 'verify' | 'apply' | 'recover' | undefined
  risk: RunSnapshot['risk']
}

const MAX_FIX_ATTEMPTS = 3

export function isolatedTargets(run: RunSnapshot) {
  return (run.repositoryTargets ?? []).filter(target => target.isolated)
}

export function integrationBusy(status: IntegrationStatus | undefined): boolean {
  return status === 'rebasing' || status === 'merging' || status === 'fixing'
}

/**
 * A queued-protocol run can target a moving branch only when every change is
 * represented by an isolated checkpoint commit with a known target branch.
 * Non-isolated and older targets keep the legacy in-place behaviour.
 */
export function usesQueuedDelivery(run: RunSnapshot): boolean {
  return run.deliveryProtocol === 'queue-v1'
    && run.repositoryTargets.length > 0
    && run.repositoryTargets.every(target =>
      target.isolated
      && target.checkpointed === true
      && Boolean(target.sourceBranch?.startsWith('refs/heads/')))
}

export function deliveryRevalidationRequired(target: RepositoryTarget): boolean {
  const rebase = target.deliveryRebase
  return !!rebase && (rebase.contentChanged || rebase.requiresChecks) && !rebase.revalidatedAt
}

function availability(reason?: IntegrationBlockReason): Availability {
  return reason ? { enabled: false, reason } : { enabled: true }
}

function integrationNotice(run: RunSnapshot, recoveryRequired: boolean): IntegrationNoticeKind {
  const integration = run.integration
  if (!integration || run.deliveryState === 'applied' || run.deliveryState === 'discarded') return 'none'
  if (integrationBusy(integration.status)) return 'inProgress'
  if (integration.status === 'idle' && integration.stage === 'queued') return 'queued'
  if (integration.status === 'succeeded' && integration.stage === 'integrated') return 'integrated'
  if (recoveryRequired || integration.status === 'failed') return integration.action === 'rebase' ? 'rebaseFailed' : 'mergeFailed'
  if (integration.status === 'conflict') return integration.fixAttempts.at(-1)?.status === 'failed' ? 'fixFailed' : 'rebaseConflict'
  if (integration.status === 'succeeded' || integration.status === 'aborted') return integration.status
  return 'none'
}

/** Snapshot policy only. The host must still verify Git state and provenance at write time. */
export function deliveryDecision(run: RunSnapshot): DeliveryDecision {
  const integration = run.integration
  const targets = isolatedTargets(run)
  // Never overwrite an outstanding source-write journal, even if an abort was interrupted.
  const recoveryRequired = !!(integration?.resumePoints?.some(point => point.action === 'merge')
    || integration?.rollback?.complete === false || integration?.rollback?.errors.length)
  const notice = integrationNotice(run, recoveryRequired)
  const busy = notice === 'inProgress'
  const conflict = notice === 'rebaseConflict' || notice === 'fixFailed'
  const failed = notice === 'mergeFailed' || notice === 'rebaseFailed'
  const pending = run.deliveryState === 'pending'
  const common = run.deliveryState === 'applied' ? 'deliveryApplied'
    : run.deliveryState === 'discarded' ? 'deliveryDiscarded'
      : busy ? 'operationInProgress'
        : !targets.length ? 'noIsolation' : !pending ? 'deliveryNotPending' : undefined
  const runBlock = run.status === 'completed' ? undefined : 'runNotCompleted'
  const discardRunBlock = run.status === 'cancelled' || run.status === 'failed' ? undefined : runBlock
  const recovery = recoveryRequired ? 'recoveryRequired' : undefined
  const blocked = runBlock ?? common ?? recovery ?? (conflict ? 'resolveConflictFirst' : undefined)
  const replay = targets.some(deliveryRevalidationRequired) ? 'reapprovalRequired' : undefined
  const mergeBlock = blocked ?? replay ?? verificationBlock(run)
  const fixBlock = !conflict || integration?.action !== 'rebase' ? 'noActiveOperation'
    : integration.fixAttempts.length >= MAX_FIX_ATTEMPTS ? 'fixLimitReached' : undefined
  const actions = {
    merge: availability(mergeBlock),
    rebase: availability(blocked ?? replay),
    revalidate: availability(blocked ?? (mergeBlock ? undefined : 'noActiveOperation')),
    discard: availability(discardRunBlock ?? common ?? recovery),
    abort: availability(common ?? (failed || conflict || integration?.resumePoints?.length ? undefined : 'noActiveOperation')),
    fix: availability(runBlock ?? common ?? recovery ?? fixBlock),
  }
  // A failed precheck or clean rollback permits retry, but is not a fresh offer to apply.
  const candidates: DeliveryAction[] = conflict ? ['fix', 'abort']
    : failed ? [notice === 'mergeFailed' ? 'merge' : 'rebase', 'revalidate', 'abort']
      : ['revalidate']
  return {
    actions,
    recoveryActions: candidates.filter(action => actions[action].enabled),
    notice,
    attention: runBlock || !pending || busy || notice === 'queued' || notice === 'integrated' ? undefined
      : failed || conflict ? 'recover' : actions.revalidate.enabled ? 'verify' : actions.merge.enabled ? 'apply' : 'recover',
    // Card projections may omit evidence. Preserve the host assessment, never downgrade it.
    risk: run.risk,
  }
}

export type ChangesMode = 'full' | 'preview' | 'empty' | 'discarded' | 'unavailable'

export interface ChangesVisibility {
  visible: boolean
  mode: ChangesMode
}

/** Decide whether the card should render the changed-file section at all. */
export function changesVisibility(run: RunSnapshot): ChangesVisibility {
  if (run.deliveryState === 'discarded' && run.status === 'completed') return { visible: true, mode: 'discarded' }
  if (!(run.repositoryTargets ?? []).length) return { visible: false, mode: 'unavailable' }
  if (run.status === 'completed') return { visible: true, mode: run.changes ? 'full' : 'empty' }
  if ((run.status === 'cancelled' || run.status === 'failed') && run.deliveryState === 'pending') {
    return { visible: true, mode: run.changes ? 'preview' : 'empty' }
  }
  const preview = Object.entries(run.stages).some(([id, stage]) => {
    const kind = runStageKind(run, id)
    return (kind === 'development' || kind === 'review' || kind === 'testing') && stage.history.some(execution => execution.output)
  })
  if (!preview) return { visible: false, mode: 'empty' }
  return { visible: true, mode: run.changes ? 'preview' : 'empty' }
}

/** Human-readable host error for a rejected integration action. */
export function integrationBlockMessage(reason: IntegrationBlockReason, action: DeliveryAction): string {
  switch (reason) {
    case 'runNotCompleted': return action === 'discard' ? 'Cancel the active run before discarding its isolated changes.' : `Cannot ${action} a run that is not completed.`
    case 'deliveryApplied': return `Cannot ${action}: the delivery was already merged into the source repositories.`
    case 'deliveryDiscarded': return `Cannot ${action}: the isolated changes were discarded.`
    case 'deliveryNotPending': return `Cannot ${action}: this run has no isolated changes waiting for integration.`
    case 'noIsolation': return `Cannot ${action}: this run has no isolated worktree.`
    case 'operationInProgress': return `Cannot ${action}: another integration operation is still running. Wait for it to finish.`
    case 'recoveryRequired': return `Complete recovery with /helios abort after an interrupted merge or incomplete rollback before starting another ${action}.`
    case 'reapprovalRequired': return 'Cannot continue: the rebased delivery must be confirmed first; use /helios revalidate before applying or rebasing again.'
    case 'verificationRequired': return 'Current review, testing or approval evidence is missing. Run /helios revalidate before applying.'
    case 'resolveConflictFirst': return `Cannot ${action}: resolve the rebase conflict or cancel the edit first.`
    case 'noActiveOperation': return `Cannot ${action}: there is no conflicted or failed rebase/merge to recover and no rebase result waiting for confirmation.`
    case 'fixLimitReached': return `Cannot ${action}: the conflict fix reached its ${MAX_FIX_ATTEMPTS}-attempt limit. Cancel the edit and retry.`
  }
}

export function requireDeliveryAction(run: RunSnapshot, action: DeliveryAction): void {
  const result = deliveryDecision(run).actions[action]
  if (!result.enabled) throw new Error(integrationBlockMessage(result.reason, action))
}
