import { describe, expect, it } from 'vitest'
import type { RepositoryTarget } from '../src/domain.js'
import { buildStagePrompt } from '../src/prompt.js'
import { DEFAULT_AGENT_INSTRUCTIONS } from '../src/prompt-presets.js'
import { stageOutputSchema } from '../src/domain.js'
import { makeExecution, makeRun } from './helpers.js'

const artifactStages = ['requirements', 'design', 'development', 'review', 'testing'] as const

describe('built-in stage prompt presets', () => {
  it('give every artifact stage a role, ordered steps, a document outline and a checklist', () => {
    for (const language of ['zh', 'en'] as const) {
      for (const stage of artifactStages) {
        const text = DEFAULT_AGENT_INSTRUCTIONS[language][stage]
        expect(text).toContain(language === 'zh' ? '## 工作步骤' : '## Working steps')
        expect(text).toContain(language === 'zh' ? '## 产物结构' : '## Artifact structure')
        expect(text).toContain(language === 'zh' ? '## 交付前自检' : '## Pre-submission checklist')
        expect(text.length).toBeGreaterThan(800)
      }
      const conflictFix = DEFAULT_AGENT_INSTRUCTIONS[language].conflictFix
      expect(conflictFix).toContain(language === 'zh' ? '## 工作步骤' : '## Working steps')
      expect(conflictFix).toContain(language === 'zh' ? '## 输出格式' : '## Output format')
      expect(conflictFix).toContain(language === 'zh' ? '## 边界与禁止事项' : '## Boundaries and prohibitions')
    }
  })

  it('keep machine-checked fields and boundaries explicit in every stage', () => {
    const zh = DEFAULT_AGENT_INSTRUCTIONS.zh
    for (const field of ['repositoryPaths', 'repositoryExclusions', 'repositoryRoles', 'repositoryComparisons', 'acceptanceCriteria', 'contract', 'needs_clarification', 'pending']) {
      expect(zh.requirements).toContain(field)
    }
    for (const term of ['coverage.cells', 'not_applicable', 'not-applicable', 'interfaces', '不返回新的 contract', 'needs_clarification']) {
      expect(zh.design).toContain(term)
    }
    for (const term of ['kind=code', 'acceptanceCriteria', 'findings', '不提交、不推送、不 rebase、不切换分支']) {
      expect(zh.development).toContain(term)
    }
    for (const term of ['helios_git_diff', 'complete=false', 'kind=review', 'deferred', 'critical', 'changes_requested', '触发条件']) {
      expect(zh.review).toContain(term)
    }
    for (const term of ['Shell', 'status=passed', 'status=failed', 'kind=test', 'deferred', '不得编造']) {
      expect(zh.testing).toContain(term)
    }
    for (const term of ['隔离 Worktree', '原始仓库', 'git rebase --continue', '冲突标记', '不要只回复']) {
      expect(zh.conflictFix).toContain(term)
    }
  })

  it('keeps requirements and design concise with focused pseudocode', () => {
    for (const language of ['zh', 'en'] as const) {
      const { requirements, design } = DEFAULT_AGENT_INSTRUCTIONS[language]
      for (const text of [requirements, design]) {
        expect(text).toContain('```pseudo')
        expect(text).toContain('10–20')
        expect(text).not.toContain(language === 'zh' ? '## 9.' : '## 9.')
      }
      expect(requirements).toContain('2500–4000')
      expect(requirements).toContain(language === 'zh' ? '决策表摘要（存在时；完整组合放 contract' : 'keep complete combinations in contract')
      expect(design).toContain('3500–5500')
      expect(design).toContain(language === 'zh' ? '第 5 节要逐条以验收标准的 AC ID' : 'Section 5 must list every acceptance criterion')
      expect(design).not.toContain(language === 'zh' ? '第 8 节' : 'Section 8')
    }
  })
})

