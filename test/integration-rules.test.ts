import { describe, expect, it } from 'vitest'
import {
  abortAvailability,
  changesVisibility,
  discardAvailability,
  fixAvailability,
  integrationBlockMessage,
  integrationNoticeKind,
  mergeAvailability,
  rebaseAvailability,
  revalidateAvailability,
} from '../src/integration-rules.js'
import type { RepositoryTarget, RunSnapshot } from '../src/domain.js'
import { makeExecution, makeRun } from './helpers.js'

const target: RepositoryTarget = {
  sourcePath: '/repo/source',
  path: '/home/helios-worktrees/run/1-source',
  isolated: true,
  baseRevision: 'revision-1',
  baseHead: 'head-1',
}

function completedRun(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return makeRun({
    status: 'completed',
    currentStage: 'testing',
    deliveryState: 'pending',
    repositoryTargets: [target],
    ...overrides,
  })
}

describe('button availability', () => {
  it('enables rebase, merge and discard for a completed isolated delivery', () => {
    const run = completedRun()
    expect(rebaseAvailability(run)).toEqual({ enabled: true })
    expect(mergeAvailability(run)).toEqual({ enabled: true })
    expect(discardAvailability(run)).toEqual({ enabled: true })
    expect(abortAvailability(run)).toEqual({ enabled: false, reason: 'noActiveOperation' })
    expect(fixAvailability(run)).toEqual({ enabled: false, reason: 'noActiveOperation' })
  })

  it('rebases checkpointed deliveries and requires confirmation only when content changed', () => {
    const run = completedRun({ repositoryTargets: [{ ...target, checkpointed: true }] })
    expect(rebaseAvailability(run)).toEqual({ enabled: true })
    expect(mergeAvailability(run)).toEqual({ enabled: true })
    expect(revalidateAvailability(run)).toEqual({ enabled: false, reason: 'noActiveOperation' })

    const pending = completedRun({
      repositoryTargets: [{
        ...target,
        checkpointed: true,
        deliveryRebase: {
          fromHead: 'old',
          toHead: 'new',
          contentChanged: true,
          recordedAt: '2026-12-01T00:00:00.000Z',
        },
      }],
    })
    expect(rebaseAvailability(pending)).toEqual({ enabled: false, reason: 'reapprovalRequired' })
    expect(mergeAvailability(pending)).toEqual({ enabled: false, reason: 'reapprovalRequired' })
    expect(revalidateAvailability(pending)).toEqual({ enabled: true })
    expect(integrationBlockMessage('reapprovalRequired', 'merge')).toContain('confirmed')
  })

  it('blocks everything until the run completes', () => {
    const run = makeRun({ status: 'running', repositoryTargets: [target] })
    expect(rebaseAvailability(run).reason).toBe('runNotCompleted')
    expect(mergeAvailability(run).reason).toBe('runNotCompleted')
    expect(discardAvailability(run).reason).toBe('runNotCompleted')
  })

  it('reports missing isolation with a readable reason', () => {
    const run = completedRun({ deliveryState: undefined, repositoryTargets: [{ sourcePath: '/repo/source', path: '/repo/source', isolated: false }] })
    expect(rebaseAvailability(run)).toEqual({ enabled: false, reason: 'noIsolation' })
    expect(mergeAvailability(run)).toEqual({ enabled: false, reason: 'noIsolation' })
    expect(fixAvailability(run)).toEqual({ enabled: false, reason: 'noActiveOperation' })
    expect(abortAvailability(run)).toEqual({ enabled: false, reason: 'noIsolation' })
  })

  it('reports applied and discarded deliveries', () => {
    expect(rebaseAvailability(completedRun({ deliveryState: 'applied' }))).toEqual({ enabled: false, reason: 'deliveryApplied' })
    expect(mergeAvailability(completedRun({ deliveryState: 'discarded' }))).toEqual({ enabled: false, reason: 'deliveryDiscarded' })
    expect(discardAvailability(completedRun({ deliveryState: 'applied' }))).toEqual({ enabled: false, reason: 'deliveryApplied' })
  })

  it('gates on an operation in progress', () => {
    const run = completedRun({ integration: { action: 'rebase', status: 'rebasing', attempt: 1, conflicts: [], fixAttempts: [] } })
    expect(rebaseAvailability(run).reason).toBe('operationInProgress')
    expect(mergeAvailability(run).reason).toBe('operationInProgress')
    expect(discardAvailability(run).reason).toBe('operationInProgress')
    expect(fixAvailability(run).reason).toBe('operationInProgress')
    expect(abortAvailability(run).reason).toBe('operationInProgress')
  })

  it('offers AI fix and cancel edit for a rebase conflict', () => {
    const run = completedRun({
      integration: {
        action: 'rebase',
        status: 'conflict',
        attempt: 1,
        conflicts: [{ sourcePath: '/repo/source', path: 'app.txt' }],
        fixAttempts: [],
      },
    })
    expect(rebaseAvailability(run)).toEqual({ enabled: false, reason: 'resolveConflictFirst' })
    expect(mergeAvailability(run)).toEqual({ enabled: false, reason: 'resolveConflictFirst' })
    expect(fixAvailability(run)).toEqual({ enabled: true })
    expect(abortAvailability(run)).toEqual({ enabled: true })
  })

  it('stops offering AI fix after the attempt limit', () => {
    const run = completedRun({
      integration: {
        action: 'rebase',
        status: 'conflict',
        attempt: 3,
        conflicts: [{ sourcePath: '/repo/source', path: 'app.txt' }],
        fixAttempts: [
          { status: 'failed', startedAt: '2026-12-01T00:00:00.000Z' },
          { status: 'failed', startedAt: '2026-12-01T00:01:00.000Z' },
          { status: 'failed', startedAt: '2026-12-01T00:02:00.000Z' },
        ],
      },
    })
    expect(fixAvailability(run)).toEqual({ enabled: false, reason: 'fixLimitReached' })
  })

  it('allows retrying a failed merge but not an AI fix', () => {
    const run = completedRun({
      integration: { action: 'merge', status: 'failed', attempt: 1, conflicts: [], fixAttempts: [] },
    })
    expect(mergeAvailability(run)).toEqual({ enabled: true })
    expect(rebaseAvailability(run)).toEqual({ enabled: true })
    expect(fixAvailability(run)).toEqual({ enabled: false, reason: 'noActiveOperation' })
    expect(abortAvailability(run)).toEqual({ enabled: true })
  })
})

