import { assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { outputJsonSchema } from '../src/config.js'
import { REQUIRED_ENDS } from '../src/coverage.js'
import { parseOutput, parseOutputText } from '../src/stage-output.js'

const valid = () => ({ outcome: 'completed', summary: 'done', artifact: '# done' })

const dimension = (id: string) => ({ id, name: '订单状态', values: ['created', 'paid'] })

const contractOf = (...ids: string[]) => ({ ...valid(), contract: { dimensions: ids.map(dimension), rows: [] } })

const failure = (input: unknown, scope: Parameters<typeof parseOutput>[2] = {}): string => {
  try {
    parseOutput(input, ['completed'], scope)
    return ''
  } catch (caught) {
    return (caught as Error).message
  }
}

describe('stage output parsing', () => {
  it('accepts a minimal output and a valid contract', () => {
    expect(parseOutput(valid(), ['completed']).outcome).toBe('completed')
    expect(parseOutput(contractOf('order-status'), ['completed']).contract?.dimensions[0]?.id).toBe('order-status')
  })

  it('keeps exact finding excerpts and requires them for actionable findings', () => {
    const finding = { severity: 'high', message: 'division by zero', file: 'src/a.ts', line: 42, code: 'const ratio = total / count' }
    expect(parseOutput({ ...valid(), findings: [finding] }, ['completed']).findings[0]).toMatchObject(finding)
    expect(failure({ ...valid(), findings: [{ severity: 'high', message: 'division by zero' }] }))
      .toContain('findings.0.code: non-info findings must include an exact source')
    expect(failure({ ...valid(), findings: [{ severity: 'high', message: 'division by zero', code: 'total / count' }] }))
      .toContain('findings.0.file: non-info findings need a source file')
    expect(failure({ ...valid(), findings: [{ severity: 'high', message: 'division by zero', file: 'src/a.ts', code: 'total / count' }] }, { review: true }))
      .toContain('findings.0.line: review findings need the exact source line')
    expect(() => parseOutput({ ...valid(), findings: ['informational note'] }, ['completed'])).not.toThrow()
  })

  it('rejects an outcome the stage does not declare', () => {
    expect(() => parseOutput(valid(), ['needs_clarification'])).toThrow('Agent returned an invalid outcome: completed')
  })

  it('parses the final assistant text directly, through a fence, or with surrounding prose', () => {
    const value = { ...valid(), artifact: '# done\n\nExample: {"not": "the result"}' }
    const json = JSON.stringify(value)
    expect(parseOutputText(json, ['completed'])).toEqual(parseOutput(value, ['completed']))
    expect(parseOutputText(`\`\`\`json\n${json}\n\`\`\``, ['completed'])).toEqual(parseOutput(value, ['completed']))
    expect(parseOutputText(`提交结果如下：\n${json}\n请查收。`, ['completed'])).toEqual(parseOutput(value, ['completed']))
  })

  it('reports invalid JSON and empty replies from the final message', () => {
    expect(() => parseOutputText('', ['completed'])).toThrow('Agent returned no structured output.')
    expect(() => parseOutputText('{"outcome": "completed",', ['completed'])).toThrow('Agent returned invalid JSON')
    expect(() => parseOutputText('not json at all', ['completed'])).toThrow('Agent returned invalid JSON')
  })

  it('rejects a Chinese or mixed-case dimension id', () => {
    expect(failure(contractOf('订单状态'))).toContain('contract.dimensions.0.id')
    expect(failure(contractOf('OrderStatus'))).toContain('contract.dimensions.0.id')
  })

  it('reports every invalid field instead of only the first', () => {
    const message = failure(contractOf('订单状态', 'OrderStatus'))
    expect(message).toContain('contract.dimensions.0.id')
    expect(message).toContain('contract.dimensions.1.id')
    expect(message).toContain('Use lowercase letters, digits and hyphens')
  })

  it('explains that a slug is a machine key and the label belongs in name', () => {
    const message = failure(contractOf('订单状态'))
    expect(message).toContain('hint: dimension ids and coverage ends are machine keys')
    expect(message).toContain('name field')
  })

  it('pinpoints the union branch that failed', () => {
    const message = failure({ ...valid(), findings: [{ severity: 'blocker', message: 'bad' }] })
    expect(message).toContain('findings.0.severity')
    expect(message).toContain('critical')
  })

  it('does not add the slug hint to unrelated validation problems', () => {
    expect(failure({ ...valid(), findings: [{ severity: 'blocker', message: 'bad' }] })).not.toContain('hint:')
  })

  it('caps the reported issues and counts the remainder', () => {
    const findings = Array.from({ length: 12 }, () => ({ severity: 'blocker', message: 'bad' }))
    expect(failure({ ...valid(), findings })).toMatch(/…and \d+ more/)
  })

  it('rejects fields owned by another stage with an explicit message', () => {
    expect(() => parseOutput({ ...valid(), contract: { dimensions: [] } }, ['completed'], { contract: false }))
      .toThrow(/contract: only the requirements stage may return contract/)
    expect(() => parseOutput({ ...valid(), coverage: { cells: [] } }, ['completed'], { design: false }))
      .toThrow(/coverage: only the design stage/)
    expect(() => parseOutput({ ...valid(), interfaces: [] }, ['completed'], { design: false }))
      .toThrow(/interfaces: only the design stage/)
    expect(() => parseOutput({ ...valid(), tasks: [] }, ['completed'], { design: false }))
      .toThrow(/tasks: only the design stage/)
    expect(() => parseOutput({ ...valid(), gaps: [] }, ['completed'], { review: false }))
      .toThrow(/gaps: only a review stage/)
  })

  it('accepts a 2000-character evidence reference and explains overflow recovery', () => {
    const output = (reference: string) => ({ ...valid(), acceptanceCriteria: [{ id: 'AC-001', status: 'met', evidence: [{ kind: 'test', detail: 'checked', reference }] }] })
    expect(parseOutput(output('r'.repeat(2000)), ['completed']).acceptanceCriteria[0]?.evidence[0]?.reference).toHaveLength(2000)
    const message = failure(output('r'.repeat(2001)))
    expect(message).toContain('acceptanceCriteria.0.evidence.0.reference')
    expect(message).toContain('2000')
    expect(message).toContain('locator')
    expect(message).toContain('checks.output or artifact')
  })

  it('keeps evidence detail and check output bounded without silent truncation', () => {
    const detail = (length: number) => ({ ...valid(), acceptanceCriteria: [{ id: 'AC-001', status: 'met', evidence: [{ kind: 'test', detail: 'd'.repeat(length) }] }] })
    expect(parseOutput(detail(2000), ['completed']).acceptanceCriteria[0]?.evidence[0]?.detail).toHaveLength(2000)
    expect(failure(detail(2001))).toContain('acceptanceCriteria.0.evidence.0.detail')
    const output = (length: number) => ({ ...valid(), checks: [{ name: 'check', status: 'passed', output: 'o'.repeat(length) }] })
    expect(parseOutput(output(12000), ['completed']).checks[0]?.output).toHaveLength(12000)
    expect(failure(output(12001))).toContain('checks.0.output')
  })
})

describe('stage output schema hints', () => {
  const schema = outputJsonSchema(['completed'])
  // The enforced JSON schema subset has no `pattern`, so the rule lives in the
  // description the model reads while generating structured output.
  const at = (...path: string[]): Record<string, unknown> => path.reduce<Record<string, unknown>>(
    (node, key) => node[key] as Record<string, unknown>,
    schema as unknown as Record<string, unknown>,
  )

  it('states the slug rule on dimension ids', () => {
    expect(at('properties', 'contract', 'properties', 'dimensions', 'items', 'properties', 'id').description)
      .toMatch(/Lowercase ASCII slug.*order-status/)
  })

  it('lists every coverage end id', () => {
    const description = String(at('properties', 'coverage', 'properties', 'cells', 'items', 'properties', 'end').description)
    for (const end of REQUIRED_ENDS) expect(description).toContain(end)
    expect(description).toContain('Never use a translated label')
  })

  it('separates change targets from baseline repositories', () => {
    expect(at('properties', 'repositoryPaths').description).toMatch(/only change targets/i)
    expect(at('properties', 'repositoryExclusions').description).toMatch(/must not also appear in repositoryPaths/i)
  })

  it('requires explicit repository roles', () => {
    expect(at('properties', 'repositoryRoles', 'items', 'properties', 'role').enum)
      .toEqual(['change', 'baseline', 'excluded'])
    expect(String(at('properties', 'repositoryRoles').description))
      .toMatch(/change.*baseline.*excluded/)
  })

  it('requires structured cross-platform comparisons', () => {
    expect(String(at('properties', 'repositoryComparisons').description)).toMatch(/Cross-platform comparisons/)
    expect(Object.keys(at('properties', 'repositoryComparisons', 'items', 'properties')))
      .toEqual(['path', 'reference', 'detail'])
  })

  it('stays inside the harness JSON schema subset', () => {
    expect(() => assertSupportedJsonSchema(outputJsonSchema(['completed', 'needs_clarification']))).not.toThrow()
    expect(JSON.stringify(schema)).not.toContain('maxLength')
  })

  it('tells the model text budgets and locator/log separation through descriptions', () => {
    const evidence = at('properties', 'acceptanceCriteria', 'items', 'properties', 'evidence', 'items', 'properties')
    expect(String((evidence.detail as Record<string, unknown>).description)).toContain('2000')
    const reference = String((evidence.reference as Record<string, unknown>).description)
    expect(reference).toContain('2000')
    expect(reference).toMatch(/file path|test command|test artifact/)
    expect(reference).toMatch(/stdout, stderr|full log/)
    expect(String(at('properties', 'summary').description)).toContain('4000')
    expect(String(at('properties', 'artifact').description)).toContain('200000')
    expect(String(at('properties', 'checks', 'items', 'properties', 'output').description)).toContain('12000')
    expect(String(at('properties', 'findings', 'items', 'properties', 'code').description)).toContain('4000')
    expect(at('properties', 'findings', 'items', 'required')).toEqual(['severity', 'message'])
  })

  it('keeps the slug rule out of the unsupported pattern keyword', () => {
    expect(at('properties', 'contract', 'properties', 'dimensions', 'items', 'properties', 'id')).not.toHaveProperty('pattern')
  })

  it('exposes only the structured fields owned by the current stage', () => {
    const requirements = outputJsonSchema(['completed'], { contract: true, design: false })
    const design = outputJsonSchema(['completed'], { contract: false, design: true })
    const later = outputJsonSchema(['completed'], { contract: false, design: false })
    expect(Object.keys(requirements.properties ?? {})).toContain('contract')
    expect(Object.keys(requirements.properties ?? {})).not.toContain('coverage')
    expect(Object.keys(requirements.properties ?? {})).not.toContain('interfaces')
    expect(Object.keys(design.properties ?? {})).toContain('coverage')
    expect(Object.keys(design.properties ?? {})).toContain('interfaces')
    expect(Object.keys(design.properties ?? {})).not.toContain('contract')
    expect(Object.keys(later.properties ?? {})).not.toContain('contract')
    expect(Object.keys(later.properties ?? {})).not.toContain('coverage')
    expect(Object.keys(later.properties ?? {})).not.toContain('interfaces')
    expect(() => assertSupportedJsonSchema(later)).not.toThrow()
  })
})
