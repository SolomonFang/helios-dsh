import { describe, expect, it } from 'vitest'
import { attentionKindOf, buildDeliverySummary, commandWithRunId, formatFinding, publicRun, renderRun, runCenterItem } from '../src/format.js'
import { detailAction } from '../src/client/delivery-overview.js'
import type { IntegrationState } from '../src/domain.js'
import { makeExecution, makeRun } from './helpers.js'

describe('commandWithRunId', () => {
  it('pins the run id on control commands', () => {
    expect(commandWithRunId('/helios approve looks good', 'run-1')).toBe('/helios approve --run run-1 looks good')
    expect(commandWithRunId('/helios cancel', 'run-1')).toBe('/helios cancel --run run-1')
    expect(commandWithRunId('/helios clarify {"CL-1":"default"}', 'run-1')).toBe('/helios clarify --run run-1 {"CL-1":"default"}')
    expect(commandWithRunId('/helios delete', 'run-1')).toBe('/helios delete --run run-1')
    expect(commandWithRunId('/helios resume', 'run-1')).toBe('/helios resume --run run-1')
    expect(commandWithRunId('/helios resume --allow-original block-1', 'run-1')).toBe('/helios resume --run run-1 --allow-original block-1')
    expect(commandWithRunId('/helios skip environment is broken', 'run-1')).toBe('/helios skip --run run-1 environment is broken')
  })

  it('leaves commands that already carry a run id alone', () => {
    expect(commandWithRunId('/helios approve --run run-2 ok', 'run-1')).toBe('/helios approve --run run-2 ok')
  })

  it('still pins the current run when feedback only mentions --run', () => {
    expect(commandWithRunId('/helios reject the --run flag is wrong', 'run-1'))
      .toBe('/helios reject --run run-1 the --run flag is wrong')
    expect(commandWithRunId('/helios approve --run', 'run-1'))
      .toBe('/helios approve --run run-1 --run')
    expect(commandWithRunId('/helios resume --allow-original block-1', 'run-1'))
      .toBe('/helios resume --run run-1 --allow-original block-1')
  })

  it('leaves non-control commands alone', () => {
    expect(commandWithRunId('/helios status', 'run-1')).toBe('/helios status')
    expect(commandWithRunId('/helios run fix the bug', 'run-1')).toBe('/helios run fix the bug')
  })

  it('pins the run id on the integration commands', () => {
    expect(commandWithRunId('/helios rebase', 'run-1')).toBe('/helios rebase --run run-1')
    expect(commandWithRunId('/helios rebase release', 'run-1')).toBe('/helios rebase --run run-1 release')
    expect(commandWithRunId('/helios merge', 'run-1')).toBe('/helios merge --run run-1')
    expect(commandWithRunId('/helios fix', 'run-1')).toBe('/helios fix --run run-1')
    expect(commandWithRunId('/helios abort', 'run-1')).toBe('/helios abort --run run-1')
    expect(commandWithRunId('/helios revalidate', 'run-1')).toBe('/helios revalidate --run run-1')
    expect(commandWithRunId('/helios branches', 'run-1')).toBe('/helios branches --run run-1')
    expect(commandWithRunId('/helios changes', 'run-1')).toBe('/helios changes --run run-1')
  })
})

describe('formatFinding', () => {
  it('includes the source location and a fenced excerpt for quick navigation', () => {
    expect(formatFinding({ severity: 'critical', message: 'zero divisor', file: 'src/a.ts', line: 42, code: 'return total / count' }))
      .toBe('[CRITICAL] zero divisor（src/a.ts:42）\n```\nreturn total / count\n```')
  })

  it('uses a longer fence when the quoted document contains Markdown fences', () => {
    const formatted = formatFinding({ severity: 'high', message: 'bad example', file: 'docs/spec.md', code: 'before\n```ts\nvalue\n```\nafter' })
    expect(formatted).toContain('\n````\nbefore\n```ts\nvalue\n```\nafter\n````')
  })
})

