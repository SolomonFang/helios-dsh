import { runSnapshotSchema, type RunSnapshot } from './domain.js'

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

const tombstoneOptionalFields = [
  'role', 'baseBranch',
  'identity', 'spec', 'externalContext', 'publish', 'contractFreeze', 'coverage', 'specDrift', 'lanes',
  'feedback', 'error', 'baseRevision', 'initiallyDirty', 'repositoryDiscovery', 'isolationEnabled',
  'isolationRequired', 'isolationBlockId', 'isolationBlockedPaths', 'originalWorkspaceConsent',
  'changes', 'integration', 'preflight',
] as const

/** Keep a replay-suppression tombstone without retaining the run's content. */
export function tombstoneOf(run: RunSnapshot): RunSnapshot {
  const tombstone: RunSnapshot = {
    ...run,
    task: '[deleted]',
    repositoryTargets: [],
    approvalHistory: [],
    clarifications: [],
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
    task: clipCardText(run.task, cardTaskLimit),
    stages: Object.fromEntries(Object.entries(run.stages).map(([stageId, stage]) => [stageId, {
      ...stage,
      history: stage.history.slice(-cardHistoryPerStage).map(execution => ({
        ...execution,
        ...(execution.output ? {
          output: {
            ...execution.output,
            summary: clipCardText(execution.output.summary, cardSummaryLimit),
            artifact: clipCardText(execution.output.artifact, cardArtifactLimit),
            findings: execution.output.findings.slice(0, 50),
            checks: execution.output.checks.map(check => ({
              ...check,
              ...(check.output ? { output: clipCardText(check.output, cardCheckOutputLimit) } : {}),
            })),
          },
        } : {}),
        repositoryExecutions: execution.repositoryExecutions.map(repository => ({
          ...repository,
          ...(repository.output ? {
            output: {
              ...repository.output,
              summary: clipCardText(repository.output.summary, cardSummaryLimit),
              artifact: clipCardText(repository.output.artifact, cardArtifactLimit),
            },
          } : {}),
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
  return runSnapshotSchema.parse(card)
}
