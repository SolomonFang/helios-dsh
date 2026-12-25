import { createHash } from 'node:crypto'
import { stageExecutionSchema, type RunSnapshot, type StageExecution } from './domain.js'

/** Recompute the exact historical basis without mutating run status or history. */
export function approvalBasisFor(run: RunSnapshot, stageId: string, value: StageExecution): string {
  const execution = stageExecutionSchema.parse(value)
  const basis = {
    run: run.id,
    stage: stageId,
    risk: run.risk,
    attempt: execution.attempt,
    startedAt: execution.startedAt,
    output: execution.output,
    revision: execution.revision,
    revisions: execution.repositoryRevisions,
    repositories: execution.repositoryExecutions.map(item => [item.sourcePath, item.revision, item.output]),
    targets: run.repositoryTargets.map(item => [item.sourcePath, item.baseHead, item.deliveryHead]),
    clarifications: run.clarifications.map(item => [item.id, item.question, item.options, item.default, item.status, item.answer]),
  }
  return createHash('sha256').update(JSON.stringify(basis)).digest('hex')
}

/** An optimistic concurrency key, NOT an authorization credential. Always derive
 * it on the Host from the complete, schema-normalized execution before clipping
 * replay cards. Unrelated refreshes of the run must not invalidate the gate. */
export function approvalTokenFor(run: RunSnapshot): string | undefined {
  const stage = run.stages[run.currentStage]
  const latest = stage?.history.at(-1)
  if (run.status !== 'waiting_approval' || stage?.status !== 'waiting_approval' || !latest?.output) return undefined
  return approvalBasisFor(run, run.currentStage, latest)
}

export function assertApprovalToken(run: RunSnapshot, expected: string | undefined): void {
  if (!expected || expected !== approvalTokenFor(run)) {
    throw new Error(`STALE_APPROVAL: 审批版本缺失或已变化，请在运行中心重新核对。Review the current artifact before deciding: ${run.id} / ${run.currentStage} #${run.stages[run.currentStage]?.history.at(-1)?.attempt ?? '?'}`)
  }
}
