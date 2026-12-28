import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PublishRecord, RepositoryTarget, ResolvedConfig, RunSnapshot, StageExecution, StageOutput } from './domain.js'
import { latestOutput } from './format.js'
import { assertDeliveryCheckpoint } from './isolation.js'
import { buildFreeze, hashInterfaces, publishInterfaces } from './publish.js'
import { captureRevision } from './revision.js'
import { isDesignStage, isDevelopmentStage } from './stage-kind.js'
import { isTestingStageId, verificationRoute } from './verification.js'
import { normalizeFeedback, transition } from './workflow-helpers.js'
import { rejectionTarget } from './approval-route.js'
import { openChecklistIds } from './checklist.js'
import type { HeliosLanguage } from './language.js'
import { assertApprovalToken } from './approval-token.js'
import { missingRiskChecks, requiredRiskAcknowledgements, sameRiskReasons } from './risk.js'

export interface ApprovalContext {
  agent: Agent
  run: RunSnapshot
  language: HeliosLanguage
  config: () => ResolvedConfig
  save: () => void
  drive: () => void
  applyTarget: (target: string) => void
  primaryTarget: () => RepositoryTarget
  workspace: () => string
}

async function decisionRevisions(context: ApprovalContext, execution: StageExecution) {
  const { run } = context
  const targets = run.repositoryTargets.length ? run.repositoryTargets : [context.primaryTarget()]
  const repositoryRevisions: Record<string, string> = {}
  let revision: string | undefined
  for (const [index, target] of targets.entries()) {
    const value = target.checkpointed
      ? execution.repositoryRevisions[target.sourcePath]
      : await captureRevision(target.path)
    if (value) repositoryRevisions[target.checkpointed ? target.sourcePath : target.path] = value
    if (index === 0) revision = value
  }
  return { repositoryRevisions, revision }
}

function copyScopeChanges(run: RunSnapshot): RunSnapshot['protectedChanges'] {
  if (!run.protectedChanges?.length) return undefined
  const copies: NonNullable<RunSnapshot['protectedChanges']> = []
  for (const item of run.protectedChanges) copies.push({ path: item.path, repository: item.repository })
  return copies
}

export async function rejectApproval(context: ApprovalContext, feedback: string, expectedToken: string): Promise<RunSnapshot> {
  const { run } = context
  if (run.status !== 'waiting_approval') throw new Error(`Cannot reject a ${run.status} run.`)
  assertApprovalToken(run, expectedToken)
  const definition = run.workflow.stages[run.currentStage]
  const stage = run.stages[run.currentStage]
  const execution = stage?.history.findLast(item => item.output)
  if (!definition || !stage || !execution?.output) throw new Error('Approval stage has no output.')
  const target = rejectionTarget(run, definition, execution.output.outcome)
  if (!target) throw new Error('This stage has no rejection target.')
  const decisionFeedback = normalizeFeedback(feedback) ?? run.feedback ?? 'User requested changes.'
  const { repositoryRevisions, revision } = await decisionRevisions(context, execution)
  const deferredCriteria = execution.output.acceptanceCriteria
    .filter(criterion => criterion.status === 'deferred')
    .map(criterion => criterion.id)
  const scopeChanges = copyScopeChanges(run)
  stage.status = 'completed'
  run.approvalHistory.push({
    stage: run.currentStage,
    attempt: execution.attempt,
    action: 'rejected',
    approvalBasis: expectedToken,
    outcome: execution.output.outcome,
    target,
    feedback: decisionFeedback,
    ...(revision ? { revision } : {}),
    repositoryRevisions,
    ...(deferredCriteria.length ? { deferredCriteria } : {}),
    ...(scopeChanges ? { scopeChanges } : {}),
    checklistUnchecked: [],
    decidedAt: new Date().toISOString(),
  })
  run.feedback = decisionFeedback
  context.applyTarget(target)
  context.drive()
  return run
}

/**
 * Human override: finish the run without a testing verdict.
 *
 * A testing stage that keeps failing (or whose agent crashes) sends the run
 * back to development and can spend its whole `maxVisits` budget without ever
 * producing a decision a human can act on. This records the human's decision,
 * marks the stage skipped, and follows the configured `skipTo` target. It never
 * grants final acceptance: the run shows a missing testing verdict and missing
 * final approval in its acceptance gaps.
 */
