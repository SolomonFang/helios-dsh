import { describe, expect, it } from 'vitest'
import type { RepositoryTarget } from '../src/domain.js'
import { buildStagePrompt } from '../src/prompt.js'
import { DEFAULT_AGENT_INSTRUCTIONS } from '../src/prompt-presets.js'
import { makeRun } from './helpers.js'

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
})

describe('stage prompt assembly', () => {
  const target = { sourcePath: '/repo', path: '/repo', isolated: false } as RepositoryTarget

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
    expect(prompt).toContain('结构化输出工具')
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
})
