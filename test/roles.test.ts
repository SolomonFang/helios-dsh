import { describe, expect, it } from 'vitest'
import type { RepositoryTarget } from '../src/domain.js'
import { buildStagePrompt } from '../src/prompt.js'
import { normalizeUserRole, roleLabel, roleConflictGuidance, roleGuidance, userRoles, type RoleStage } from '../src/roles.js'
import { buildConflictFixPrompt } from '../src/integration.js'
import { makeRun } from './helpers.js'

describe('user role input', () => {
  it('normalizes canonical ids, aliases and Chinese role names', () => {
    expect(userRoles).toEqual(['frontend', 'backend', 'fullstack'])
    for (const value of ['frontend', 'Frontend', 'front-end', ' FE ', '前端']) expect(normalizeUserRole(value)).toBe('frontend')
    for (const value of ['backend', 'BACKEND', 'back_end', 'be', '后端']) expect(normalizeUserRole(value)).toBe('backend')
    for (const value of ['fullstack', 'full-stack', 'full_stack', 'full', '全栈']) expect(normalizeUserRole(value)).toBe('fullstack')
    for (const value of ['qa', 'product', '', '   ', undefined, null, 123]) expect(normalizeUserRole(value)).toBeUndefined()
  })

  it('labels each role in both languages', () => {
    expect(userRoles.map(role => roleLabel(role, 'zh'))).toEqual(['前端', '后端', '全栈'])
    expect(userRoles.map(role => roleLabel(role, 'en'))).toEqual(['Frontend', 'Backend', 'Full-stack'])
  })
})

const stages: RoleStage[] = ['requirements', 'design', 'development', 'review', 'testing', 'conflict', 'general']

describe('role-specific stage guidance', () => {
  it('gives every role and stage a distinct scope and focus in both languages', () => {
    for (const language of ['zh', 'en'] as const) {
      for (const role of userRoles) {
        const seen = new Set<string>()
        for (const stage of stages) {
          const text = roleGuidance(role, stage, language)
          expect(text).toContain(roleLabel(role, language))
          expect(text.length).toBeGreaterThan(language === 'zh' ? 80 : 220)
          expect(seen.has(text)).toBe(false)
          seen.add(text)
        }
      }
    }
    expect(roleGuidance('frontend', 'development', 'zh')).toContain('不修改后端')
    expect(roleGuidance('backend', 'development', 'zh')).toContain('不修改前端页面')
    expect(roleGuidance('fullstack', 'development', 'zh')).toContain('端到端实现')
    expect(roleGuidance('frontend', 'requirements', 'en')).toContain('page entry points')
    expect(roleGuidance('backend', 'testing', 'en')).toContain('backend unit, integration and API tests')
    expect(roleGuidance('fullstack', 'review', 'en')).toContain('across layers')
  })
})

describe('role and base branch in prompts', () => {
  const target: RepositoryTarget = { sourcePath: '/repo', path: '/worktree', isolated: true }

  it('injects the role scope, stage focus and base branch into artifact prompts', () => {
    const requirements = buildStagePrompt(makeRun({ currentStage: 'requirements', role: 'frontend', baseBranch: 'release/260100' }), 'requirements', { ...makeRun().agents.requirements!, preset: 'helios-requirements' }, target, 'zh')
    expect(requirements).toContain('当前用户角色：前端')
    expect(requirements).toContain('本阶段任务重点：需求阶段重点梳理页面入口')
    expect(requirements).toContain('开发基线分支：release/260100')
    expect(requirements).toContain('不一定等于当前检出分支')

    const design = buildStagePrompt(makeRun({ currentStage: 'design', role: 'backend', baseBranch: 'main' }), 'design', { ...makeRun().agents.design!, preset: 'helios-design' }, target, 'en')
    expect(design).toContain('Current user role: Backend.')
    expect(design).toContain('Focus for this stage: Design should focus on API contracts')
    expect(design).toContain('Base branch for development: main.')

    const development = buildStagePrompt(makeRun({ currentStage: 'development', role: 'fullstack', baseBranch: 'main' }), 'development', { ...makeRun().agents.development!, preset: 'helios-development' }, target, 'zh')
    expect(development).toContain('当前用户角色：全栈')
    expect(development).toContain('开发阶段端到端实现')
  })

  it('uses custom workflow stage presets to pick the role focus and keeps legacy runs unchanged', () => {
    const base = makeRun({ role: 'frontend', baseBranch: 'main' })
    base.stages.qa = { visits: 0, status: 'pending', history: [] }
    base.currentStage = 'qa'
    const profile = { ...base.agents.testing!, preset: 'helios-testing' }
    base.agents.qa = profile
    const prompt = buildStagePrompt(base, 'qa', profile, target, 'en')
    expect(prompt).toContain('Current user role: Frontend.')
    expect(prompt).toContain('Testing should run frontend unit tests')

    const custom = makeRun()
    custom.stages.custom = { visits: 0, status: 'pending', history: [] }
    custom.currentStage = 'custom'
    const customPrompt = buildStagePrompt(custom, 'custom', { ...custom.agents.requirements!, preset: 'custom-stage' }, target, 'zh')
    expect(customPrompt).not.toContain('当前用户角色')
    expect(customPrompt).not.toContain('开发基线分支')
    expect(roleGuidance('backend', 'general', 'zh')).toContain('围绕后端交付范围')
  })

  it('adds role boundaries to the conflict-fix prompt only when the run has a role', () => {
    const state = { conflicts: [{ path: 'src/a.ts', sourcePath: '/repo' }] } as never
    const withRole = buildConflictFixPrompt(makeRun({ role: 'frontend' }), target, state)
    expect(withRole).toContain(roleConflictGuidance('frontend', 'zh'))
    expect(withRole).toContain('不得借冲突修复扩展后端实现')
    const backend = buildConflictFixPrompt(makeRun({ role: 'backend' }), target, state)
    expect(backend).toContain('不得借冲突修复扩展前端页面实现')
    expect(buildConflictFixPrompt(makeRun(), target, state)).not.toContain('当前用户角色')
  })
})
