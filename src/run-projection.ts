import { isDeepStrictEqual } from 'node:util'
import { runSnapshotSchema, type RunSnapshot, type StageOutput } from './domain.js'
import { approvalTokenFor } from './approval-token.js'
import { deliveryTokenFor } from './delivery-confirmation.js'

// Card replay is a derived view: keep it small enough that a long run cannot
// append megabytes per save. The full snapshot still lives in SQLite.
const cardTaskLimit = 20_000
const cardSummaryLimit = 4_000
const cardArtifactLimit = 8_000
const cardCheckOutputLimit = 2_000
const cardFeedbackLimit = 2_000
const cardHistoryPerStage = 3

function clipCardText(value: string, limit: number): string {
  if (value.length <= limit) return value
  return `${value.slice(0, Math.max(0, limit - 20))}…[truncated]`
}

function cardOutput(output: StageOutput): StageOutput {
  return {
    ...output,
    summary: clipCardText(output.summary, cardSummaryLimit),
    artifact: clipCardText(output.artifact, cardArtifactLimit),
    findings: output.findings.slice(0, 50),
    checks: output.checks.map(check => ({
      ...check,
      ...(check.output ? { output: clipCardText(check.output, cardCheckOutputLimit) } : {}),
    })),
  }
}

const tombstoneOptionalFields = [
  'role', 'baseBranch', 'approvalToken', 'deliveryToken', 'writeVersion', 'risk', 'workflowCompletedAt',
  'identity', 'spec', 'externalContext', 'publish', 'contractFreeze', 'coverage', 'specDrift', 'lanes',
  'feedback', 'error', 'baseRevision', 'initiallyDirty', 'repositoryDiscovery', 'isolationEnabled',
  'isolationRequired', 'isolationBlockId', 'isolationBlockedPaths', 'originalWorkspaceConsent',
  'baselineBlock', 'baselineDecisions',
  'changes', 'protectedChanges', 'integration', 'preflight',
] as const

/** Preserve identity for stale-writer rejection, not the run's evidence. */
export function tombstoneOf(run: RunSnapshot): RunSnapshot {
  const tombstone: RunSnapshot = {
    ...run,
    task: '[deleted]',
    repositoryTargets: [],
    approvalHistory: [],
    clarifications: [],
    qualityChecklist: [], tasks: [], gaps: [], principles: [],
    agents: {},
    stages: Object.fromEntries(Object.keys(run.stages).map(id => [id, { visits: 0, status: 'pending' as const, history: [] }])),
  }
  for (const field of tombstoneOptionalFields) delete tombstone[field]
  return tombstone
}

/**
 * Build the compact snapshot written to the session log for card replay.
 *
 * The card renders outcomes, summaries, findings, checks, acceptance evidence,
 * approvals and the change preview; it does not need every historical attempt
 * or the full artifact. SQLite keeps the complete snapshot and the run center
 * reads it through `inspectRun`.
 */
export function cardRecordOf(run: RunSnapshot): RunSnapshot {
  const card: RunSnapshot = {
    ...run,
    // Full bootstrap audit stays in SQLite/Run Center. Chat replay cards keep
    // the pinned profile identity and status without appending hundreds of
    // per-file hashes to the session log.
    repositoryTargets: run.repositoryTargets.map(target => target.bootstrap ? {
      ...target,
      bootstrap: {
        ...target.bootstrap,
        copiedFiles: [],
        skipped: [],
        warnings: target.bootstrap.warnings.slice(0, 10),
      },
    } : target),
    task: clipCardText(run.task, cardTaskLimit),
    stages: Object.fromEntries(Object.entries(run.stages).map(([stageId, stage]) => [stageId, {
      ...stage,
      history: stage.history.slice(-cardHistoryPerStage).map(execution => ({
        ...execution,
        ...(execution.output ? { output: cardOutput(execution.output) } : {}),
        repositoryExecutions: execution.repositoryExecutions.map(repository => ({
          ...repository,
          ...(repository.output ? { output: cardOutput(repository.output) } : {}),
        })),
      })),
    }])) as RunSnapshot['stages'],
    approvalHistory: run.approvalHistory.slice(-50).map(decision => ({
      ...decision,
      ...(decision.feedback ? { feedback: clipCardText(decision.feedback, cardFeedbackLimit) } : {}),
    })),
    agents: Object.fromEntries(Object.entries(run.agents).map(([id, agent]) => [id, {
      ...agent,
      instructions: clipCardText(agent.instructions, 2_000),
    }])) as RunSnapshot['agents'],
    ...(run.integration ? {
      integration: {
        ...run.integration,
        ...(run.integration.message ? { message: clipCardText(run.integration.message, cardFeedbackLimit) } : {}),
        ...(run.integration.rawOutput ? { rawOutput: clipCardText(run.integration.rawOutput, cardFeedbackLimit) } : {}),
      },
    } : {}),
    ...(run.changes ? {
      changes: {
        ...run.changes,
        sets: run.changes.sets.map(set => ({ ...set, files: set.files.slice(0, 50) })),
        warnings: run.changes.warnings.slice(0, 10),
      },
    } : {}),
    ...(run.repositoryDiscovery ? {
      repositoryDiscovery: {
        ...run.repositoryDiscovery,
        repositories: run.repositoryDiscovery.repositories.slice(0, 50),
        warnings: run.repositoryDiscovery.warnings.slice(0, 20),
      },
    } : {}),
    ...(run.preflight ? { preflight: { ...run.preflight, warnings: run.preflight.warnings.slice(0, 20) } } : {}),
    ...(run.spec ? {
      spec: {
        ...run.spec,
        ...(run.spec.content ? { content: clipCardText(run.spec.content, cardArtifactLimit) } : {}),
        ...(run.spec.interfaceContent ? { interfaceContent: clipCardText(run.spec.interfaceContent, cardArtifactLimit) } : {}),
      },
    } : {}),
  }
  // A replay card may authorize only what it can display. Older attempts may be
  // clipped independently; inspectRun still exposes the full current execution.
  const token = run.status === 'waiting_approval' && isDeepStrictEqual(
    run.stages[run.currentStage]?.history.at(-1), card.stages[run.currentStage]?.history.at(-1),
  ) ? approvalTokenFor(run) : undefined
  if (token) card.approvalToken = token
  else delete card.approvalToken
  // Delivery actions cover the whole change set and recovery journal. If any
  // of that evidence was clipped for chat, require the full Run Center detail
  // instead of authorizing files the operator could not inspect.
  const deliveryBasisVisible = isDeepStrictEqual(run.changes, card.changes)
    && isDeepStrictEqual(run.integration, card.integration)
    && isDeepStrictEqual(run.approvalHistory, card.approvalHistory)
    && (run.status !== 'waiting_approval' || Boolean(token))
  const deliveryToken = deliveryBasisVisible ? deliveryTokenFor(run) : undefined
  if (deliveryToken) card.deliveryToken = deliveryToken
  else delete card.deliveryToken
  // Metering is not approval evidence. Do not publish provider rates or copy
  // subtotals into the clipped chat history; the journal owns these reads.
  for (const stage of Object.values(card.stages)) {
    for (const execution of stage.history) {
      delete execution.usageRoutes
      delete execution.usage
    }
  }
  return runSnapshotSchema.parse(card)
}
