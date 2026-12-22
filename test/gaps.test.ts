import { describe, expect, it } from 'vitest'
import { coverageSchema, gapDraftSchema } from '../src/domain.js'
import { buildGapLedger, summariseGaps } from '../src/gaps.js'

const draft = (overrides: Record<string, unknown> = {}) => gapDraftSchema.parse({
  kind: 'missing',
  source: 'AC-001',
  detail: '登录失败时没有提示',
  ...overrides,
})

const criteria = [{ id: 'AC-001' }, { id: 'AC-002' }]
const tasks = [
  { id: 'T001', title: '实现登录', detail: '', acceptance: ['AC-001'], ends: [], dependsOn: [] },
  { id: 'T002', title: '错误提示', detail: '', acceptance: ['AC-002'], ends: [], dependsOn: [] },
]
const coverage = coverageSchema.parse({
  cells: [{ end: 'service', decision: 'change', reason: '新增接口' }],
})

describe('gap ledger', () => {
  it('accepts references to a criterion, a task, an end and an artifact section', () => {
    const ledger = buildGapLedger({
      drafts: [
        draft(),
        draft({ source: 'T002', kind: 'partial', detail: '只写了提示文案，没有覆盖网络错误' }),
        draft({ source: 'coverage:service', kind: 'unrequested' , detail: '改了矩阵外的一个接口' }),
        draft({ source: 'plan:数据流', kind: 'contradicts', detail: '与设计的同步调用约定相反' }),
      ],
      round: 2,
      acceptanceCriteria: criteria,
      tasks,
      coverage,
    })
    expect(ledger.findings).toEqual([])
    expect(ledger.gaps.map(gap => gap.source)).toEqual(['AC-001', 'T002', 'coverage:service', 'plan:数据流'])
    expect(ledger.gaps.every(gap => gap.round === 2)).toBe(true)
    expect(ledger.gaps.map(gap => gap.id)).toEqual(['GAP-001', 'GAP-002', 'GAP-003', 'GAP-004'])
  })

  it('drops references that point at nothing and says why', () => {
    const ledger = buildGapLedger({
      drafts: [
        draft({ source: 'AC-999' }),
        draft({ source: 'T999' }),
        draft({ source: 'coverage:frontend' }),
        draft({ source: '随便写的' }),
      ],
      round: 1,
      acceptanceCriteria: criteria,
      tasks,
      coverage,
    })
    expect(ledger.gaps).toEqual([])
    expect(ledger.findings).toHaveLength(4)
    expect(ledger.findings[0]?.message).toContain('AC-999')
    expect(ledger.findings[3]?.message).toContain('无法识别')
  })

  it('rejects an artifact reference that names no section or object', () => {
    const ledger = buildGapLedger({
      drafts: [draft({ source: 'spec:' })],
      round: 1,
      acceptanceCriteria: criteria,
      tasks,
    })
    expect(ledger.gaps).toEqual([])
    expect(ledger.findings[0]?.message).toContain('缺少章节')
  })

  it('deduplicates identical entries', () => {
    const ledger = buildGapLedger({
      drafts: [draft(), draft()],
      round: 1,
      acceptanceCriteria: criteria,
      tasks,
    })
    expect(ledger.gaps).toHaveLength(1)
  })

  it('orders the most severe gaps first', () => {
    const ledger = buildGapLedger({
      drafts: [
        draft({ severity: 'low', detail: 'low' }),
        draft({ severity: 'critical', detail: 'critical' }),
        draft({ severity: 'medium', detail: 'medium' }),
      ],
      round: 1,
      acceptanceCriteria: criteria,
      tasks,
    })
    expect(ledger.gaps.map(gap => gap.detail)).toEqual(['critical', 'medium', 'low'])
    expect(ledger.gaps[0]?.id).toBe('GAP-001')
  })

  it('caps the ledger and reports the overflow', () => {
    const drafts = Array.from({ length: 35 }, (_, index) => draft({ detail: `gap ${index}` }))
    const ledger = buildGapLedger({ drafts, round: 1, acceptanceCriteria: criteria, tasks })
    expect(ledger.gaps).toHaveLength(30)
    expect(ledger.findings.some(finding => finding.message.includes('30'))).toBe(true)
  })

  it('keeps ids stable for unresolved gaps and never recycles resolved ids', () => {
    const previous = buildGapLedger({
      drafts: [draft(), draft({ source: 'AC-002', detail: 'second issue' })],
      round: 1,
      acceptanceCriteria: criteria,
      tasks,
    }).gaps
    const next = buildGapLedger({
      drafts: [draft(), draft({ source: 'T002', detail: 'new issue' })],
      previousGaps: previous,
      round: 2,
      acceptanceCriteria: criteria,
      tasks,
    })
    expect(next.gaps.find(gap => gap.detail === '登录失败时没有提示')?.id).toBe(previous[0]?.id)
    expect(next.gaps.find(gap => gap.detail === 'new issue')?.id).toBe('GAP-003')
  })

  it('summarises the latest round by kind', () => {
    const ledger = buildGapLedger({
      drafts: [draft(), draft({ kind: 'partial', detail: 'x' }), draft({ kind: 'partial', detail: 'y' })],
      round: 3,
      acceptanceCriteria: criteria,
      tasks,
    })
    expect(summariseGaps(ledger.gaps, 'zh')).toContain('最近一轮缺口 3 条')
    expect(summariseGaps(ledger.gaps, 'zh')).toContain('partial 2')
    expect(summariseGaps([], 'zh')).toBeUndefined()
  })
})
