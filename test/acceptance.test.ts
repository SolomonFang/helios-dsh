import { describe, expect, it } from 'vitest'
import { stageOutputSchema, type RunSnapshot, type StageOutput } from '../src/domain.js'
import { acceptanceBaseline } from '../src/evidence.js'
import { validateEvidence } from '../src/runner.js'
import { makeExecution, makeRun } from './helpers.js'

function output(overrides: Record<string, unknown> = {}): StageOutput {
  return stageOutputSchema.parse({
    outcome: 'approved',
    summary: 'reviewed',
    artifact: '# review',
    ...overrides,
  })
}

function withRequirements(run: RunSnapshot): StageOutput {
  const requirements = output({
    outcome: 'completed',
    acceptanceCriteria: [
      { id: 'AC-001', text: 'login works', status: 'pending' },
      { id: 'AC-002', text: 'invalid credentials are rejected', status: 'pending' },
    ],
  })
  run.stages.requirements?.history.push(makeExecution(1, { output: requirements }))
  return requirements
}

function applicableCriteria(status: 'met' | 'pending' | 'not_applicable' | 'deferred' = 'met') {
  return withRequirements(makeRun()).acceptanceCriteria.map(criterion => ({
    ...criterion,
    status,
    evidence: [
      { kind: 'code', detail: 'implementation', reference: 'src/login.ts' },
      { kind: 'review', detail: 'reviewed diff', reference: 'src/login.ts' },
    ],
  }))
}

function failureOf(run: () => void): string {
  try {
    run()
    return ''
  } catch (caught) {
    return (caught as Error).message
  }
}

