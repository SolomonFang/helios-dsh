import type { ChangeFile, RunSnapshot, StageFinding } from '../domain.js'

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

export function findingChangeFile(run: Pick<RunSnapshot, 'changes'>, finding: Pick<StageFinding, 'file' | 'repository'>): { sourcePath: string; file: ChangeFile } | undefined {
  if (!finding.file) return undefined
  const matches = (run.changes?.sets ?? []).flatMap(set => set.files
    .filter(file => file.path === finding.file || file.fromPath === finding.file)
    .map(file => ({ sourcePath: set.sourcePath, file })))
  return finding.repository
    ? matches.find(item => item.sourcePath === finding.repository)
    : matches.length === 1 ? matches[0] : undefined
}
