import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { CHINESE_WRITING_GUIDANCE, registerChineseWritingGuidance } from '../src/guidance.js'

describe('global Chinese writing guidance', () => {
  it('keeps the complete calibration text unchanged', () => {
    expect(CHINESE_WRITING_GUIDANCE).toBe([
      '# 中文表述校准',
      '本节适用于一切使用中文的内容，包括技术文档、翻译、代码注释、与用户沟通，以及主智能体与子智能体之间的信息传递。不要只把它当作面向用户的回复风格要求。',
      '- 使用现代中文技术文档的自然句法，避免名词堆叠、英文式压缩句、生硬并列和翻译腔。',
      '- 技术句子应具备明确的主语、谓语和对象，不要为了简短而省略关键动词或逻辑关系。',
      '- 不要把英文句子逐字换成汉字；应按中文习惯调整语序、句式与衔接。',
      '- 写入文件或发送消息前做一次回读：检查是否出现没有谓语的名词串、是否为了简洁堆叠术语，以及是否像中文产品文档而非配置项或翻译稿。',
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