describe('acceptance evidence invariants', () => {
  it('requires completed requirements to define acceptance criteria', () => {
    const run = makeRun()
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({ outcome: 'completed' })))
      .toThrow(/without at least one acceptance criterion/)
  })

  it('does not allow an empty criterion set to vacuously pass review', () => {
    const run = makeRun()
    expect(() => validateEvidence(run, 'review', 'helios-review', output())).toThrow(/at least one met applicable/)
  })

  it('rejects dropped or added requirement criteria', () => {
    const run = makeRun()
    const baseline = withRequirements(run)
    expect(() => validateEvidence(run, 'design', 'helios-design', output({
      outcome: 'completed',
      acceptanceCriteria: baseline.acceptanceCriteria.slice(0, 1),
    }))).toThrow(/missing: AC-002/)
    expect(() => validateEvidence(run, 'design', 'helios-design', output({
      outcome: 'completed',
      acceptanceCriteria: [...baseline.acceptanceCriteria, { id: 'AC-003', text: 'new', status: 'pending' }],
    }))).toThrow(/unexpected: AC-003/)
  })

  it('restores the baseline text when a stage rewrites it', () => {
    const run = makeRun()
    const baseline = withRequirements(run)
    const design = output({
      outcome: 'completed',
      acceptanceCriteria: [{ ...baseline.acceptanceCriteria[0]!, text: '登录可用' }, baseline.acceptanceCriteria[1]],
    })
    expect(() => validateEvidence(run, 'design', 'helios-design', design)).not.toThrow()
    expect(design.acceptanceCriteria[0]!.text).toBe('login works')
  })

  it('shows the dropped criterion text in the missing list', () => {
    const run = makeRun()
    const baseline = withRequirements(run)
    const message = failureOf(() => validateEvidence(run, 'design', 'helios-design', output({
      outcome: 'completed',
      acceptanceCriteria: baseline.acceptanceCriteria.slice(0, 1),
    })))
    expect(message).toContain('missing: AC-002 (invalid credentials are rejected)')
  })

  it('reports the failure in Chinese for a Chinese run', () => {
    const run = makeRun()
    const baseline = withRequirements(run)
    const message = failureOf(() => validateEvidence(run, 'design', 'helios-design', output({
      outcome: 'completed',
      acceptanceCriteria: baseline.acceptanceCriteria.slice(0, 1),
    }), 'zh'))
    expect(message).toContain('验收标准必须沿用需求基线')
    expect(message).toContain('AC-002')
  })

  it('names the missing evidence kinds per criterion', () => {
    const run = makeRun()
    withRequirements(run)
    const criteria = applicableCriteria()
    criteria[0]!.evidence = criteria[0]!.evidence.filter(item => item.kind === 'code')
    const message = failureOf(() => validateEvidence(run, 'review', 'helios-review', output({ acceptanceCriteria: criteria })))
    expect(message).toContain('AC-001 (missing review)')
  })

  it('names the failed validation checks', () => {
    const run = makeRun()
    withRequirements(run)
    const criteria = applicableCriteria().map(criterion => ({
      ...criterion,
      evidence: [...criterion.evidence, { kind: 'test' as const, detail: 'ran', reference: 'pnpm test' }],
    }))
    const message = failureOf(() => validateEvidence(run, 'testing', 'helios-testing', output({
      outcome: 'passed',
      acceptanceCriteria: criteria,
      checks: [
        { name: 'unit', status: 'failed', command: 'pnpm test', output: '1 failed' },
        { name: 'lint', status: 'passed', command: 'pnpm lint' },
      ],
    })))
    expect(message).toContain('1 failed validation check')
    expect(message).toContain('unit')
  })

  it('requires every applicable criterion to be met with evidence', () => {
    const run = makeRun()
    withRequirements(run)
    const criteria = applicableCriteria()
    criteria[1]!.status = 'pending'
    expect(() => validateEvidence(run, 'review', 'helios-review', output({
      acceptanceCriteria: criteria,
    }))).toThrow(/every applicable acceptance criterion/)
  })

  it('accepts explicit not-applicable criteria only when another criterion is met', () => {
    const run = makeRun()
    withRequirements(run)
    const criteria = applicableCriteria()
    criteria[1]!.status = 'not_applicable'
    criteria[1]!.evidence = []
    expect(() => validateEvidence(run, 'review', 'helios-review', output({ acceptanceCriteria: criteria }))).not.toThrow()

    expect(() => validateEvidence(run, 'review', 'helios-review', output({
      acceptanceCriteria: applicableCriteria('not_applicable'),
    }))).toThrow(/at least one met applicable/)
  })

  it('accepts deferred criteria that still carry code and review evidence', () => {
    const run = makeRun()
    withRequirements(run)
    const criteria = applicableCriteria()
    criteria[1]!.status = 'deferred'
    expect(() => validateEvidence(run, 'review', 'helios-review', output({ acceptanceCriteria: criteria }))).not.toThrow()
  })

  it('still requires evidence kinds on a deferred criterion', () => {
    const run = makeRun()
    withRequirements(run)
    const criteria = applicableCriteria()
    criteria[1]!.status = 'deferred'
    criteria[1]!.evidence = criteria[1]!.evidence.filter(item => item.kind === 'code')
    expect(() => validateEvidence(run, 'review', 'helios-review', output({ acceptanceCriteria: criteria }))).toThrow(/AC-002 \(missing review\)/)
  })

  it('accepts deferred criteria on testing with code and test evidence', () => {
    const run = makeRun()
    withRequirements(run)
    const criteria = applicableCriteria().map(criterion => ({
      ...criterion,
      evidence: [...criterion.evidence, { kind: 'test' as const, detail: 'ran', reference: 'pnpm test' }],
    }))
    criteria[1]!.status = 'deferred'
    expect(() => validateEvidence(run, 'testing', 'helios-testing', output({
      outcome: 'passed',
      acceptanceCriteria: criteria,
      checks: [{ name: 'unit', status: 'passed', command: 'pnpm test' }],
    }))).not.toThrow()
  })

  it('re-attaches the baseline text when a later stage omits it', () => {
    const run = makeRun()
    withRequirements(run)
    const criteria = applicableCriteria().map(criterion => ({ ...criterion, text: '' }))
    const reviewed = output({ acceptanceCriteria: criteria })
    expect(() => validateEvidence(run, 'review', 'helios-review', reviewed)).not.toThrow()
    expect(reviewed.acceptanceCriteria.map(criterion => criterion.text))
      .toEqual(['login works', 'invalid credentials are rejected'])
  })

  it('discards Markdown markers and punctuation drift in the echoed text', () => {
    const run = makeRun()
    withRequirements(run)
    const criteria = applicableCriteria()
    criteria[0]!.text = '`login works`'
    criteria[1]!.text = 'invalid credentials / rejected'
    const reviewed = output({ acceptanceCriteria: criteria })
    expect(() => validateEvidence(run, 'review', 'helios-review', reviewed)).not.toThrow()
    expect(reviewed.acceptanceCriteria.map(criterion => criterion.text))
      .toEqual(['login works', 'invalid credentials are rejected'])
  })

  it('requires the requirements stage to supply every criterion text', () => {
    const run = makeRun()
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      outcome: 'completed',
      acceptanceCriteria: [{ id: 'AC-001', text: '', status: 'pending' }],
    }))).toThrow(/must provide the full text/)
  })

  it('uses the most recently executed requirements baseline in a custom workflow', () => {
    const run = makeRun()
    run.workflow.stages.refine = { ...run.workflow.stages.requirements!, agent: 'requirements' }
    run.stages.refine = { visits: 1, status: 'completed', history: [] }
    run.stages.requirements!.history.push(makeExecution(1, {
      endedAt: '2026-12-01T00:01:00.000Z',
      output: output({ outcome: 'completed', acceptanceCriteria: [{ id: 'AC-001', text: 'old baseline', status: 'pending' }] }),
    }))
    run.stages.refine.history.push(makeExecution(1, {
      endedAt: '2026-12-01T00:05:00.000Z',
      output: output({ outcome: 'completed', acceptanceCriteria: [{ id: 'AC-001', text: 'new baseline', status: 'pending' }] }),
    }))
    expect(acceptanceBaseline(run, 'design')?.acceptanceCriteria[0]?.text).toBe('new baseline')
  })
})
