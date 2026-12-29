import { describe, expect, it } from 'vitest'
import {
  changesVisibility,
  deliveryDecision,
  integrationBlockMessage,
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
  it('requires current results and the exact decision for every mandatory check, including renamed stages', () => {
    const run = completedRun({ repositoryTargets: [{ ...target, checkpointed: true, deliveryHead: 'B' }] })
    const repositoryRevisions = { [target.sourcePath]: 'B' }
    const output = { outcome: 'passed', summary: 'checks', artifact: 'details', findings: [], checks: [], acceptanceCriteria: [], repositoryPaths: [] }
    run.workflow.stages.qa = { ...run.workflow.stages.testing!, kind: 'testing' }
    delete run.workflow.stages.testing
    run.workflow.stages.review!.on.approved = 'qa'
    run.stages.qa = { status: 'completed', visits: 2, history: [makeExecution(2, { repositoryRevisions, output })] }
    expect(deliveryDecision(run).actions.merge.reason).toBe('verificationRequired')
    run.stages.review!.history.push(makeExecution(1, { repositoryRevisions, output: { ...output, outcome: 'approved' } }))
    expect(deliveryDecision(run).actions.merge.reason).toBe('verificationRequired')
    const approval = { stage: 'qa', attempt: 1, action: 'approved' as const, outcome: 'passed', target: '@complete', decidedAt: run.updatedAt, repositoryRevisions }
    run.approvalHistory.push(approval)
    expect(deliveryDecision(run).actions.merge.reason).toBe('verificationRequired')
    run.approvalHistory.push({ ...approval, attempt: 2 })
    expect(deliveryDecision(run).actions.merge.enabled).toBe(true)
    run.stages.qa.skip = { target: '@complete', at: run.updatedAt }
    expect(deliveryDecision(run).actions.merge.reason).toBe('verificationRequired')
    expect(deliveryDecision(run).actions.revalidate.enabled).toBe(true)
  })

  it('never treats completion alone as L4 acceptance, even outside checkpointed repositories', () => {
    const run = completedRun({ risk: { level: 'L4', reasons: ['access'] } })
    expect(deliveryDecision(run)).toMatchObject({ attention: 'verify', actions: {
      merge: { enabled: false, reason: 'verificationRequired' }, discard: { enabled: true },
    } })
  })

  it('enables rebase, merge and discard for a completed isolated delivery', () => {
    const run = completedRun({ risk: { level: 'L3', reasons: ['incomplete'] } })
    const snapshot = structuredClone(run)
    const { actions, attention, risk, recoveryActions } = deliveryDecision(run)
    expect(attention).toBe('apply')
    expect(risk).toEqual(run.risk)
    expect(recoveryActions).toEqual([])
    expect(actions.rebase).toEqual({ enabled: true })
    expect(actions.merge).toEqual({ enabled: true })
    expect(actions.discard).toEqual({ enabled: true })
    expect(actions.abort).toEqual({ enabled: false, reason: 'noActiveOperation' })
    expect(actions.fix).toEqual({ enabled: false, reason: 'noActiveOperation' })
    expect(run).toEqual(snapshot)
  })

  it('protects an interrupted abort journal even before a rollback result is recorded', () => {
    const run = completedRun({ integration: {
      status: 'aborted', action: 'merge', attempt: 1, conflicts: [], fixAttempts: [],
      resumePoints: [{ action: 'merge', sourcePath: target.sourcePath, worktree: target.path,
        copiedFiles: [], recordedAt: '2026-12-01T00:00:00.000Z', patchState: 'started' }],
    } })
    const { actions, attention, notice, recoveryActions } = deliveryDecision(run)
    expect(attention).toBe('recover')
    expect(notice).toBe('mergeFailed')
    expect(recoveryActions).toEqual(['abort'])
    for (const [name, result] of Object.entries(actions)) {
      expect(result).toEqual(name === 'abort' ? { enabled: true } : { enabled: false, reason: 'recoveryRequired' })
    }
  })

  it('requires missing verification or pending rebase confirmation before applying', () => {
    const run = completedRun({ repositoryTargets: [{ ...target, checkpointed: true }] })
    expect(deliveryDecision(run).actions.rebase).toEqual({ enabled: true })
    expect(deliveryDecision(run).actions.merge).toEqual({ enabled: false, reason: 'verificationRequired' })
    expect(deliveryDecision(run).actions.revalidate).toEqual({ enabled: true })

    const pending = completedRun({
      repositoryTargets: [{
        ...target,
        checkpointed: true,
        deliveryRebase: {
          fromHead: 'old',
          toHead: 'new',
          contentChanged: true,
          requiresChecks: true,
          recordedAt: '2026-12-01T00:00:00.000Z',
        },
      }],
    })
    expect(deliveryDecision(pending).actions.rebase).toEqual({ enabled: false, reason: 'reapprovalRequired' })
    expect(deliveryDecision(pending).actions.merge).toEqual({ enabled: false, reason: 'reapprovalRequired' })
    expect(deliveryDecision(pending).actions.revalidate).toEqual({ enabled: true })
    expect(integrationBlockMessage('reapprovalRequired', 'merge')).toContain('confirmed')
  })

  it('blocks everything until the run completes', () => {
    const run = makeRun({ status: 'running', repositoryTargets: [target] })
    expect(deliveryDecision(run).actions.rebase.reason).toBe('runNotCompleted')
    expect(deliveryDecision(run).actions.merge.reason).toBe('runNotCompleted')
    expect(deliveryDecision(run).actions.discard.reason).toBe('runNotCompleted')
  })

  it('reports missing isolation with a readable reason', () => {
    const run = completedRun({ deliveryState: undefined, repositoryTargets: [{ sourcePath: '/repo/source', path: '/repo/source', isolated: false }] })
    expect(deliveryDecision(run).actions.rebase).toEqual({ enabled: false, reason: 'noIsolation' })
    expect(deliveryDecision(run).actions.merge).toEqual({ enabled: false, reason: 'noIsolation' })
    expect(deliveryDecision(run).actions.fix).toEqual({ enabled: false, reason: 'noIsolation' })
    expect(deliveryDecision(run).actions.abort).toEqual({ enabled: false, reason: 'noIsolation' })
  })

  it('reports applied and discarded deliveries', () => {
    for (const deliveryState of ['applied', 'discarded'] as const) {
      const decision = deliveryDecision(completedRun({
        deliveryState,
        integration: { action: 'rebase', status: 'conflict', attempt: 1, conflicts: [], fixAttempts: [] },
      }))
      expect(decision.attention).toBeUndefined()
      expect(decision.notice).toBe('none')
      expect(decision.recoveryActions).toEqual([])
      for (const action of Object.values(decision.actions)) {
        expect(action).toEqual({ enabled: false, reason: deliveryState === 'applied' ? 'deliveryApplied' : 'deliveryDiscarded' })
      }
    }
  })

  it('gates on an operation in progress', () => {
    const run = completedRun({ integration: { action: 'rebase', status: 'rebasing', attempt: 1, conflicts: [], fixAttempts: [] } })
    expect(deliveryDecision(run).actions.rebase.reason).toBe('operationInProgress')
    expect(deliveryDecision(run).actions.merge.reason).toBe('operationInProgress')
    expect(deliveryDecision(run).actions.discard.reason).toBe('operationInProgress')
    expect(deliveryDecision(run).actions.fix.reason).toBe('operationInProgress')
    expect(deliveryDecision(run).actions.abort.reason).toBe('operationInProgress')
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
    expect(deliveryDecision(run).actions.rebase).toEqual({ enabled: false, reason: 'resolveConflictFirst' })
    expect(deliveryDecision(run).actions.merge).toEqual({ enabled: false, reason: 'resolveConflictFirst' })
    expect(deliveryDecision(run).actions.fix).toEqual({ enabled: true })
    expect(deliveryDecision(run).actions.abort).toEqual({ enabled: true })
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
    expect(deliveryDecision(run).actions.fix).toEqual({ enabled: false, reason: 'fixLimitReached' })
  })

  it('allows retrying a failed merge but not an AI fix', () => {
    const run = completedRun({
      integration: { action: 'merge', status: 'failed', attempt: 1, conflicts: [], fixAttempts: [] },
    })
    expect(deliveryDecision(run).actions.merge).toEqual({ enabled: true })
    expect(deliveryDecision(run).actions.rebase).toEqual({ enabled: true })
    expect(deliveryDecision(run).actions.fix).toEqual({ enabled: false, reason: 'noActiveOperation' })
    expect(deliveryDecision(run).actions.abort).toEqual({ enabled: true })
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
      deliveryDecision(completedRun({ integration: { action: 'rebase', status, attempt: 1, conflicts: [], fixAttempts: [] } })).notice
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
    expect(deliveryDecision(rebase).notice).toBe('rebaseFailed')
    expect(deliveryDecision(merge).notice).toBe('mergeFailed')
    // Records written before the action was tracked keep the previous wording.
    expect(deliveryDecision(legacy).notice).toBe('mergeFailed')
  })

  it('surfaces durable queue waiting and integrated candidates without a human attention prompt', () => {
    const queued = completedRun({
      integration: { action: 'merge', status: 'idle', stage: 'queued', attempt: 0, conflicts: [], fixAttempts: [] },
    })
    const integrated = completedRun({
      integration: { action: 'merge', status: 'succeeded', stage: 'integrated', attempt: 1, conflicts: [], fixAttempts: [] },
    })
    expect(deliveryDecision(queued)).toMatchObject({ notice: 'queued', attention: undefined })
    expect(deliveryDecision(integrated)).toMatchObject({ notice: 'integrated', attention: undefined })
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
    expect(deliveryDecision(run).notice).toBe('fixFailed')
  })

  it('returns an actionable host message for every reason', () => {
    expect(integrationBlockMessage('noIsolation', 'rebase')).toMatch(/no isolated worktree/)
    expect(integrationBlockMessage('resolveConflictFirst', 'merge')).toMatch(/conflict or cancel/)
    expect(integrationBlockMessage('operationInProgress', 'fix')).toMatch(/still running/)
    expect(integrationBlockMessage('noActiveOperation', 'abort')).toMatch(/Cannot abort/)
  })
})
