import { describe, expect, it } from 'vitest'
import type { HeliosTranslate } from '../src/client/copy.js'
import { buildLocalizedSummary } from '../src/client/summary.js'
import { makeExecution, makeRun } from './helpers.js'

const t = ((key: string, params?: Record<string, unknown>) => params ? `${key}(${JSON.stringify(params)})` : key) as HeliosTranslate

function completedRun() {
  const run = makeRun({ status: 'completed', currentStage: 'testing' })
  run.stages.testing = {
    visits: 1,
    status: 'completed',
    history: [makeExecution(1, {
      revision: 'rev-1',
      repositoryExecutions: [{
        sourcePath: '/repo/a', path: '/repo/a', isolated: true, status: 'completed',
        startedAt: '2026-12-01T00:01:00.000Z', endedAt: '2026-12-01T00:02:00.000Z', revision: 'rev-1',
        output: {
          outcome: 'passed', summary: 'all green', artifact: 'a', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [],
        },
      }],
      output: {
        outcome: 'passed',
        summary: 'all green',
        artifact: 'artifact',
        findings: [{ severity: 'info', message: 'a note' }],
        checks: [{ name: 'unit tests', status: 'passed', command: 'pnpm test' }],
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
    stage: 'testing', attempt: 1, action: 'approved', outcome: 'passed', target: '@complete',
    feedback: 'ok', revision: 'rev-1', repositoryRevisions: {}, decidedAt: '2026-12-01T00:05:00.000Z',
  }]
  run.preflight = {
    workspace: '/repo/a', stages: [], repositoryCount: 1, repositoryScanComplete: true,
    hasGitBaseline: true, warnings: ['dirty workspace'], checkedAt: '2026-12-01T00:00:00.000Z',
  }
  return run
}

describe('buildLocalizedSummary', () => {
  it('renders every label through the dictionary and keeps run data verbatim', () => {
    const summary = buildLocalizedSummary(completedRun(), t)
    expect(summary).toContain('# summary.title')
    expect(summary).toContain('verification.testing: verification.performed')
    expect(summary).toContain('verification.finalApproval: verification.performed')
    expect(summary).toContain('summary.acceptance: summary.acceptanceComplete')
    expect(summary).toContain('summary.outcome')
    expect(summary).toContain('card.outcome.passed')
    expect(summary).toContain('card.check.passed')
    expect(summary).toContain('card.criterion.met')
    expect(summary).toContain('card.evidence.code')
    expect(summary).toContain('card.evidence.test')
    expect(summary).toContain('pnpm test')
    expect(summary).toContain('AC-001')
    expect(summary).toContain('dirty workspace')
    expect(summary).toContain('summary.executions({"count":1})')
  })

  it('leaves no Chinese labels behind', () => {
    expect(buildLocalizedSummary(completedRun(), t)).not.toMatch(/\p{Script=Han}/u)
  })

  it('lists missing acceptance evidence and pending isolated delivery', () => {
    const run = makeRun({ status: 'completed', currentStage: 'review', deliveryState: 'pending' })
    const summary = buildLocalizedSummary(run, t)
    expect(summary).toContain('summary.acceptance: summary.gap.testingcard.listSeparatorsummary.gap.finalApprovalcard.listSeparatorsummary.gap.delivery')
  })

  it('uses the human clarification answer instead of its original default', () => {
    const run = makeRun({ status: 'completed' })
    run.clarifications = [{ id: 'CL-1', question: 'Which behavior?', options: ['default', 'alternative'], default: 'default', status: 'answered', answer: 'alternative' }]
    const summary = buildLocalizedSummary(run, t)
    expect(summary).toContain('summary.clarifications: Which behavior? → alternative')
    expect(summary).not.toContain('Which behavior? → default')
  })

  it('marks disabled stages and missing artifacts', () => {
    const run = makeRun()
    run.workflow.stages.design = { ...run.workflow.stages.design!, enabled: false }
    const summary = buildLocalizedSummary(run, t)
    expect(summary).toContain('summary.skipped')
    expect(summary).toContain('summary.noArtifact')
    expect(summary).toContain('summary.nonIsolated')
  })
})
