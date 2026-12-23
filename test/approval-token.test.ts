import { describe, expect, it } from 'vitest'
import { approvalTokenFor, assertApprovalToken } from '../src/approval-token.js'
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
})
