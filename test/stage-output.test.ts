import { assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { outputJsonSchema } from '../src/config.js'
import { REQUIRED_ENDS } from '../src/coverage.js'
import { parseOutput } from '../src/stage-output.js'

const valid = () => ({ outcome: 'completed', summary: 'done', artifact: '# done' })

const dimension = (id: string) => ({ id, name: '订单状态', values: ['created', 'paid'] })

const contractOf = (...ids: string[]) => ({ ...valid(), contract: { dimensions: ids.map(dimension), rows: [] } })

const failure = (input: unknown): string => {
  try {
    parseOutput(input, ['completed'])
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

  it('rejects an outcome the stage does not declare', () => {
    expect(() => parseOutput(valid(), ['needs_clarification'])).toThrow('Agent returned an invalid outcome: completed')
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
