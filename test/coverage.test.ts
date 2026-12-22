import { describe, expect, it } from 'vitest'
import { aggregateRepositoryOutputs } from '../src/aggregate.js'
import { END_LABELS, REQUIRED_ENDS, endLabel, evaluateCoverage, repositoryCoverageGaps } from '../src/coverage.js'
import { coverageSchema, stageOutputSchema } from '../src/domain.js'

const cell = (end: string, decision: 'change' | 'no-change' | 'not-applicable' = 'no-change', reason = '不涉及') => ({ end, decision, reason })
const complete = () => coverageSchema.parse({ cells: REQUIRED_ENDS.map(end => cell(end, end === 'frontend' ? 'change' : 'no-change')) })

describe('coverage evaluation', () => {
  it('accepts a complete matrix and counts decisions', () => {
    const result = evaluateCoverage(complete())
    expect(result.missing).toEqual([])
    expect(result.counts.change).toBe(1)
    expect(result.counts['no-change']).toBe(REQUIRED_ENDS.length - 1)
  })

  it('names every missing required end', () => {
    const coverage = coverageSchema.parse({ cells: [cell('entry'), cell('frontend')] })
    const result = evaluateCoverage(coverage)
    expect(result.missing).toEqual(REQUIRED_ENDS.filter(end => end !== 'entry' && end !== 'frontend'))
    expect(result.findings[0]?.severity).toBe('high')
    expect(result.findings[0]?.message).toContain('缺少必需的端')
  })


  it('treats the same end in different repositories as separate cells', () => {
    const coverage = coverageSchema.parse({
      cells: [
        { end: 'frontend', decision: 'change', reason: 'a', repository: '/repo/a' },
        { end: 'frontend', decision: 'no-change', reason: 'b', repository: '/repo/b' },
      ],
    })
    const result = evaluateCoverage(coverage)
    expect(result.findings.some(finding => finding.message.includes('重复'))).toBe(false)
    expect(result.counts.change).toBe(1)
    expect(result.counts['no-change']).toBe(1)
  })

  it('flags duplicates and unknown ends', () => {
    const coverage = coverageSchema.parse({ cells: [...complete().cells, cell('entry'), cell('custom-end')] })
    const result = evaluateCoverage(coverage)
    expect(result.findings.some(finding => finding.message.includes('重复声明'))).toBe(true)
    expect(result.findings.some(finding => finding.message.includes('未知端'))).toBe(true)
  })

  it('labels ends in both languages', () => {
    expect(endLabel('frontend', 'zh')).toBe('前端页面')
    expect(endLabel('frontend', 'en')).toBe('frontend')
    expect(endLabel('unknown', 'zh')).toBe('unknown')
    expect(Object.keys(END_LABELS)).toEqual([...REQUIRED_ENDS])
  })

  it('is part of the stage output schema', () => {
    const parsed = stageOutputSchema.parse({
      outcome: 'completed',
      summary: 'done',
      artifact: '# done',
      coverage: complete(),
    })
    expect(parsed.coverage?.cells).toHaveLength(REQUIRED_ENDS.length)
  })
})

describe('coverage aggregation', () => {
  it('reports required ends missing from one repository even when another covers them', () => {
    const full = { sourcePath: '/front', output: { coverage: complete() } }
    const partial = { sourcePath: '/back', output: { coverage: coverageSchema.parse({ cells: [cell('service')] }) } }
    expect(repositoryCoverageGaps([full, partial])).toEqual([{
      sourcePath: '/back',
      missing: REQUIRED_ENDS.filter(end => end !== 'service'),
    }])
  })

  it('tags cells with their repository and dedupes per repository', () => {
    const execution = (sourcePath: string, coverage: ReturnType<typeof complete>) => ({
      sourcePath,
      path: sourcePath,
      isolated: false,
      status: 'completed' as const,
      startedAt: '2026-12-01T00:00:00.000Z',
      output: {
        outcome: 'completed',
        summary: sourcePath,
        artifact: sourcePath,
        findings: [],
        checks: [],
        repositoryPaths: [],
        acceptanceCriteria: [],
        coverage,
      },
    })
    const front = coverageSchema.parse({ cells: [cell('frontend', 'change', '页面改造')] })
    const back = coverageSchema.parse({ cells: [cell('service', 'change', '接口改造')] })
    const merged = aggregateRepositoryOutputs([execution('/front', front), execution('/back', back)])
    expect(merged.output.coverage?.cells).toEqual([
      { ...cell('frontend', 'change', '页面改造'), repository: '/front' },
      { ...cell('service', 'change', '接口改造'), repository: '/back' },
    ])
    const duplicated = aggregateRepositoryOutputs([execution('/front', front), execution('/front', front)])
    expect(duplicated.warnings.some(warning => warning.includes('重复声明'))).toBe(true)
  })
})
