import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { CHINESE_WRITING_GUIDANCE, registerChineseWritingGuidance } from '../src/guidance.js'

describe('global Chinese writing guidance', () => {
  it('keeps the complete calibration text unchanged', () => {
    expect(CHINESE_WRITING_GUIDANCE).toBe([
      '# 中文表述校准',
      '连续中文写成有谓语的句子，包括技术说明、评审发现和写给人看的摘要。这不是只对用户回复生效的风格要求。',
      '标识符、枚举值、标题、表格单元格和短语式注释保持短语，不要扩成定义句。',
      '不要把英文逐字换成汉字，也不要把术语排成没有谓语的名词串。',
      '反例：池别名绑定模型与固定推理强度。',
      '正例：模型池中的模型别名是模型与推理强度的固定组合。',
    ].join('\n'))
  })

  it('registers one literal global system-prompt section', () => {
    const calls: unknown[] = []
    const systemPrompt = {
      section(options: unknown) {
        calls.push(options)
        return () => {}
      },
    } as unknown as Context['systemPrompt']
    registerChineseWritingGuidance(systemPrompt)
    expect(calls).toEqual([{
      name: 'helios:chinese-writing-guidance',
      order: 100,
      text: CHINESE_WRITING_GUIDANCE,
      interpolate: false,
    }])
  })
})
