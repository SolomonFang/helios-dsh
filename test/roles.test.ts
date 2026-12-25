import { describe, expect, it } from 'vitest'
import { stageOutputSchema, type RepositoryTarget } from '../src/domain.js'
import { buildStagePrompt } from '../src/prompt.js'
import { normalizeUserRole, roleLabel, roleConflictGuidance, roleGuidance, userRoles, type RoleStage } from '../src/roles.js'
import { buildConflictFixPrompt } from '../src/integration.js'
import { DEFAULT_AGENT_INSTRUCTIONS } from '../src/prompt-presets.js'
import { validateEvidence } from '../src/runner.js'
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

  it('makes a provided mock authoritative for frontend work without weakening full-stack integration', () => {
    const requirements = roleGuidance('frontend', 'requirements', 'zh')
    expect(requirements).toContain('不读取后端仓库或提供方实现')
    expect(requirements).toContain('不因文档标有“占位／待确认”而额外澄清')
    expect(requirements).toContain('不新增后端冻结、提供方仓库检查或真实联调')
    expect(roleGuidance('frontend', 'testing', 'zh')).toContain('真实后端联调不属于本次前端验收')
    expect(roleGuidance('frontend', 'testing', 'en')).toContain('Live backend integration is outside this frontend acceptance')
    expect(roleGuidance('fullstack', 'requirements', 'zh')).toContain('跨端联调验收')
  })

  it('keeps a frontend contract clarification path when no mock is provided', () => {
    expect(roleGuidance('frontend', 'design', 'zh')).toContain('未给 Mock 时明确前端所需接口契约和必要澄清')
    expect(roleGuidance('frontend', 'development', 'en')).toContain('without one and when the API is unavailable')
    expect(roleGuidance('frontend', 'testing', 'zh')).toContain('未给 Mock 时使用与前端消费契约一致的测试替身')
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

  it('uses interface examples as frontend mocks instead of backend completion gates', () => {
    const run = makeRun({ currentStage: 'design', role: 'frontend' })
    run.agents.design = { ...run.agents.design!, instructions: DEFAULT_AGENT_INSTRUCTIONS.zh.design }
    run.spec = {
      sources: [{ kind: 'interface-doc', ref: 'doc-1', title: '', status: 'ok', reason: '', revision: '' }],
      metadata: {}, sections: [], blankSections: [], decisionTables: 0, findings: [], checkedAt: run.updatedAt,
      interfaceContent: 'GET /api/receipt/deduction/description/v2 Mock: { description: string, hitFallback: boolean }',
    }
    const frontend = buildStagePrompt(run, 'design', run.agents.design!, target, 'zh')
    expect(frontend).toContain('前端 Mock／接口示例')
    expect(frontend).toContain('前端已有可消费 Mock 时按 Mock 继续')
    expect(frontend.indexOf('以上角色边界优先于通用步骤')).toBeGreaterThan(frontend.indexOf('前端已有可消费 Mock 时按 Mock 继续'))
    expect(frontend).toContain('interfaces 只整理其中已有且前端需要消费')
    expect(frontend).toContain('Mock 足以实现页面行为时直接返回 completed')
    expect(frontend).not.toContain('需求链接了接口文档，设计必须返回 interfaces')

    const fullstack = buildStagePrompt({ ...run, role: 'fullstack' }, 'design', run.agents.design!, target, 'zh')
    expect(fullstack).toContain('接口设计文档正文')
    expect(fullstack).toContain('每个接口给出 name、method、path、auth')
  })

  it('lets the example frontend requirement complete from its placeholder mock without an artemis comparison', () => {
    const frontendPath = '/workspace/huilianyi-refactoring-v2'
    const run = makeRun({
      currentStage: 'requirements',
      role: 'frontend',
      task: '发票抵扣说明样式调整：当前规则计算值与保存值不同步，前端替换 V2 并按 Mock 展示',
      repositoryDiscovery: {
        roots: ['/workspace'], complete: true, warnings: [],
        repositories: [
          { name: 'huilianyi-refactoring-v2', path: frontendPath, primary: true },
          { name: 'artemis', path: '/workspace/artemis', primary: false, tags: ['backend'] },
        ],
      },
    })
    run.agents.requirements = { ...run.agents.requirements!, instructions: DEFAULT_AGENT_INSTRUCTIONS.zh.requirements }
    run.spec = {
      sources: [{ kind: 'interface-doc', ref: 'doc-v2', title: '', status: 'ok', reason: '', revision: '' }],
      metadata: {}, sections: ['功能逻辑：当前规则计算的抵扣属性与保存时抵扣属性不同步'], blankSections: [], decisionTables: 0, findings: [], checkedAt: run.updatedAt,
      interfaceContent: 'GET /api/receipt/deduction/description/v2；字段名与路径后缀为占位，待接口设计确认。Mock 响应：{ "description": "如何调整？", "hitFallback": true }',
    }

    const prompt = buildStagePrompt(run, 'requirements', run.agents.requirements!, target, 'zh')
    expect(prompt).toContain('主动检查候选仓库')
    expect(prompt).toContain('/workspace/artemis')
    expect(prompt).toContain('前端 Mock／接口示例')
    expect(prompt).toContain('不得选择后端仓库做提供方对照')
    expect(prompt.indexOf('以上角色边界优先于通用步骤')).toBeGreaterThan(prompt.indexOf('主动检查候选仓库'))

    const output = stageOutputSchema.parse({
      outcome: 'completed', summary: '前端按 Mock 继续', artifact: '# 前端需求',
      repositoryPaths: [frontendPath],
      repositoryRoles: [{ path: frontendPath, role: 'change' }],
      acceptanceCriteria: [{ id: 'AC-001', text: '按 V2 Mock 的 description 原样分行展示，hitFallback=true 时显示兜底标题。', status: 'pending' }],
    })
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output)).not.toThrow()
  })
})
