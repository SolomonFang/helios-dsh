import { describe, expect, it } from 'vitest'
import { stageOutputSchema, type RunSnapshot, type StageOutput } from '../src/domain.js'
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

function applicableCriteria(status: 'met' | 'pending' | 'not_applicable' = 'met') {
  return withRequirements(makeRun()).acceptanceCriteria.map(criterion => ({
    ...criterion,
    status,
    evidence: [
      { kind: 'code', detail: 'implementation', reference: 'src/login.ts' },
      { kind: 'review', detail: 'reviewed diff', reference: 'src/login.ts' },
    ],
  }))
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

  it('rejects dropped, added, or rewritten requirement criteria', () => {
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
    expect(() => validateEvidence(run, 'design', 'helios-design', output({
      outcome: 'completed',
      acceptanceCriteria: [{ ...baseline.acceptanceCriteria[0]!, text: 'rewritten' }, baseline.acceptanceCriteria[1]],
    }))).toThrow(/text must not change/)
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
})
