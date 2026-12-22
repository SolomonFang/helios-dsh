import { describe, expect, it } from 'vitest'
import { runSnapshotSchema, stageOutputSchema, type RunSnapshot } from '../src/domain.js'
import { pauseInterruptedStage } from '../src/runner.js'
import { mapConcurrent } from '../src/workflow-helpers.js'
import { makeExecution, makeRun } from './helpers.js'

/**
 * Regression: a stage that finishes after its controller was aborted (a timeout
 * the provider ignored) used to leave the run in `running` with a completed
 * stage, so the card never offered resume/retry. The loop now persists a pause.
 */
function abortedAfterCompletion(timeoutMs?: number): RunSnapshot {
  const run = makeRun({ status: 'running', currentStage: 'development' })
  const stage = run.stages.development
  if (!stage) throw new Error('development stage is required by the default workflow')
  stage.visits = 1
  stage.status = 'completed'
  stage.history = [makeExecution(1, {
    output: stageOutputSchema.parse({ outcome: 'completed', summary: 'implementation done', artifact: '# development' }),
  })]
  if (timeoutMs !== undefined) {
    const development = run.agents.development
    if (!development) throw new Error('development agent is required by the default workflow')
    development.timeoutMs = timeoutMs
  }
  return run
}

describe('pauseInterruptedStage', () => {
  it('persists a paused run with the stage timeout message and keeps the completed output', () => {
    const run = abortedAfterCompletion()
    pauseInterruptedStage(run, 'development', 'timeout')

    expect(run.status).toBe('paused')
    expect(run.error).toBe('Stage development timed out after 600000ms.')
    // Resume must not re-run the stage that already finished.
    expect(run.stages.development?.status).toBe('completed')
    expect(run.stages.development?.history[0]?.output?.outcome).toBe('completed')
    expect(() => runSnapshotSchema.parse(JSON.parse(JSON.stringify(run)))).not.toThrow()
  })

  it('reports the configured timeout of the stage agent', () => {
    const run = abortedAfterCompletion(1_800_000)
    pauseInterruptedStage(run, 'development', 'timeout')
    expect(run.error).toBe('Stage development timed out after 1800000ms.')
  })

  it('uses a generic interruption message for aborts without a timeout reason', () => {
    const run = abortedAfterCompletion()
    pauseInterruptedStage(run, 'development', undefined)
    expect(run.status).toBe('paused')
    expect(run.error).toBe('Stage development was interrupted before its state could advance; resume when ready.')
  })
})

describe('mapConcurrent interruption', () => {
  it('stops dispatching new items once the signal is aborted', async () => {
    const controller = new AbortController()
    const seen: number[] = []
    await mapConcurrent([1, 2, 3, 4], 2, async item => {
      seen.push(item)
      if (item === 1) controller.abort()
      await Promise.resolve()
    }, controller.signal)
    expect(seen.length).toBeLessThan(4)
    expect(seen).toEqual([1])
  })

  it('does not skip falsy items', async () => {
    const seen: number[] = []
    await mapConcurrent([0, 1], 1, async item => { seen.push(item) })
    expect(seen).toEqual([0, 1])
  })

})
