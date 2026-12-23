import type { RunSnapshot } from './domain.js'
import { deliveryDecision } from './integration-rules.js'

/** Pure, bounded confirmation input shared by the Host token and the client.
 * This is an optimistic-concurrency key, not an authorization credential. */
export function deliveryBasisSnapshot(run: RunSnapshot, approvalToken = run.approvalToken): string {
  const approval = run.approvalHistory.at(-1)
  return JSON.stringify([
    run.sessionId, run.id, run.updatedAt, run.status, run.deliveryState, approvalToken,
    run.integration?.status, run.integration?.attempt, run.integration?.action, deliveryDecision(run),
    run.integration?.stage, run.integration?.resumePoints, run.integration?.rollback,
    run.integration?.conflicts, run.integration?.fixAttempts,
    approval?.approvalBasis, approval?.decidedAt, approval?.action, approval?.repositoryRevisions,
    run.changes?.capturedAt, run.changes?.sets.map(set => [set.sourcePath, set.base, set.head]),
    run.repositoryTargets.map(target => [
      target.sourcePath, target.path, target.isolated, target.checkpointed,
      target.sourceBranch, target.checkedOutBranch, target.baseBranch, target.baseRevision, target.baseHead,
      target.deliveryBranch, target.deliveryBaseRevision, target.deliveryBase, target.deliveryHead,
      target.pendingDeliveryHead, target.deliveryRebase,
    ]),
  ])
}
