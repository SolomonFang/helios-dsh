import { describe, expect, it } from 'vitest'
import { approvalTokenFor, assertApprovalToken } from '../src/approval-token.js'
import { deliveryTokenFor } from '../src/delivery-confirmation.js'
import { changeListSchema } from '../src/domain.js'
import { cardRecordOf } from '../src/run-projection.js'
import { emptyUsage } from '../src/usage.js'
import { makeExecution, makeRun } from './helpers.js'

describe('approval version binding', () => {
  it('keeps rate receipts out of chat without changing approval or mutating the host execution', () => {
    const run = makeRun({ status: 'waiting_approval', currentStage: 'testing' })
    const latest = makeExecution(1, {
      output: { outcome: 'passed', summary: 'done', artifact: 'ok', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
      usage: { ...emptyUsage(), attempts: 1, measured: 1, activations: 1 },
      usageRoutes: [{ provider: 'private-provider', model: 'private-model', measured: 1, priced: 0,
        pricedInput: 0, pricedOutput: 0, pricedCacheRead: 0, pricedCacheWrite: 0 }],
    })
    run.stages.testing = { status: 'waiting_approval', visits: 1, history: [latest] }
    const card = cardRecordOf(run)
    expect(JSON.stringify(card)).not.toContain('private-provider')
    expect(card.stages.testing!.history[0]?.usage).toBeUndefined()
    expect(latest.usageRoutes).toHaveLength(1)
    expect(card.approvalToken).toBeTruthy()
    expect(card.approvalToken).toBe(approvalTokenFor(run))
  })

  it.each(['summary', 'artifact', 'findings', 'check', 'repository artifact', 'repository check'])('withholds the token when the current %s is clipped', field => {
    const run = makeRun({ status: 'waiting_approval', currentStage: 'testing', approvalToken: 'inherited' })
    const latest = makeExecution(2, {
      output: { outcome: 'passed', summary: 'done', artifact: 'ok', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
    })
    const output = { ...latest.output! }
    if (field === 'summary') output.summary = 's'.repeat(4001)
    else if (field === 'findings') output.findings = Array.from({ length: 51 }, () => ({ severity: 'high', message: 'risk' }))
    else if (field.endsWith('check')) output.checks = [{ name: 'unit', status: 'passed', output: 'x'.repeat(2001) }]
    else output.artifact = 'x'.repeat(8001)
    if (field.startsWith('repository')) {
      latest.repositoryExecutions = [{ output, sourcePath: '/repo', path: '/repo', isolated: false, status: 'completed', startedAt: latest.startedAt }]
    } else latest.output = output
    run.stages.testing = { status: 'waiting_approval', visits: 2, history: [latest] }
    expect(cardRecordOf(run).approvalToken).toBeUndefined()
    const next = makeExecution(3, { output: { ...output, summary: 'done', artifact: 'ok', findings: [], checks: [] } })
    run.stages.testing.history.push(next)
    expect(cardRecordOf(run).approvalToken).toBe(approvalTokenFor(run))
  })

  it('binds the full output before projection and invalidates changes beyond the card limit or in another repository', () => {
    const run = makeRun({ status: 'waiting_approval', currentStage: 'testing' })
    const latest = makeExecution(1, {
      output: { outcome: 'passed', summary: 'done', artifact: 'x'.repeat(9000), findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
      repositoryRevisions: { frontend: 'a', backend: 'b' },
    })
    run.stages.testing = { status: 'waiting_approval', visits: 1, history: [latest] }
    const card = cardRecordOf(run)
    expect(card.stages.testing!.history[0]!.output!.artifact).toContain('[truncated]')
    expect(card.approvalToken).toBeUndefined()
    const fullToken = approvalTokenFor(run)
    assertApprovalToken(run, fullToken)
    latest.output!.artifact += 'hidden change'
    expect(() => assertApprovalToken(run, fullToken)).toThrow(/STALE_APPROVAL/)
    const token = approvalTokenFor(run)
    latest.repositoryRevisions.backend = 'c'
    expect(() => assertApprovalToken(run, token)).toThrow(/STALE_APPROVAL/)
  })

  it('withholds delivery authorization when the replay card clips changed files', () => {
    const run = makeRun({ status: 'completed', deliveryState: 'pending' })
    run.changes = changeListSchema.parse({
      capturedAt: '2026-12-25T00:00:00.000Z',
      totalFiles: 51,
      sets: [{
        sourcePath: '/repo', path: '/worktree', isolated: true, base: 'HEAD', fileCount: 51,
        files: Array.from({ length: 51 }, (_, index) => ({ path: `src/file-${index}.ts`, changeType: 'modified' })),
      }],
    })
    const card = cardRecordOf(run)
    expect(card.changes?.sets[0]?.files).toHaveLength(50)
    expect(card.changes?.sets[0]?.fileCount).toBe(51)
    expect(card.deliveryToken).toBeUndefined()

    run.changes.sets[0]!.files.pop()
    run.changes.sets[0]!.fileCount = 50
    run.changes.totalFiles = 50
    const completeCard = cardRecordOf(run)
    expect(completeCard.changes?.sets[0]?.files).toHaveLength(50)
    expect(completeCard.deliveryToken).toBe(deliveryTokenFor(run))
  })

  it('withholds delivery authorization when integration or approval evidence is clipped', () => {
    const integrationRun = makeRun({ status: 'completed', deliveryState: 'pending' })
    integrationRun.integration = { status: 'failed', attempt: 1, conflicts: [], fixAttempts: [], rawOutput: 'x'.repeat(2001) }
    expect(cardRecordOf(integrationRun).deliveryToken).toBeUndefined()

    const approvalRun = makeRun({ status: 'completed', deliveryState: 'pending' })
    approvalRun.approvalHistory = [{
      stage: 'testing', attempt: 1, action: 'approved', target: '@complete', outcome: 'passed',
      feedback: 'x'.repeat(2001), repositoryRevisions: {}, decidedAt: approvalRun.createdAt,
    }]
    expect(cardRecordOf(approvalRun).deliveryToken).toBeUndefined()
  })

  it('keeps delivery authorization when integration, approval and stage evidence are complete', () => {
    const run = makeRun({ status: 'waiting_approval', currentStage: 'testing', deliveryState: 'pending' })
    run.integration = { status: 'succeeded', attempt: 1, conflicts: [], fixAttempts: [] }
    run.approvalHistory = [{
      stage: 'testing', attempt: 1, action: 'approved', target: '@complete', outcome: 'passed',
      feedback: 'reviewed', repositoryRevisions: {}, decidedAt: run.createdAt,
    }]
    run.stages.testing = {
      visits: 1,
      status: 'waiting_approval',
      history: [makeExecution(1, { output: { outcome: 'passed', summary: 'done', artifact: '# evidence', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] } })],
    }
    const card = cardRecordOf(run)
    expect(card.approvalToken).toBe(approvalTokenFor(run))
    expect(card.deliveryToken).toBe(deliveryTokenFor(run))
  })

  it('keeps short optional integration, discovery and specification projections', () => {
    const run = makeRun({ status: 'completed', deliveryState: 'pending' })
    run.integration = { status: 'succeeded', attempt: 1, conflicts: [], fixAttempts: [], message: 'integration note', rawOutput: 'integration output' }
    run.repositoryDiscovery = { roots: [], repositories: [], complete: true, warnings: ['scan warning'] }
    run.spec = {
      sources: [], content: 'PRD content', interfaceContent: 'interface content', metadata: {}, sections: [], blankSections: [], decisionTables: 0, findings: [], checkedAt: run.createdAt,
    }
    const card = cardRecordOf(run)
    expect(card.integration?.message).toBe('integration note')
    expect(card.integration?.rawOutput).toBe('integration output')
    expect(card.repositoryDiscovery?.warnings).toEqual(['scan warning'])
    expect(card.spec?.content).toBe('PRD content')
    expect(card.spec?.interfaceContent).toBe('interface content')
    expect(card.deliveryToken).toBe(deliveryTokenFor(run))
  })
})
