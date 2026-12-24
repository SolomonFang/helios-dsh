import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { stageOutputSchema } from '../src/domain.js'
import { staleCodeEvidence } from '../src/evidence.js'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-evidence-'))
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src', 'login.ts'), 'export {}\n')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function output(criteria: Array<Record<string, unknown>>) {
  return stageOutputSchema.parse({
    outcome: 'completed',
    summary: 'done',
    artifact: '# done',
    acceptanceCriteria: criteria,
  })
}

const met = (evidence: Array<Record<string, unknown>>, status = 'met') => ({
  id: 'AC-001',
  text: 'login works',
  status,
  evidence,
})

describe('stale code evidence', () => {
  it('accepts a criterion whose cited file exists', () => {
    const findings = staleCodeEvidence(output([met([{ kind: 'code', detail: 'impl', reference: 'src/login.ts' }])]), root, 'zh')
    expect(findings).toEqual([])
  })

  it('reports a met criterion whose cited file is gone', () => {
    const findings = staleCodeEvidence(output([met([{ kind: 'code', detail: 'impl', reference: 'src/refactored-away.ts' }])]), root, 'zh')
    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('medium')
    expect(findings[0]?.message).toContain('AC-001')
    expect(findings[0]?.message).toContain('src/refactored-away.ts')
  })

  it('strips a line anchor before checking', () => {
    expect(staleCodeEvidence(output([met([{ kind: 'code', detail: 'impl', reference: 'src/login.ts:12' }])]), root)).toEqual([])
    expect(staleCodeEvidence(output([met([{ kind: 'code', detail: 'impl', reference: 'src/login.ts#L12' }])]), root)).toEqual([])
  })

  it('leaves interface names, symbols and prose alone', () => {
    const findings = staleCodeEvidence(output([met([
      { kind: 'code', detail: 'wired', reference: 'GET /api/v1/users' },
      { kind: 'code', detail: 'wired', reference: 'orderService.create' },
      { kind: 'code', detail: 'wired', reference: '../../outside.ts' },
      { kind: 'code', detail: 'wired', reference: '/abs/path/file.ts' },
    ])]), root)
    expect(findings).toEqual([])
  })

  it('ignores criteria that are not marked met', () => {
    const findings = staleCodeEvidence(output([met([{ kind: 'code', detail: 'impl', reference: 'src/gone.ts' }], 'pending')]), root)
    expect(findings).toEqual([])
  })

  it('ignores non-code evidence kinds', () => {
    const findings = staleCodeEvidence(output([met([{ kind: 'review', detail: 'checked', reference: 'src/gone.ts' }])]), root)
    expect(findings).toEqual([])
  })

  it('reports a missing path once even when several criteria cite it', () => {
    const criteria = [
      met([{ kind: 'code', detail: 'a', reference: 'src/gone.ts' }]),
      { ...met([{ kind: 'code', detail: 'b', reference: 'src/gone.ts' }]), id: 'AC-002' },
    ]
    const findings = staleCodeEvidence(output(criteria), root)
    expect(findings).toHaveLength(1)
  })

  it('bounds long stale references and excerpts to the persisted finding schema', () => {
    const reference = `src/${'a'.repeat(1900)}.ts`
    const criteria = [met([{ kind: 'code', detail: 'd'.repeat(2000), reference, repository: 'r'.repeat(1000) }])]
    const parsed = output(criteria)
    const findings = staleCodeEvidence(parsed, root)
    expect(findings).toHaveLength(1)
    expect(findings[0]?.file).toBe('acceptanceCriteria.AC-001')
    expect(findings[0]?.code.length).toBeLessThanOrEqual(4000)
    expect(() => stageOutputSchema.parse({ ...parsed, findings })).not.toThrow()
  })
})
