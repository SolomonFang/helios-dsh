import { describe, expect, it } from 'vitest'
import { checkDesignConsistency, containsIdentifier } from '../src/consistency.js'
import { contractSchema } from '../src/domain.js'

const artifact = (body: string) => body.padEnd(400, '。')

const criteria = [
  { id: 'AC-001', text: '登录成功跳转到首页' },
  { id: 'AC-002', text: '密码错误时提示失败' },
]

describe('design consistency', () => {
  it('accepts a design that cites every acceptance criterion', () => {
    const findings = checkDesignConsistency({
      acceptanceCriteria: criteria,
      artifact: artifact('# 设计\n## 8. 验收标准逐条落地\n- AC-001: 在 src/login.ts 实现跳转\n- AC-002: 在 src/login.ts 返回错误码'),
    })
    expect(findings.filter(finding => finding.severity === 'high')).toEqual([])
  })

  it('names the criteria the design never mentions', () => {
    const findings = checkDesignConsistency({
      acceptanceCriteria: criteria,
      artifact: artifact('# 设计\n## 8. 验收标准逐条落地\n- AC-001: 在 src/login.ts 实现跳转'),
    })
    const missing = findings.find(finding => finding.severity === 'high')
    expect(missing?.message).toContain('AC-002')
    expect(missing?.message).not.toContain('AC-001')
  })

  it('matches ids on token boundaries so AC-1 does not satisfy AC-10', () => {
    const findings = checkDesignConsistency({
      acceptanceCriteria: [{ id: 'AC-1', text: 'x' }, { id: 'AC-10', text: 'y' }],
      artifact: artifact('设计只提到 AC-10 的实现位置'),
    })
    const missing = findings.find(finding => finding.severity === 'high')
    expect(missing?.message).toContain('AC-1')
    expect(containsIdentifier('AC-10 实现', 'AC-1')).toBe(false)
    expect(containsIdentifier('AC-1 实现', 'AC-1')).toBe(true)
  })

  it('flags duplicate criterion ids', () => {
    const findings = checkDesignConsistency({
      acceptanceCriteria: [{ id: 'AC-001', text: 'a' }, { id: 'AC-001', text: 'b' }],
      artifact: artifact('AC-001 已实现'),
    })
    expect(findings.some(finding => finding.message.includes('重复'))).toBe(true)
  })

  it('treats a missing baseline as a finding of its own', () => {
    const findings = checkDesignConsistency({ acceptanceCriteria: [], artifact: artifact('设计没有任何验收标准可对照') })
    expect(findings[0]?.severity).toBe('high')
    expect(findings[0]?.message).toContain('验收标准')
  })

  it('short-circuits on an empty or stub artifact', () => {
    const findings = checkDesignConsistency({ acceptanceCriteria: criteria, artifact: '  ' })
    expect(findings).toHaveLength(1)
    expect(findings[0]?.message).toContain('过短')
  })

  it('accepts a contract dimension referenced by its display name', () => {
    const contract = contractSchema.parse({
      dimensions: [{ id: 'order-status', name: '订单状态', values: ['待支付', '已支付'] }],
      rows: [],
    })
    const findings = checkDesignConsistency({
      acceptanceCriteria: criteria,
      contract,
      artifact: artifact('# 设计\nAC-001 AC-002\n订单状态 维度按状态机实现'),
    })
    expect(findings.some(finding => finding.message.includes('order-status'))).toBe(false)
  })

  it('reports a contract dimension that the design ignores', () => {
    const contract = contractSchema.parse({
      dimensions: [{ id: 'order-status', name: '订单状态', values: ['待支付', '已支付'] }],
      rows: [],
    })
    const findings = checkDesignConsistency({
      acceptanceCriteria: criteria,
      contract,
      artifact: artifact('# 设计\nAC-001 AC-002\n只讲了支付渠道，没有提状态'),
    })
    const finding = findings.find(candidate => candidate.message.includes('order-status'))
    expect(finding?.severity).toBe('medium')
  })

  it('reports undefined decision-table combinations as an assumption risk', () => {
    const contract = contractSchema.parse({
      dimensions: [{ id: 'order-status', name: '订单状态', values: ['待支付', '已支付'] }],
      rows: [],
      undefinedCells: ['订单状态=已支付'],
    })
    const findings = checkDesignConsistency({
      acceptanceCriteria: criteria,
      contract,
      artifact: artifact('# 设计\nAC-001 AC-002\n订单状态 已全部覆盖'),
    })
    expect(findings.some(finding => finding.message.includes('未定义组合'))).toBe(true)
  })
})