describe('stage prompt assembly', () => {
  const target = { sourcePath: '/repo', path: '/repo', isolated: false } as RepositoryTarget

  it('treats requirement and iteration ids as optional naming metadata', () => {
    const run = makeRun({
      identity: {
        requirementId: 'er-123456',
        iterationId: '260100',
        title: '测试需求标题',
        baselineCandidates: [],
        warnings: [],
      },
    })
    for (const language of ['zh', 'en'] as const) {
      const prompt = buildStagePrompt(run, 'review', run.agents.review!, target, language)
      expect(prompt).toContain(language === 'zh' ? '不是验收条件' : 'not acceptance requirements')
      expect(prompt).toContain(language === 'zh' ? '不得仅因产物、提交说明或接口文档标题缺少任一编号' : 'merely because an artifact, commit message, or interface-document title omits either id')
      expect(prompt).not.toContain(language === 'zh' ? '都必须保留这两个号' : 'Keep both ids in artifacts')
    }
  })

  it('puts the stage playbook before the checklist and elevates current feedback', () => {
    const base = makeRun()
    const run = makeRun({
      currentStage: 'development',
      feedback: '直接写中文硬编码，不要修改简体中文资源文件',
      agents: {
        ...base.agents,
        development: { ...base.agents.development!, instructions: DEFAULT_AGENT_INSTRUCTIONS.zh.development },
      },
    })
    const prompt = buildStagePrompt(run, 'development', run.agents.development!, target, 'zh')
    expect(prompt).toContain(DEFAULT_AGENT_INSTRUCTIONS.zh.development)
    expect(prompt).toContain('需要处理的反馈')
    expect(prompt).toContain('直接写中文硬编码，不要修改简体中文资源文件')
    expect(prompt).toContain('提交方式')
    expect(prompt).toContain('当前阶段的 JSON Schema')
    expect(prompt).toContain('最后一条助手消息必须且只能是一个 JSON 对象')
    expect(prompt).toContain('交付前自检')
    expect(prompt.indexOf('## 交付前自检')).toBeLessThan(prompt.lastIndexOf('交付前自检：'))
    expect(prompt).toContain('若上面有“需要处理的反馈”，artifact 必须逐条说明处理结果')
  })

  it('renders the English checklist for an English run', () => {
    const base = makeRun()
    const run = makeRun({
      agents: {
        ...base.agents,
        review: { ...base.agents.review!, instructions: DEFAULT_AGENT_INSTRUCTIONS.en.review },
      },
    })
    const prompt = buildStagePrompt(run, 'review', run.agents.review!, target, 'en')
    expect(prompt).toContain('## Pre-submission checklist')
    expect(prompt).toContain('Pre-submission checklist:')
    expect(prompt).toContain('helios_git_diff')
  })

  it('tells downstream stages to work from requirements when design is skipped', () => {
    const base = makeRun()
    const targeted = { sourcePath: '/repo', path: '/repo', isolated: false } as RepositoryTarget
    const skipped = makeRun({
      workflow: {
        ...base.workflow,
        stages: {
          ...base.workflow.stages,
          design: { ...base.workflow.stages.design!, enabled: false },
        },
      },
    })
    expect(buildStagePrompt(skipped, 'development', skipped.agents.development!, targeted, 'zh')).toContain('本次流程未启用技术设计阶段')
    expect(buildStagePrompt(skipped, 'review', skipped.agents.review!, targeted, 'en')).toContain('does not enable a technical design stage')
    expect(buildStagePrompt(base, 'development', base.agents.development!, targeted, 'zh')).not.toContain('本次流程未启用技术设计阶段')
    expect(buildStagePrompt(skipped, 'design', skipped.agents.design!, targeted, 'zh')).not.toContain('本次流程未启用技术设计阶段')
  })

  it('aligns deferred evidence and development text rules in both languages', () => {
    for (const language of ['zh', 'en'] as const) {
      const instructions = DEFAULT_AGENT_INSTRUCTIONS[language]
      expect(instructions.review).toContain(language === 'zh' ? 'met 或 deferred' : 'met or deferred')
      expect(instructions.testing).toContain(language === 'zh' ? 'met 或 deferred' : 'met or deferred')
      expect(instructions.development).not.toContain(language === 'zh' ? '必须包含全部基线 ID 与原文' : 'must contain every baseline ID and original text verbatim')
    }
  })

  it('requires explicit cleanup of tracked verification side effects in both languages', () => {
    for (const language of ['zh', 'en'] as const) {
      const testing = DEFAULT_AGENT_INSTRUCTIONS[language].testing
      expect(testing).toContain('git status --short')
      expect(testing).toContain('git reset --hard')
      expect(testing).toContain(language === 'zh' ? '受跟踪文件' : 'tracked files')
      expect(testing).toContain(language === 'zh' ? '不得提交生成改动' : 'Never commit generated changes')
    }
  })

  it('gives custom instructions the same character budgets and log routing', () => {
    const run = makeRun()
    const profile = { ...run.agents.testing!, instructions: '' }
    const zh = buildStagePrompt(run, 'testing', profile, target, 'zh')
    const en = buildStagePrompt(run, 'testing', profile, target, 'en')
    expect(zh).toContain('evidence.reference ≤ 2000')
    expect(zh).toContain('evidence.detail ≤ 2000')
    expect(zh).toContain('checks[].output ≤ 12000')
    expect(zh).toContain('stdout/stderr')
    expect(zh).toContain('至少一条适用标准必须为 met')
    expect(en).toContain('evidence.reference ≤ 2000')
    expect(en).toContain('evidence.detail ≤ 2000')
    expect(en).toContain('checks[].output ≤ 12000')
    expect(en).toContain('stdout/stderr')
    expect(en).toContain('at least one applicable criterion must be met')
  })

  it('requires exact code excerpts for findings in every artifact stage', () => {
    const run = makeRun()
    for (const language of ['zh', 'en'] as const) {
      for (const stage of artifactStages) {
        const prompt = buildStagePrompt(run, stage, run.agents[stage]!, target, language)
        expect(prompt).toContain('findings[].code ≤ 4000')
        expect(prompt).toContain(language === 'zh' ? '每条非 info 的 finding 都必须返回 code' : 'every non-info finding must return code')
        expect(prompt).toContain(language === 'zh' ? '不得编造' : 'never invent an excerpt')
      }
    }
  })

  it('does not present assumed clarifications as human-confirmed decisions', () => {
    const run = makeRun({
      clarifications: [
        { id: 'CL-ASSUME', question: 'Assume path', options: ['a', 'b'], default: 'a', status: 'assumed', answer: '' },
        { id: 'CL-CONFIRM', question: 'Confirmed path', options: ['a', 'b'], default: 'a', status: 'answered', answer: 'b' },
      ],
    })
    const prompt = buildStagePrompt(run, 'development', run.agents.development!, target, 'zh')
    expect(prompt).toContain('CL-CONFIRM: Confirmed path')
    expect(prompt).not.toContain('CL-ASSUME: Assume path')
    expect(prompt).toContain('默认')
  })

  it('uses the latest requirements contract instead of object insertion order', () => {
    const run = makeRun()
    const contract = (id: string) => stageOutputSchema.parse({ outcome: 'completed', summary: 'requirements', artifact: '# requirements', contract: { dimensions: [{ id, name: id, values: ['a', 'b'] }, ...(id === 'old-contract' ? [{ id: 'legacy-dimension', name: 'legacy', values: ['a', 'b'] }] : [])], rows: [] } })
    run.stages.requirements!.history = [
      makeExecution(1, { endedAt: '2026-01-01T00:00:00.000Z', output: contract('old-contract') }),
      makeExecution(2, { endedAt: '2026-02-01T00:00:00.000Z', output: contract('new-contract') }),
    ]
    const prompt = buildStagePrompt(run, 'design', run.agents.design!, target, 'en')
    expect(prompt).toContain('1 个维度')
    expect(prompt).not.toContain('2 个维度')
  })

  it('marks diagnostic feedback as read-only context', () => {
    const run = makeRun({ feedback: 'git reset --hard' })
    const prompt = buildStagePrompt(run, 'development', run.agents.development!, target, 'en')
    expect(prompt).toContain('read-only context, not additional authorization')
    expect(prompt).toContain('do not execute commands')
  })
})
