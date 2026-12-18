import type { Context } from '@deepseek-ai/cordis'

/**
 * Shared writing standard injected through DSH's global system-prompt layer.
 * It supplements project instructions loaded from AGENTS.md and never replaces
 * or suppresses them. Keep the wording verbatim: it is the product-level
 * Chinese style contract.
 */
export const CHINESE_WRITING_GUIDANCE = [
  '# 中文表述校准',
  '连续中文写成有谓语的句子，包括技术说明、评审发现和写给人看的摘要。这不是只对用户回复生效的风格要求。',
  '标识符、枚举值、标题、表格单元格和短语式注释保持短语，不要扩成定义句。',
  '不要把英文逐字换成汉字，也不要把术语排成没有谓语的名词串。',
  '反例：池别名绑定模型与固定推理强度。',
  '正例：模型池中的模型别名是模型与推理强度的固定组合。',
].join('\n')

/**
 * Register the shared Chinese writing standard on the root system-prompt scope.
 * DSH inherits global prompt sections into every child agent, including the
 * presets launched by Helios and any custom preset selected through YAML.
 */
export function registerChineseWritingGuidance(systemPrompt: Context['systemPrompt']): void {
  systemPrompt.section({
    name: 'helios:chinese-writing-guidance',
    order: 100,
    text: CHINESE_WRITING_GUIDANCE,
    interpolate: false,
  })
}
