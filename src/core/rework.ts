import { reworkTaskIds, taskPlanHash } from '../batches.js'
import type { RunSnapshot, StageExecution } from '../domain.js'
import { isTestingStage } from '../stage-kind.js'

/**
 * Task ids a development rerun must redo after a review or testing failure.
 * Returns undefined for a full run when there is no usable previous output,
 * the task plan changed, or no later failure maps to specific tasks.
 */
export function developmentReworkTaskIds(run: RunSnapshot, previous: StageExecution | undefined): Set<string> | undefined {
  if (!previous?.output || previous.output.outcome !== 'completed' || previous.taskPlanHash !== taskPlanHash(run.tasks)) return undefined
  if (run.gaps.length) return reworkTaskIds(run.tasks, run.gaps.map(gap => gap.source))
  const previousEndedAt = Date.parse(previous.endedAt ?? previous.startedAt)
  const failedTesting = Object.entries(run.workflow.stages)
    .filter(([id, definition]) => isTestingStage(id, run.agents[definition.agent]?.preset, definition.kind))
    .flatMap(([id]) => run.stages[id]?.history ?? [])
    .filter(item => item.output?.outcome === 'failed' && Date.parse(item.endedAt ?? item.startedAt) >= previousEndedAt)
    .sort((left, right) => Date.parse(right.endedAt ?? right.startedAt) - Date.parse(left.endedAt ?? left.startedAt))[0]
  if (!failedTesting?.output) return undefined
  const sources = failedTesting.output.acceptanceCriteria
    .filter(criterion => criterion.status === 'unmet')
    .map(criterion => criterion.id)
  return reworkTaskIds(run.tasks, sources)
}