export async function skipTesting(context: ApprovalContext, reason?: string): Promise<RunSnapshot> {
  const { run } = context
  const stageId = run.currentStage
  const definition = run.workflow.stages[stageId]
  const stage = run.stages[stageId]
  if (!definition || !stage) throw new Error(`Unknown workflow stage: ${stageId}`)
  if (!isTestingStageId(run, stageId)) throw new Error('Only the testing stage can be skipped. Use approve, reject or cancel for other stages.')
  if (run.risk?.level === 'L4') throw new Error('L4 专项测试不能跳过。L4 verification cannot be skipped; resume or retry testing.')
  if (run.deliveryState === 'discarded') throw new Error('The isolated delivery was discarded; start a new run instead of skipping its testing stage.')
  if (run.status === 'running' || run.status === 'queued') {
    throw new Error('The testing stage is still running. Run /helios pause first, then /helios skip.')
  }
  if (run.status === 'waiting_approval' || stage.status === 'waiting_approval') {
    throw new Error('Testing is waiting for a human decision. Approve it to finish, or reject it to rework; skip is only available for a paused or failed run.')
  }
  if (run.status !== 'paused' && run.status !== 'failed') throw new Error(`Cannot skip the testing stage of a ${run.status} run.`)
  const decisionFeedback = normalizeFeedback(reason) ?? 'The human skipped the testing stage.'
  if (decisionFeedback.length > 4000) throw new Error('The skip reason exceeds 4,000 characters.')
  const target = definition.skipTo ?? '@complete'
  if (target === stageId) throw new Error(`Stage ${stageId} points skipTo at itself; configure a different skipTo before skipping it.`)
  const execution = stage.history.findLast(item => item.output)
  const { repositoryRevisions, revision } = execution
    ? await decisionRevisions(context, execution)
    : { repositoryRevisions: {}, revision: undefined }
  const decidedAt = new Date().toISOString()
  stage.status = 'completed'
  stage.skip = { target, reason: decisionFeedback, at: decidedAt }
  run.approvalHistory.push({
    stage: stageId,
    attempt: Math.max(1, stage.visits),
    action: 'skipped',
    outcome: execution?.output?.outcome ?? (stage.history.at(-1)?.status === 'failed' ? 'failed' : 'skipped'),
    target,
    feedback: decisionFeedback,
    ...(revision ? { revision } : {}),
    repositoryRevisions,
    decidedAt,
  })
  delete run.error
  // The reason lives in the decision record; a custom `skipTo` stage receives
  // it as explicit handoff feedback instead of inheriting a stale pause text.
  if (target.startsWith('@')) delete run.feedback
  else run.feedback = decisionFeedback
  context.applyTarget(target)
  context.drive()
  return run
}

async function publishForApproval(context: ApprovalContext, output: StageOutput): Promise<void> {
  const { run } = context
  const interfaceSource = run.spec?.sources.find(source => source.kind === 'interface-doc')
  if (!interfaceSource || !output.interfaces?.length) return
  const previous = run.publish
  run.publish = {
    status: 'publishing',
    operationId: randomUUID(),
    target: interfaceSource.ref,
    beforeContentHash: '',
    revisionBefore: previous?.revisionBefore ?? '',
    revisionAfter: '',
    hash: hashInterfaces(output.interfaces),
    endpoints: output.interfaces.length,
    markdown: previous?.markdown ?? '',
    previous: previous?.previous ?? '',
    replaced: false,
    reason: '',
    checkedAt: new Date().toISOString(),
  }
  context.save()
  let published: PublishRecord
  try {
    published = await publishInterfaces({
      endpoints: output.interfaces,
      target: interfaceSource.ref,
      ...(run.identity ? { identity: run.identity } : {}),
      settings: context.config().publish,
      language: context.language,
      operationId: run.publish.operationId!,
      onIntent: intent => {
        run.publish = { ...run.publish!, ...intent, checkedAt: new Date().toISOString() }
        context.save()
      },
    })
  } catch (error) {
    run.publish = {
      ...run.publish,
      status: 'failed',
      reason: error instanceof Error ? error.message : String(error),
      checkedAt: new Date().toISOString(),
    }
    context.save()
    throw error
  }
  run.publish = published
  if (published.status === 'failed') {
    context.save()
    throw new Error('接口文档回写失败：' + published.reason)
  }
}

export interface CheckpointChange {
  target: string
  reason: string
}

/** Describe delivery drift without losing the cleanup hint needed by the next stage. */
export async function checkpointChange(context: ApprovalContext, execution: StageExecution): Promise<CheckpointChange | undefined> {
  const { run } = context
  for (const target of run.repositoryTargets.filter(item => item.checkpointed)) {
    try {
      await assertDeliveryCheckpoint(target)
      const checked = execution.repositoryRevisions[target.sourcePath]
      if (!checked || checked === (target.deliveryHead ?? target.baseHead)) continue
      throw new Error(`The checkpoint for ${target.sourcePath} differs from the stage result.`)
    } catch (error) {
      const development = Object.entries(run.workflow.stages).find(([id, stage]) =>
        isDevelopmentStage(id, run.agents[stage.agent]?.preset, stage.kind) && run.stages[id]?.history.some(item => item.status === 'completed'),
      )
      // Never skip a design approval to repair a checkout before development.
      if (!development) throw error
      const reason = error instanceof Error ? error.message : String(error)
      return { target: development[0], reason }
    }
  }
  return undefined
}

export async function changedCheckpoint(context: ApprovalContext, execution: StageExecution): Promise<string | undefined> {
  return (await checkpointChange(context, execution))?.target
}

