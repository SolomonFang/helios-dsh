import { describe, expect, it } from 'vitest'
import { attentionKindOf, buildDeliverySummary, commandWithRunId } from '../src/format.js'
import { makeExecution, makeRun } from './helpers.js'

describe('commandWithRunId', () => {
  it('pins the run id on control commands', () => {
    expect(commandWithRunId('/helios approve looks good', 'run-1')).toBe('/helios approve --run run-1 looks good')
    expect(commandWithRunId('/helios cancel', 'run-1')).toBe('/helios cancel --run run-1')
    expect(commandWithRunId('/helios delete', 'run-1')).toBe('/helios delete --run run-1')
  })

  it('leaves commands that already carry a run id alone', () => {
    expect(commandWithRunId('/helios approve --run run-2 ok', 'run-1')).toBe('/helios approve --run run-2 ok')
  })

  it('leaves non-control commands alone', () => {
    expect(commandWithRunId('/helios status', 'run-1')).toBe('/helios status')
    expect(commandWithRunId('/helios run fix the bug', 'run-1')).toBe('/helios run fix the bug')
  })

  it('pins the run id on the integration commands', () => {
    expect(commandWithRunId('/helios rebase', 'run-1')).toBe('/helios rebase --run run-1')
    expect(commandWithRunId('/helios merge', 'run-1')).toBe('/helios merge --run run-1')
    expect(commandWithRunId('/helios fix', 'run-1')).toBe('/helios fix --run run-1')
    expect(commandWithRunId('/helios abort', 'run-1')).toBe('/helios abort --run run-1')
    expect(commandWithRunId('/helios changes', 'run-1')).toBe('/helios changes --run run-1')
  })
})

describe('attentionKindOf', () => {
  it('classifies the states that need a human', () => {
    expect(attentionKindOf(makeRun({ status: 'waiting_approval' }))).toBe('approval')
    expect(attentionKindOf(makeRun({ status: 'completed', deliveryState: 'pending' }))).toBe('apply')
    expect(attentionKindOf(makeRun({ status: 'failed' }))).toBe('retry')
    expect(attentionKindOf(makeRun({ status: 'paused', error: 'boom' }))).toBe('retry')
    expect(attentionKindOf(makeRun({ status: 'paused' }))).toBe('paused')
    expect(attentionKindOf(makeRun({ status: 'running' }))).toBeUndefined()
  })

  it('reports a clarification pause as clarification', () => {
    const run = makeRun({ status: 'paused' })
    run.stages.requirements = {
      visits: 1,
      status: 'completed',
      history: [makeExecution(1, { output: { outcome: 'needs_clarification', summary: 's', artifact: 'a', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] } })],
    }
    expect(attentionKindOf(run)).toBe('clarification')
  })
})

describe('buildDeliverySummary', () => {
  it('summarizes stages, evidence and human decisions', () => {
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    run.stages.testing = {
      visits: 1,
      status: 'completed',
      history: [makeExecution(1, {
        revision: 'rev-1',
        output: {
          outcome: 'passed',
          summary: 'all green',
          artifact: 'artifact body',
          findings: [{ severity: 'info', message: 'note' }],
          checks: [{ name: 'unit', status: 'passed', command: 'pnpm test' }],
          repositoryPaths: [],
          acceptanceCriteria: [{
            id: 'AC-001',
            text: 'login works',
            status: 'met',
            evidence: [{ kind: 'code', detail: 'src/login.ts' }, { kind: 'test', detail: 'pnpm test' }],
          }],
        },
      })],
    }
    run.approvalHistory = [{
      stage: 'testing',
      attempt: 1,
      action: 'approved',
      outcome: 'passed',
      target: '@complete',
      feedback: 'ship it',
      revision: 'rev-1',
      repositoryRevisions: {},
      decidedAt: '2026-12-01T00:05:00.000Z',
    }]
    run.preflight = {
      workspace: '/tmp/repo',
      stages: [],
      repositoryCount: 1,
      repositoryScanComplete: true,
      hasGitBaseline: true,
      warnings: ['dirty workspace'],
      checkedAt: '2026-12-01T00:00:00.000Z',
    }

    const summary = buildDeliverySummary(run)
    expect(summary).toContain('add login')
    expect(summary).toContain('all green')
    expect(summary).toContain('AC-001 [met] login works')
    expect(summary).toContain('pnpm test')
    expect(summary).toContain('ship it')
    expect(summary).toContain('dirty workspace')
    expect(summary).toContain('rev-1')
  })

  it('marks disabled stages as skipped', () => {
    const run = makeRun()
    run.workflow.stages.design = { ...run.workflow.stages.design!, enabled: false }
    expect(buildDeliverySummary(run)).toContain('已跳过')
  })
})