describe('verification reporting', () => {
  it('uses effective overrides and does not mistake design approval for final approval', () => {
    const run = makeRun({ mode: 'strict', status: 'completed' })
    run.workflow.stages.testing!.enabled = false
    run.workflow.stages.design!.approval = true
    run.approvalHistory.push({ stage: 'design', attempt: 1, action: 'approved', outcome: 'completed', target: 'development', repositoryRevisions: {}, decidedAt: run.updatedAt })
    expect(renderRun(run)).toContain('Verification plan: testing stage skipped, final human approval skipped')
    expect(buildDeliverySummary(run)).toContain('最终人工验收：已跳过')
    expect(buildDeliverySummary(run)).toContain('测试阶段：已跳过')
  })

  it('recognizes a custom test preset, conditional routes, and a final gate followed by a disabled stage', () => {
    const run = makeRun({ workflowId: 'custom' })
    const stages = run.workflow.stages
    stages.qa = { ...stages.testing!, agent: 'qa', on: { passed: 'cleanup', failed: 'development' } }
    run.agents.qa = run.agents.testing!
    stages.cleanup = { ...stages.development!, enabled: false, skipTo: '@complete' }
    stages.review!.on.approved = 'qa'
    stages.requirements!.on.completed = '@complete'
    stages.requirements!.on.needs_clarification = 'development'
    delete stages.testing
    expect(publicRun(run).verificationPlan).toEqual({ testing: 'conditional', finalApproval: 'conditional' })
    run.approvalHistory.push({ stage: 'qa', attempt: 1, action: 'approved', outcome: 'passed', target: 'cleanup', repositoryRevisions: {}, decidedAt: run.updatedAt })
    run.status = 'completed'
    expect(publicRun(run).verificationResult?.finalApproval).toBe('performed')
    expect(publicRun(run).verificationResult?.testing).toBe('not_run')
  })
})

describe('attentionKindOf', () => {
  it('classifies the states that need a human', () => {
    expect(attentionKindOf(makeRun({ status: 'waiting_approval' }))).toBe('approval')
    expect(attentionKindOf(makeRun({ status: 'completed', deliveryState: 'pending', repositoryTargets: [{ sourcePath: '/repo', path: '/tree', isolated: true }] }))).toBe('apply')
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

describe('delivery guidance', () => {
  function delivery(integration: Partial<IntegrationState>) {
    return makeRun({ status: 'completed', deliveryState: 'pending', repositoryTargets: [{ sourcePath: '/repo', path: '/tree', isolated: true }],
      integration: { status: 'idle', action: 'rebase', attempt: 1, conflicts: [], fixAttempts: [], ...integration } })
  }

  it('only suggests available conflict actions, pinned to this run', () => {
    const run = delivery({ status: 'conflict' })
    expect(runCenterItem(run)).toMatchObject({ attentionKind: 'recover', integrationStatus: 'conflict' })
    expect(detailAction(run)).toBe('card.inspectBlock')
    expect(renderRun(run)).toContain(`/helios fix --run ${run.id}`)
    run.integration!.fixAttempts = Array.from({ length: 3 }, () => ({ status: 'failed', startedAt: run.updatedAt }))
    expect(renderRun(run).match(/\/helios \w+/g)).toEqual(['/helios abort'])
    expect(buildDeliverySummary(run, 'en')).toContain('delivery blocked')
  })

  it('separates retryable failure from incomplete rollback', () => {
    const run = delivery({ status: 'failed', action: 'merge' })
    expect(attentionKindOf(run)).toBe('recover')
    expect(detailAction(run)).toBe('card.inspectBlock')
    expect(renderRun(run).match(/\/helios \w+/g)).toEqual(['/helios merge', '/helios abort'])
    run.integration!.rollback = { attempted: true, complete: false, errors: ['stopped'] }
    expect(renderRun(run).match(/\/helios \w+/g)).toEqual(['/helios abort'])
  })

  it.each(['rebasing', 'merging', 'fixing'] as const)('reports %s as active rather than actionable', status => {
    const run = delivery({ status })
    expect(attentionKindOf(run)).toBeUndefined()
    expect(detailAction(run)).toBe('card.inspect')
    expect(renderRun(run).match(/\/helios \w+/g)).toEqual(['/helios status'])
  })

  it('never suggests application for missing evidence or missing isolation', () => {
    const run = delivery({})
    run.repositoryTargets[0]!.checkpointed = true
    expect(attentionKindOf(run)).toBe('verify')
    expect(renderRun(run).match(/\/helios \w+/g)).toEqual(['/helios revalidate', '/helios discard'])
    run.repositoryTargets = []
    expect(attentionKindOf(run)).toBe('recover')
    expect(renderRun(run).match(/\/helios \w+/g)).toEqual(['/helios summary'])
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