async function staleStage(context: ApprovalContext): Promise<string | undefined> {
  const { run } = context
  const definition = run.workflow.stages[run.currentStage]
  if (!definition) return undefined
  for (const stageId of [...definition.freshStages, run.currentStage]) {
    const outputExecution = run.stages[stageId]?.history.findLast(execution => execution.output)
    if (!outputExecution || !latestOutput(run, stageId)) continue
    if (outputExecution.repositoryExecutions.length) {
      for (const repository of outputExecution.repositoryExecutions) {
        if (!repository.output || !repository.revision) continue
        const target = run.repositoryTargets.find(item => item.path === repository.path)
        const current = target?.checkpointed ? target.deliveryHead ?? target.baseHead : await captureRevision(repository.path)
        if (!current || current !== repository.revision) return stageId
      }
    } else if (outputExecution.revision) {
      const current = await captureRevision(run.repositoryTargets[0]?.path ?? context.workspace())
      if (!current || outputExecution.revision !== current) return stageId
    }
  }
  return undefined
}

export async function approveApproval(context: ApprovalContext, feedback: string | undefined, expectedToken: string, acknowledged?: string[]): Promise<RunSnapshot> {
  const { run } = context
  if (run.status !== 'waiting_approval') throw new Error(`Cannot approve a ${run.status} run.`)
  assertApprovalToken(run, expectedToken)
  const required = requiredRiskAcknowledgements(run)
  if (!sameRiskReasons(required, acknowledged)) {
    throw new Error('RISK_CONFIRMATION: 请逐项核对当前风险后确认。Review each current risk before approving. /helios approve')
  }
  const stageId = run.currentStage
  const definition = run.workflow.stages[stageId]
  const stage = run.stages[stageId]
  const execution = stage?.history.findLast(item => item.output)
  const output = execution?.output
  if (!definition || !stage || !execution || !output) throw new Error('Approval stage has no output.')
  if (run.clarifications.some(item => item.status === 'answered' && item.answer !== item.default)) {
    throw new Error('Changed clarification choices require rework. Reject this gate so the workflow can incorporate them.')
  }
  // A later stage or a refreshed diff can add risks after testing passed.
  const missingEvidence = required.length ? verificationRoute(run).find(({ stage, kind }) => {
    if (kind !== 'testing') return false
    const latest = stage.history.at(-1)
    return stage.skip || latest?.status !== 'completed' || latest.output?.outcome !== 'passed'
      || missingRiskChecks(run.risk, latest.output.checks).length > 0
  }) : undefined
  const recheck = await changedCheckpoint(context, execution)
    ?? missingEvidence?.id
    ?? (definition.finalCheck || required.length ? await staleStage(context) : undefined)
  if (recheck) {
    run.feedback = missingEvidence?.id === recheck
      ? 'Revalidate all current L4 risks. The earlier test result does not cover them.'
      : 'The working tree changed after a previous check; revalidate the current revision.'
    run.currentStage = recheck
    run.status = 'running'
    const recheckStage = run.stages[recheck]
    if (recheckStage) {
      if (missingEvidence?.id === recheck) delete recheckStage.skip
      recheckStage.status = 'pending'
    }
    if (recheck !== stageId) {
      const approvalStage = run.stages[stageId]
      if (approvalStage) approvalStage.status = 'pending'
    }
    context.save()
    context.drive()
    return run
  }
  const decisionFeedback = normalizeFeedback(feedback) ?? run.feedback
  const preset = run.agents[definition.agent]?.preset
  const designApproval = isDesignStage(stageId, preset, run.workflow.stages[stageId]?.kind)
  if (designApproval && output.interfaces?.length) {
    await publishForApproval(context, output)
    const hash = hashInterfaces(output.interfaces)
    if (run.publish && run.publish.status !== 'skipped' && run.publish.hash && run.publish.hash !== hash) {
      throw new Error('The interface contract changed after it was published; rerun design and republish before approval.')
    }
    run.contractFreeze = buildFreeze(output.interfaces, run.publish?.revisionAfter ?? '')
  }
  const { repositoryRevisions, revision } = await decisionRevisions(context, execution)
  const deferredCriteria = output.acceptanceCriteria
    .filter(criterion => criterion.status === 'deferred')
    .map(criterion => criterion.id)
  const scopeChanges = copyScopeChanges(run)
  stage.status = 'completed'
  const target = transition(run, output.outcome)
  run.approvalHistory.push({
    stage: stageId,
    attempt: execution.attempt,
    action: 'approved',
    approvalBasis: expectedToken,
    ...(required.length ? { riskAcknowledgements: required } : {}),
    outcome: output.outcome,
    target,
    ...(decisionFeedback ? { feedback: decisionFeedback } : {}),
    ...(revision ? { revision } : {}),
    repositoryRevisions,
    ...(deferredCriteria.length ? { deferredCriteria } : {}),
    ...(scopeChanges ? { scopeChanges } : {}),
    // Recorded, not enforced: the human is allowed to approve with open items,
    // but the audit trail then shows exactly which ones were still open.
    checklistUnchecked: openChecklistIds(run.qualityChecklist),
    decidedAt: new Date().toISOString(),
  })
  if (decisionFeedback && !target.startsWith('@')) {
    run.feedback = decisionFeedback
  } else {
    delete run.feedback
  }
  context.applyTarget(target)
  context.drive()
  return run
}
