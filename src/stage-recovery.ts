import type { RunSnapshot, StageOutput } from './domain.js'
import { nextEnabled, runStageKind } from './stage-kind.js'
import { isTestingStageId } from './verification.js'

export const stageAttemptLimit = 100

export function clarificationPause(run: RunSnapshot): boolean {
  if (run.status !== 'paused') return false
  const output = run.stages[run.currentStage]?.history.findLast(item => item.output)?.output
  if (output?.outcome !== 'needs_clarification') return false
  if (run.feedback === output.artifact) return true
  // Card replay bounds large artifacts but retains the full pending feedback.
  // Recognize only our own lossless-prefix marker, never an error-message string.
  const marker = '…[truncated]'
  return output.artifact.endsWith(marker) && !!run.feedback?.startsWith(output.artifact.slice(0, -marker.length))
}

/** Mirror the loop's explicit all-baseline/excluded selection, not an empty discovery list. */
export function noChangeTarget(output: StageOutput) {
  return !!output.repositoryRoles?.length && !output.repositoryRoles.some(role => role.role === 'change')
}

/** Use durable stage state. A restart, a timeout and a manual pause can all
 * leave a completed output, which must not be described as a fresh execution. */
export function stageRecovery(run: RunSnapshot) {
  if (run.status !== 'paused' && run.status !== 'failed') return undefined
  const id = run.currentStage
  const stage = run.stages[id]!
  const definition = run.workflow.stages[id]!
  const latest = stage.history.at(-1)
  const output = stage.history.findLast(item => item.output)?.output
  const paused = run.status === 'paused'
  const gate = paused && stage.status === 'waiting_approval'
  const questions = clarificationPause(run)
  const transitionPause = paused && output && definition.on[output.outcome] === '@pause'
  const carry = paused && stage.status === 'completed' && output && !questions && !transitionPause
  const missingTarget = paused && stage.status === 'pending' && latest?.status === 'completed'
    && output?.outcome === 'completed' && runStageKind(run, id) === 'requirements' && noChangeTarget(output)
  const kind = run.deliveryState === 'discarded' ? 'discarded'
    : paused && run.baselineBlock ? 'baseline'
      : paused && run.isolationBlockedPaths?.length ? 'isolation'
        : gate ? 'approval'
          : stage.skip && !paused && run.risk?.level !== 'L4' ? 'cycle'
            : carry ? 'carry'
              : stage.visits >= stageAttemptLimit ? 'limit'
                : missingTarget ? 'target'
                  : questions ? 'questions'
                    : !paused ? 'retry'
                      : transitionPause ? 'transition'
                        : run.error ? 'error' : 'resume'
  const manual = kind === 'limit' || kind === 'cycle' || kind === 'discarded'
  const preparation = kind === 'baseline' || kind === 'isolation'
  const command = manual || preparation ? undefined : paused ? 'resume' : 'retry'
  const feedback = command && kind !== 'carry' && kind !== 'approval'
    ? kind === 'questions' || kind === 'target' ? 'required' : 'optional' : undefined
  const testing = !preparation && !gate && !stage.skip && kind !== 'discarded' && isTestingStageId(run, id)
  const skipTarget = testing && run.risk?.level !== 'L4' && definition.skipTo !== id
    ? nextEnabled(run, definition.skipTo ?? '@complete') : undefined
  return { kind, command, feedback, testing, skipTarget, latest } as const
}

export type StageRecovery = NonNullable<ReturnType<typeof stageRecovery>>

/** A local draft belongs to one recovery only. Do not key it by object identity. */
export function recoveryDraftKey(run: RunSnapshot) {
  const recovery = stageRecovery(run)
  return recovery ? JSON.stringify([run.status, run.currentStage, recovery.kind, run.stages[run.currentStage]?.visits,
    recovery.latest?.attempt, recovery.latest?.startedAt, run.baselineBlock?.id, run.isolationBlockId]) : ''
}
