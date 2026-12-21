import type { ChangeFile, RunSnapshot, StageFinding } from '../domain.js'
import type { AcceptanceGap } from '../verification.js'

type ArtifactRun = Pick<RunSnapshot, 'currentStage' | 'stages'>

export function defaultArtifactStage(run: ArtifactRun): string {
  const current = run.stages[run.currentStage]
  if (current?.history.some(item => item.output)) return run.currentStage
  const latest = Object.entries(run.stages)
    .flatMap(([id, state]) => state.history.filter(item => item.output).map(item => ({ id, item })))
    .sort((a, b) => Date.parse(b.item.endedAt ?? b.item.startedAt) - Date.parse(a.item.endedAt ?? a.item.startedAt))[0]
  return latest?.id ?? run.currentStage
}

export function followingArtifactStage(run: ArtifactRun, selectedStageId: string, stageChanged: boolean): string {
  return stageChanged || selectedStageId === run.currentStage ? run.currentStage : defaultArtifactStage(run)
}

export function approvalBasisVisible(run: ArtifactRun, selectedStageId: string, selectedAttempt: number | null): boolean {
  if (selectedStageId !== run.currentStage) return false
  const latestAttempt = run.stages[run.currentStage]?.history.at(-1)?.attempt
  return selectedAttempt === null || selectedAttempt === latestAttempt
}

export function runDeliveryMetrics(run: Pick<RunSnapshot, 'stages' | 'updatedAt'>): {
  stageRuns: number
  rework: number
  executionSeconds: number
  childCalls: number
  promptChars: number
  reusedBatches: number
  reusedRepositories: number
} {
  let stageRuns = 0
  let rework = 0
  let executionSeconds = 0
  let childCalls = 0
  let promptChars = 0
  let reusedBatches = 0
  let reusedRepositories = 0
  for (const stage of Object.values(run.stages)) {
    stageRuns += stage.visits
    rework += Math.max(0, stage.visits - 1)
    for (const execution of stage.history) {
      const startedAt = Date.parse(execution.startedAt)
      const endedAt = Date.parse(execution.endedAt ?? run.updatedAt)
      if (Number.isFinite(startedAt) && Number.isFinite(endedAt)) executionSeconds += Math.max(0, endedAt - startedAt) / 1000
      for (const repository of execution.repositoryExecutions) {
        childCalls += repository.childCalls ?? (repository.reusedFromAttempt ? 0 : 1)
        promptChars += repository.promptChars ?? 0
        if (repository.reusedFromAttempt) reusedRepositories += 1
      }
      reusedBatches += execution.batches?.filter(batch => batch.status === 'reused').length ?? 0
    }
  }
  return { stageRuns, rework, executionSeconds, childCalls, promptChars, reusedBatches, reusedRepositories }
}

export function acceptanceGapStage(run: RunSnapshot, gap: AcceptanceGap): string | undefined {
  if (gap === 'delivery') return undefined
  if (gap === 'testing') {
    return Object.entries(run.workflow.stages).find(([id, stage]) =>
      id === 'testing' || stage.agent === 'testing' || run.agents[stage.agent]?.preset === 'helios-testing')?.[0]
  }
  const decision = run.approvalHistory.findLast(item => item.action === 'approved' && item.target === '@complete')
  if (decision) return decision.stage
  return Object.entries(run.workflow.stages).find(([, stage]) =>
    stage.finalCheck || (stage.approval && Object.values(stage.on).includes('@complete')))?.[0]
}

export function findingChangeFile(run: Pick<RunSnapshot, 'changes'>, finding: Pick<StageFinding, 'file' | 'repository'>): { sourcePath: string; file: ChangeFile } | undefined {
  if (!finding.file) return undefined
  const matches = (run.changes?.sets ?? []).flatMap(set => set.files
    .filter(file => file.path === finding.file || file.fromPath === finding.file)
    .map(file => ({ sourcePath: set.sourcePath, file })))
  return finding.repository
    ? matches.find(item => item.sourcePath === finding.repository)
    : matches.length === 1 ? matches[0] : undefined
}