describe('changes visibility', () => {
  it('shows the full list once the run is complete', () => {
    const run = completedRun()
    run.changes = {
      capturedAt: '2026-12-01T00:00:00.000Z',
      preview: false,
      truncated: false,
      sets: [],
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      warnings: [],
    }
    expect(changesVisibility(run)).toEqual({ visible: true, mode: 'full' })
  })

  it('shows an empty state when the run completed without a captured list', () => {
    expect(changesVisibility(completedRun({ changes: undefined }))).toEqual({ visible: true, mode: 'empty' })
  })

  it('shows the discarded empty state', () => {
    expect(changesVisibility(completedRun({ deliveryState: 'discarded' }))).toEqual({ visible: true, mode: 'discarded' })
  })

  it('hides the section for runs without repository targets', () => {
    expect(changesVisibility(makeRun({ repositoryTargets: [] }))).toEqual({ visible: false, mode: 'unavailable' })
  })

  it('previews development changes while review is still running', () => {
    const run = makeRun({ status: 'running', currentStage: 'review', repositoryTargets: [target] })
    run.stages.development = {
      visits: 1,
      status: 'completed',
      history: [makeExecution(1, { output: { outcome: 'completed', summary: 's', artifact: 'a', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] } })],
    }
    expect(changesVisibility(run)).toEqual({ visible: true, mode: 'empty' })
    run.changes = {
      capturedAt: '2026-12-01T00:00:00.000Z',
      preview: true,
      truncated: false,
      sets: [],
      totalFiles: 0,
      totalAdditions: 0,
      totalDeletions: 0,
      warnings: [],
    }
    expect(changesVisibility(run)).toEqual({ visible: true, mode: 'preview' })
  })

  it('hides the section before development produced output', () => {
    expect(changesVisibility(makeRun({ status: 'running', repositoryTargets: [target] }))).toEqual({ visible: false, mode: 'empty' })
  })
})

describe('integration notice', () => {
  it('maps every integration status to a notice kind', () => {
    const kindOf = (status: 'rebasing' | 'merging' | 'fixing' | 'conflict' | 'failed' | 'succeeded' | 'aborted' | 'idle') =>
      integrationNoticeKind(completedRun({ integration: { action: 'rebase', status, attempt: 1, conflicts: [], fixAttempts: [] } }))
    expect(kindOf('rebasing')).toBe('inProgress')
    expect(kindOf('merging')).toBe('inProgress')
    expect(kindOf('fixing')).toBe('inProgress')
    expect(kindOf('conflict')).toBe('rebaseConflict')
    expect(kindOf('failed')).toBe('rebaseFailed')
    expect(kindOf('succeeded')).toBe('succeeded')
    expect(kindOf('aborted')).toBe('aborted')
    expect(kindOf('idle')).toBe('none')
  })

  it('tells a failed rebase apart from a failed merge', () => {
    const rebase = completedRun({ integration: { action: 'rebase', status: 'failed', attempt: 1, conflicts: [], fixAttempts: [] } })
    const merge = completedRun({ integration: { action: 'merge', status: 'failed', attempt: 1, conflicts: [], fixAttempts: [] } })
    const legacy = completedRun({ integration: { status: 'failed', attempt: 1, conflicts: [], fixAttempts: [] } })
    expect(integrationNoticeKind(rebase)).toBe('rebaseFailed')
    expect(integrationNoticeKind(merge)).toBe('mergeFailed')
    // Records written before the action was tracked keep the previous wording.
    expect(integrationNoticeKind(legacy)).toBe('mergeFailed')
  })

  it('reports a failed conflict fix as fixFailed', () => {
    const run = completedRun({
      integration: {
        action: 'rebase',
        status: 'conflict',
        attempt: 1,
        conflicts: [],
        fixAttempts: [{ status: 'failed', startedAt: '2026-12-01T00:00:00.000Z', error: 'boom' }],
      },
    })
    expect(integrationNoticeKind(run)).toBe('fixFailed')
  })

  it('returns an actionable host message for every reason', () => {
    expect(integrationBlockMessage('noIsolation', 'rebase')).toMatch(/no isolated worktree/)
    expect(integrationBlockMessage('resolveConflictFirst', 'merge')).toMatch(/AI fix or cancel/)
    expect(integrationBlockMessage('operationInProgress', 'fix')).toMatch(/still running/)
    expect(integrationBlockMessage(undefined, 'abort')).toMatch(/Cannot abort/)
  })
})
