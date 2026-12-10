import { describe, expect, it } from 'vitest'
import type { RunSnapshot, RunStageState, StageExecution } from '../src/domain.js'
import { approvalBasisVisible, defaultArtifactStage, followingArtifactStage } from '../src/client/run-card-logic.js'

function execution(startedAt: string, withOutput = false): StageExecution {
  return {
    attempt: 1,
    status: withOutput ? 'completed' : 'running',
    repositoryExecutions: [],
    repositoryRevisions: {},
    startedAt,
    endedAt: startedAt,
    ...(withOutput ? { output: { outcome: 'completed', summary: 'done', artifact: '# done', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] } } : {}),
  }
}

function stage(history: StageExecution[]): RunStageState {
  return { visits: history.length, status: 'pending', history }
}

function run(currentStage: string): Pick<RunSnapshot, 'currentStage' | 'stages'> {
  return {
    currentStage,
    stages: {
      requirements: stage([execution('2026-01-01T00:00:00.000Z', true)]),
      design: stage([execution('2026-01-01T00:01:00.000Z')]),
      testing: stage([]),
    },
  }
}

describe('run card artifact following', () => {
  it('initially falls back to the latest stage with an artifact', () => {
    expect(defaultArtifactStage(run('design'))).toBe('requirements')
    expect(defaultArtifactStage(run('testing'))).toBe('requirements')
  })

  it('keeps the current stage after back-to-current even without an artifact', () => {
    expect(followingArtifactStage(run('design'), 'design', false)).toBe('design')
  })

  it('follows every later stage transition after back-to-current', () => {
    expect(followingArtifactStage(run('testing'), 'design', true)).toBe('testing')
  })

  it('allows approval only while the current stage and latest attempt are visible', () => {
    const value = run('design')
    value.stages.design = stage([
      { ...execution('2026-01-01T00:01:00.000Z', true), attempt: 1 },
      { ...execution('2026-01-01T00:02:00.000Z', true), attempt: 2 },
    ])
    expect(approvalBasisVisible(value, 'design', null)).toBe(true)
    expect(approvalBasisVisible(value, 'design', 2)).toBe(true)
    expect(approvalBasisVisible(value, 'design', 1)).toBe(false)
    expect(approvalBasisVisible(value, 'requirements', null)).toBe(false)
  })
})
