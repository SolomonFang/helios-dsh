import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { currentPreset, sessionCwd } from './runner.js'

export const CHINESE_WRITING_GUIDANCE = [
  '# 中文表述校准',
  '连续中文写成有谓语的句子，包括技术说明、评审发现和写给人看的摘要。这不是只对用户回复生效的风格要求。',
  '标识符、枚举值、标题、表格单元格和短语式注释保持短语，不要扩成定义句。',
  '不要把英文逐字换成汉字，也不要把术语排成没有谓语的名词串。',
  '反例：池别名绑定模型与固定推理强度。',
  '正例：模型池中的模型别名是模型与推理强度的固定组合。',
].join('\n')

function isHeliosAgent(ctx: Context, agent: Agent): boolean {
  const preset = currentPreset(ctx, agent)
  return preset === 'helios' || (preset?.startsWith('helios-') ?? false)
}

function inHeliosWorktree(cwd: string | undefined): boolean {
  if (!cwd) return false
  const root = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'helios-worktrees')
  return cwd === root || cwd.startsWith(`${root}${sep}`)
}

/**
 * Register the Chinese writing standard only for Helios root sessions, Helios
 * child agents (including custom presets) and sessions inside Helios worktrees.
 * Empty text is never admitted by DSH system-prompt for a new section.
 */
export function registerChineseWritingGuidance(ctx: Context): void {
  ctx.systemPrompt.section({
    name: 'helios:chinese-writing-guidance',
    order: 100,
    interpolate: false,
    text: context => {
      const sessionId = context.session?.id
      if (!sessionId) return ''
      const agent = ctx.agents.get(sessionId)
      if (!agent) return ''
      if (isHeliosAgent(ctx, agent)) return CHINESE_WRITING_GUIDANCE
      try {
        if (isHeliosAgent(ctx, ctx.subagents.rootOf(agent))) return CHINESE_WRITING_GUIDANCE
      } catch {
        // Detached or non-child session: fall through to worktree check.
      }
      return inHeliosWorktree(sessionCwd(ctx, agent)) ? CHINESE_WRITING_GUIDANCE : ''
    },
  })
}
