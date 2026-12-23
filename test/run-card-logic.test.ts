import { describe, expect, it } from 'vitest'
import type { RunSnapshot, RunStageState, StageExecution } from '../src/domain.js'
import { acceptanceGapStage, approvalBasisVisible, defaultArtifactStage, findingChangeFile, followingArtifactStage, runDeliveryMetrics } from '../src/client/run-card-logic.js'
import { makeRun } from './helpers.js'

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

  it('distinguishes reruns and unknown execution time from completed attempts', () => {
    const value = makeRun({ updatedAt: '2026-12-01T00:02:00.000Z' })
    value.stages.requirements = {
      visits: 2,
      status: 'completed',
      history: [
        { ...execution('2026-12-01T00:00:00.000Z', true), endedAt: '2026-12-01T00:01:00.000Z' },
        { ...execution('2026-12-01T00:01:00.000Z', true), attempt: 2, endedAt: '2026-12-01T00:01:30.000Z' },
      ],
    }
    value.stages.testing = {
      visits: 1,
      status: 'running',
      history: [{ ...execution('2026-12-01T00:01:30.000Z'), endedAt: undefined }],
    }
    expect(runDeliveryMetrics(value)).toEqual({
      stageRuns: 3, rework: 1, executionSeconds: null,
      childCalls: 0, promptChars: 0, reusedBatches: 0, reusedRepositories: 0,
    })
    value.stages.testing.history[0]!.endedAt = '2026-12-01T00:02:00.000Z'
    value.stages.testing.history[0]!.status = 'completed'
    expect(runDeliveryMetrics(value).executionSeconds).toBe(120)
    value.stages.requirements.history.shift()
    expect(runDeliveryMetrics(value).executionSeconds).toBeNull()
  })

  it('locates testing, final approval and delivery evidence without guessing custom targets', () => {
    const value = makeRun({ status: 'completed', currentStage: 'testing' })
    expect(acceptanceGapStage(value, 'testing')).toBe('testing')
    expect(acceptanceGapStage(value, 'finalApproval')).toBe('testing')
    expect(acceptanceGapStage(value, 'delivery')).toBeUndefined()
    value.approvalHistory = [{ stage: 'design', attempt: 1, action: 'approved', outcome: 'completed', target: '@complete', repositoryRevisions: {}, decidedAt: '2026-12-01T00:05:00.000Z' }]
    expect(acceptanceGapStage(value, 'finalApproval')).toBe('design')
  })

  it('links findings only to an explicit repository or a unique changed file', () => {
    const value = makeRun()
    value.changes = {
      capturedAt: '2026-01-01T00:00:00.000Z', preview: false, truncated: false,
      totalFiles: 3, totalAdditions: 3, totalDeletions: 0, warnings: [],
      sets: [
        { sourcePath: '/one', path: '/one-worktree', isolated: true, base: 'base', files: [{ path: 'src/shared.ts', changeType: 'modified' }], fileCount: 1, additions: 1, deletions: 0, binaryFiles: 0, truncated: false, warnings: [] },
        { sourcePath: '/two', path: '/two-worktree', isolated: true, base: 'base', files: [{ path: 'src/shared.ts', changeType: 'modified' }, { path: 'src/new.ts', fromPath: 'src/old.ts', changeType: 'renamed' }], fileCount: 2, additions: 2, deletions: 0, binaryFiles: 0, truncated: false, warnings: [] },
      ],
    }
    expect(findingChangeFile(value, { file: 'src/shared.ts', repository: '/one' })?.sourcePath).toBe('/one')
    expect(findingChangeFile(value, { file: 'src/old.ts' })?.sourcePath).toBe('/two')
    expect(findingChangeFile(value, { file: 'src/shared.ts' })).toBeUndefined()
    expect(findingChangeFile(value, { file: 'src/missing.ts' })).toBeUndefined()
  })
})
