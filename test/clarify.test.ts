import { describe, expect, it } from 'vitest'
import { clarificationValue, renderClarificationRecord, withClarificationRecord } from '../src/clarify.js'
import { clarificationSchema } from '../src/domain.js'

const answered = clarificationSchema.parse({
  id: 'CL-001',
  question: '当「订单状态=已支付」时，期望的展示或行为是什么？',
  options: ['展示已支付', '维持现状'],
  default: '展示已支付',
  status: 'answered',
  answer: '维持现状',
})

const assumed = clarificationSchema.parse({
  id: 'CL-002',
  question: '当「渠道=线下」时，期望的展示或行为是什么？',
  options: ['展示线下'],
  default: '展示线下',
})

describe('clarification value', () => {
  it('prefers the answer over the default', () => {
    expect(clarificationValue(answered)).toBe('维持现状')
    expect(clarificationValue(assumed)).toBe('展示线下')
  })
})

describe('clarification record', () => {
  it('renders nothing when there is nothing to record', () => {
    expect(renderClarificationRecord({ items: [] }, 'zh')).toBe('')
    expect(renderClarificationRecord({ items: [], feedback: '   ' }, 'zh')).toBe('')
  })

  it('separates a human decision from a proposed default', () => {
    const section = renderClarificationRecord({ items: [answered, assumed] }, 'zh')
    expect(section).toContain('## 澄清记录')
    expect(section).toContain('人的决定：维持现状')
    expect(section).toContain('建议默认：展示线下')
    // A question nobody answered must never be presented as a decision.
    expect(section).not.toContain('人的决定：展示线下')
  })

  it('keeps a free-text answer verbatim when it resumed a paused stage', () => {
    const section = renderClarificationRecord({ items: [assumed], feedback: '已支付后展示「已支付」，其余维持现状' }, 'zh')
    expect(section).toContain('建议默认：展示线下')
    expect(section).toContain('人的答复（原文）：')
    expect(section).toContain('已支付后展示「已支付」')
  })

  it('records a free-text answer even when there are no open questions', () => {
    const section = renderClarificationRecord({ items: [], feedback: '按新口径调整范围' }, 'zh')
    expect(section).toContain('## 澄清记录')
    expect(section).toContain('按新口径调整范围')
  })

  it('does not repeat the answer when every question was settled structurally', () => {
    const section = renderClarificationRecord({ items: [answered], feedback: '澄清选择：\nCL-001: 维持现状' }, 'zh')
    expect(section).toContain('人的决定：维持现状')
    expect(section).not.toContain('人的答复（原文）')
  })

  it('renders English headings for an English run', () => {
    const section = renderClarificationRecord({ items: [answered] }, 'en')
    expect(section).toContain('## Clarification record')
    expect(section).toContain('Human decision: 维持现状')
  })
})

describe('clarification record on an artifact', () => {
  it('appends the record to the artifact', () => {
    const artifact = withClarificationRecord('# 需求分析\n\n范围说明', { items: [answered] }, 'zh')
    expect(artifact.startsWith('# 需求分析')).toBe(true)
    expect(artifact).toContain('## 澄清记录')
    expect(artifact).toContain('人的决定：维持现状')
  })

  it('does not append twice', () => {
    const once = withClarificationRecord('# 需求', { items: [answered] }, 'zh')
    expect(withClarificationRecord(once, { items: [answered] }, 'zh')).toBe(once)
  })

  it('leaves a record the agent already wrote alone', () => {
    const artifact = '# 需求\n\n## 澄清记录\n\n- CL-001: 已支付后维持现状'
    expect(withClarificationRecord(artifact, { items: [answered] }, 'zh')).toBe(artifact)
  })

  it('handles an empty artifact', () => {
    expect(withClarificationRecord('', { items: [answered] }, 'zh').startsWith('## 澄清记录')).toBe(true)
  })

  it('keeps the artifact unchanged when there is nothing to record', () => {
    expect(withClarificationRecord('# 需求', { items: [] }, 'zh')).toBe('# 需求')
  })
})
