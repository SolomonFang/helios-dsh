import { describe, expect, it } from 'vitest'
import type { HeliosTranslate } from '../src/client/copy.js'
import { buildLocalizedSummary } from '../src/client/summary.js'
import { acceptanceGaps, verificationResult } from '../src/verification.js'
import { makeExecution, makeRun } from './helpers.js'

const t = ((key: string, params?: Record<string, unknown>) => params ? `${key}(${JSON.stringify(params)})` : key) as HeliosTranslate

function completedRun() {
  const run = makeRun({ status: 'completed', currentStage: 'testing' })
  run.stages.review!.history = [makeExecution(1, {
    output: { outcome: 'approved', summary: 'review passed', artifact: 'review', findings: [], checks: [], acceptanceCriteria: [], repositoryPaths: [] },
  })]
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
  it('keeps a previous pass from hiding a later failure, interrupted attempt, or skip', () => {
    const run = completedRun()
    const stage = run.stages.testing!
    const output = stage.history[0]!.output!
    stage.history.push(makeExecution(2, { output: { ...output, outcome: 'failed' } }))
    expect(verificationResult(run)).toEqual({ testing: 'failed', finalApproval: 'stale' })
    expect(acceptanceGaps(run)).toEqual(['testing', 'finalApproval'])
    stage.history.push(makeExecution(3, { status: 'running' }))
    expect(verificationResult(run).testing).toBe('running')
    stage.history.at(-1)!.status = 'failed'
    expect(verificationResult(run).testing).toBe('inconclusive')
    stage.skip = { target: '@complete', at: run.updatedAt }
    expect(verificationResult(run).testing).toBe('skipped')
  })

  it('requires per-repository evidence, including when both targets started at the same SHA', () => {
    const run = completedRun()
    run.repositoryTargets = ['a', 'b'].map(sourcePath => ({ sourcePath, path: sourcePath, isolated: true, checkpointed: true, deliveryHead: 'A' }))
    const attempt = run.stages.testing!.history[0]!
    attempt.repositoryRevisions = { a: 'A' }
    expect(verificationResult(run).testing).toBe('inconclusive')
    attempt.repositoryRevisions.b = 'A'
    expect(verificationResult(run).testing).toBe('passed')
    run.repositoryTargets[1]!.deliveryHead = 'B'
    expect(verificationResult(run).testing).toBe('stale')
    run.repositoryTargets[1]!.deliveryRebase = { fromHead: 'A', toHead: 'B', contentChanged: true, requiresChecks: true, recordedAt: run.updatedAt, revalidatedAt: run.updatedAt }
    expect(verificationResult(run).testing).toBe('stale')
    run.stages.testing!.history.push({ ...attempt, attempt: 2, repositoryRevisions: { a: 'A', b: 'B' } })
    expect(verificationResult(run).testing).toBe('passed')
  })

  it('renders every label through the dictionary and keeps run data verbatim', () => {
    const summary = buildLocalizedSummary(completedRun(), t)
    expect(summary).toContain('# summary.title')
    expect(summary).toContain('verification.testing: verification.passed')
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

  it('escapes run-owned Markdown and newlines instead of changing the summary structure', () => {
    const run = completedRun()
    run.task = '# fake heading\n![image](https://example.com/image.png)'
    run.stages.testing!.history[0]!.output!.summary = '**bold**\n# fake stage heading'
    run.approvalHistory[0]!.feedback = '_approval_\n# fake feedback heading'
    const summary = buildLocalizedSummary(run, t)
    expect(summary).toContain('\\# fake heading')
    expect(summary).toContain('\\!\\[image\\]\\(https://example.com/image.png\\)')
    expect(summary).toContain('\\*\\*bold\\*\\* \\# fake stage heading')
    expect(summary).toContain('\\_approval\\_ \\# fake feedback heading')
    expect(summary).not.toContain('\n# fake heading')
    expect(summary).not.toContain('![image]')
  })

  it('lists missing acceptance evidence and pending isolated delivery', () => {
    const run = makeRun({ status: 'completed', currentStage: 'review', deliveryState: 'pending', repositoryTargets: [{ sourcePath: '/repo', path: '/tree', isolated: true }] })
    const summary = buildLocalizedSummary(run, t)
    expect(summary).toContain('summary.acceptance: summary.gap.testingcard.listSeparatorsummary.gap.finalApprovalcard.listSeparatorsummary.gap.deliverycard.listSeparatorsummary.gap.review')
  })

  it('preserves integration blockers in both the delivery and gap lines', () => {
    const run = completedRun()
    run.deliveryState = 'pending'
    run.repositoryTargets = [{ sourcePath: '/repo', path: '/tree', isolated: true }]
    run.integration = { status: 'conflict', action: 'rebase', attempt: 1, conflicts: [], fixAttempts: [] }
    expect(buildLocalizedSummary(run, t)).toContain('summary.acceptance: card.status.integrationConflict')
    expect(buildLocalizedSummary(run, t)).toContain('summary.deliveryState: card.status.integrationConflict')
    run.integration.status = 'fixing'
    expect(buildLocalizedSummary(run, t)).toContain('summary.deliveryState: card.status.integrating')
    run.integration.status = 'failed'
    expect(buildLocalizedSummary(run, t)).toContain('summary.deliveryState: card.status.integrationFailed')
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
