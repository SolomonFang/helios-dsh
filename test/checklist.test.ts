import { describe, expect, it } from 'vitest'
import { buildQualityChecklist, openChecklistIds, openChecklistItems } from '../src/checklist.js'
import { contractSchema } from '../src/domain.js'

const criteria = [
  { id: 'AC-001', text: '提交后展示成功提示' },
  { id: 'AC-002', text: '缺少必填项时禁止提交' },
]

const contract = contractSchema.parse({
  dimensions: [{ id: 'order-status', name: '订单状态', values: ['待支付', '已支付'] }],
  rows: [{ when: { 'order-status': '待支付' }, then: '展示去支付' }],
  undefinedCells: ['订单状态=已支付'],
})

describe('requirements quality checklist', () => {
  it('settles host items itself', () => {
    const items = buildQualityChecklist({ acceptanceCriteria: criteria })
    const hostItems = items.filter(item => item.owner === 'host')
    expect(hostItems.length).toBeGreaterThan(0)
    expect(hostItems.every(item => item.status === 'met')).toBe(true)
    // Every item the host cannot settle belongs to a reviewer.
    expect(items.some(item => item.owner === 'reviewer')).toBe(false)
  })

  it('opens a host item when criteria are missing or duplicated', () => {
    const items = buildQualityChecklist({ acceptanceCriteria: [{ id: 'AC-001', text: '' }, { id: 'AC-001', text: 'x' }] })
    const hostItems = items.filter(item => item.owner === 'host')
    expect(hostItems.every(item => item.status === 'open')).toBe(true)
    expect(openChecklistItems(items).length).toBe(hostItems.length)
  })

  it('treats undefined decision-table cells as reviewer assumptions', () => {
    const items = buildQualityChecklist({ acceptanceCriteria: criteria, contract, undefinedCombos: [{ 'order-status': '已支付' }] })
    const hostContract = items.find(item => item.source === 'contract' && item.owner === 'host')
    expect(hostContract?.status).toBe('open')
    const assumption = items.find(item => item.kind === 'assumption')
    expect(assumption?.owner).toBe('reviewer')
    expect(assumption?.question).toContain('order-status=已支付')
  })

  it('turns empty document sections into reviewer questions', () => {
    const items = buildQualityChecklist({
      acceptanceCriteria: criteria,
      spec: { blankSections: ['接口设计'], findings: [] },
    })
    const item = items.find(candidate => candidate.source === 'blank-section:接口设计')
    expect(item?.owner).toBe('reviewer')
    expect(item?.kind).toBe('completeness')
    expect(item?.status).toBe('open')
  })

  it('maps intake findings to conflicts or gaps and skips informational ones', () => {
    const items = buildQualityChecklist({
      acceptanceCriteria: criteria,
      spec: {
        blankSections: [],
        findings: [
          { code: 'spec.contradiction.meta', severity: 'warn', message: '元数据说影响老租户为否，正文却改老账本' },
          { code: 'spec.blank.section', severity: 'warn', message: '章节未填写' },
          { code: 'spec.info.note', severity: 'info', message: '仅提示' },
        ],
      },
    })
    const reviewer = items.filter(item => item.owner === 'reviewer')
    expect(reviewer.find(item => item.source === 'spec.contradiction.meta')?.kind).toBe('conflict')
    expect(reviewer.find(item => item.source === 'spec.blank.section')?.kind).toBe('completeness')
    expect(reviewer.some(item => item.source === 'spec.info.note')).toBe(false)
  })

  it('flags vague wording as an ambiguity question', () => {
    const items = buildQualityChecklist({ acceptanceCriteria: [{ id: 'AC-009', text: '页面性能良好，操作流畅' }] })
    const item = items.find(candidate => candidate.kind === 'ambiguity')
    expect(item?.source).toBe('AC-009')
    expect(item?.question).toContain('AC-009')
  })

  it('numbers items from CHK-001 and honours the limit', () => {
    const items = buildQualityChecklist({
      acceptanceCriteria: criteria,
      spec: { blankSections: ['a', 'b', 'c', 'd'], findings: [] },
      limit: 4,
    })
    expect(items).toHaveLength(4)
    expect(items.map(item => item.id)).toEqual(['CHK-001', 'CHK-002', 'CHK-003', 'CHK-004'])
  })

  it('keeps detectable defects ahead of reviewer questions when truncated', () => {
    const items = buildQualityChecklist({
      acceptanceCriteria: [{ id: 'AC-001', text: '' }],
      spec: { blankSections: ['接口设计', '埋点'], findings: [] },
      limit: 2,
    })
    expect(items.map(item => item.id)).toEqual(['CHK-001', 'CHK-002'])
    expect(items[0]?.owner).toBe('host')
  })

  it('reports the ids of open items for the approval record', () => {
    const items = buildQualityChecklist({
      acceptanceCriteria: [{ id: 'AC-001', text: '页面响应及时' }],
      spec: { blankSections: [], findings: [] },
    })
    expect(openChecklistIds(items)).toEqual(items.filter(item => item.status === 'open').map(item => item.id))
  })
})
