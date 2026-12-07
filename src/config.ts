import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { load } from 'js-yaml'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import {
  agentDefinitionSchema,
  userConfigSchema,
  workflowDefinitionSchema,
  type AgentDefinition,
  type ResolvedConfig,
  type UserConfig,
  type WorkflowDefinition,
  type WorkflowStage,
} from './domain.js'

const defaultAgents: Record<string, AgentDefinition> = {
  requirements: agentDefinitionSchema.parse({
    description: '需求分析：范围、约束、验收标准、风险和待确认问题',
    preset: 'helios-requirements',
    instructions: '只分析，不修改文件。根据任务自行判断候选仓库的相关性并阅读必要代码，不要要求用户逐项指定仓库。需求清晰时给出可执行的需求规格，在 artifact 中列出涉及仓库的绝对路径和选择依据，并在 repositoryPaths 中返回相同路径；无法确定涉及仓库或存在其他关键歧义时返回 needs_clarification。用 AC-001 等稳定 ID 输出全部验收标准 acceptanceCriteria，初始 status=pending；后续阶段必须沿用这些 ID。',
  }),
  design: agentDefinitionSchema.parse({
    description: '技术设计：基于仓库现状给出实现方案、影响范围和验证策略',
    preset: 'helios-design',
    instructions: '只做只读探索和设计，不修改文件。优先复用现有结构，明确改动文件、接口、数据流、兼容性和测试方案。沿用全部验收标准 ID，说明每条标准对应的代码改动位置和验证方式。',
  }),
  development: agentDefinitionSchema.parse({
    description: '代码开发：实现设计并补充必要测试',
    preset: 'helios-development',
    instructions: '实现已批准的设计，遵循项目现有约定并补充测试。不要提交、推送、rebase 或切换分支。完成后概述改动和已执行的检查。沿用全部验收标准 ID，逐条更新 status，并添加 kind=code 的证据，reference 使用实际文件路径或接口。',
  }),
  review: agentDefinitionSchema.parse({
    description: '代码评审：检查当前改动的正确性、回归风险和测试覆盖',
    preset: 'helios-review',
    instructions: '只读评审，不修改文件。检查实际 diff 与需求设计的一致性。helios_git_diff 返回 complete=false 时必须明确未覆盖范围，不得把不完整差异描述为完整评审。无阻塞问题时 approved；需要修改时 changes_requested。findings 必须提供 severity、message，并尽量提供 file 和 line；approved 不得包含 critical 或 high 级别发现。沿用全部验收标准 ID；approved 时每条标准必须为 met，并同时具备 kind=code 和 kind=review 的证据。',
  }),
  testing: agentDefinitionSchema.parse({
    description: '测试验证：识别并执行项目相关检查，报告真实结果',
    preset: 'helios-testing',
    instructions: '识别项目标准测试命令并执行相关检查。不要修改产品代码或测试来掩盖失败。checks 必须逐项记录真实检查的 name、status、实际 command 和关键 output；全部通过返回 passed，否则返回 failed。passed 至少需要一项 status=passed 的检查，且不能包含 status=failed 的检查。沿用全部验收标准 ID；passed 时每条标准必须为 met，并同时具备 kind=code 和 kind=test 的证据，test 的 reference 使用真实检查命令或测试文件。',
  }),
}

const defaultStage = (agent: string, outcomes: string[], on: Record<string, string>, extra: Partial<WorkflowStage> = {}): WorkflowStage => ({
  agent,
  enabled: true,
  approval: false,
  finalCheck: false,
  freshStages: [],
  maxVisits: 3,
  outcomes,
  on,
  ...extra,
})

const defaultWorkflow: WorkflowDefinition = {
  entry: 'requirements',
  stages: {
    requirements: defaultStage('requirements', ['completed', 'needs_clarification'], { completed: 'design', needs_clarification: '@pause' }, { skipTo: 'design' }),
    design: defaultStage('design', ['completed', 'needs_clarification'], { completed: 'development', needs_clarification: '@pause' }, { approval: true, rejectTo: 'design', skipTo: 'development' }),
    development: defaultStage('development', ['completed', 'needs_clarification'], { completed: 'review', needs_clarification: '@pause' }, { maxVisits: 5, skipTo: 'review' }),
    review: defaultStage('review', ['approved', 'changes_requested'], { approved: 'testing', changes_requested: 'development' }, { maxVisits: 4, skipTo: 'testing' }),
    testing: defaultStage('testing', ['passed', 'failed'], { passed: '@complete', failed: 'development' }, { approval: true, approvalOn: ['passed'], rejectTo: 'development', finalCheck: true, freshStages: ['review'], maxVisits: 4, skipTo: '@complete' }),
  },
}

function mergeConfig(base: ResolvedConfig, override: UserConfig & { sources?: string[] }): ResolvedConfig {
  const agents = { ...base.agents }
  for (const [id, value] of Object.entries(override.agents)) {
    agents[id] = agentDefinitionSchema.parse({ description: '', ...agents[id], ...value })
  }
  const workflows = { ...base.workflows }
  for (const [id, value] of Object.entries(override.workflows)) {
    const previous = workflows[id]
    const stages = { ...previous?.stages }
    for (const [stageId, stage] of Object.entries(value.stages)) {
      const baseStage = stages[stageId]
      stages[stageId] = {
        ...baseStage,
        ...stage,
        on: { ...baseStage?.on, ...stage.on },
      } as WorkflowStage
    }
    workflows[id] = workflowDefinitionSchema.parse({
      entry: value.entry ?? previous?.entry ?? 'requirements',
      stages,
    })
  }
  for (const [workflowId, workflow] of Object.entries(workflows)) {
    for (const [stageId, stage] of Object.entries(workflow.stages)) {
      if (!agents[stage.agent]) throw new Error(`Workflow ${workflowId} stage ${stageId} references unknown agent ${stage.agent}`)
    }
  }
  return {
    repositoryRoots: [...base.repositoryRoots, ...override.repositoryRoots],
    agents,
    workflows,
    sources: [...base.sources, ...(override.sources ?? [])],
  }
}

function readConfig(path: string): UserConfig & { sources: string[] } {
  const parsed = userConfigSchema.parse(load(readFileSync(path, 'utf8'), { filename: path }) ?? {})
  return { ...parsed, sources: [path] }
}

function initialConfig(): ResolvedConfig {
  return { repositoryRoots: [], agents: defaultAgents, workflows: { default: defaultWorkflow }, sources: ['built-in'] }
}

export function loadResolvedConfig(cwd: string, explicitPath?: string): ResolvedConfig {
  const paths = explicitPath
    ? [isAbsolute(explicitPath) ? explicitPath : resolve(cwd, explicitPath)]
    : [
        join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'helios.yml'),
        join(cwd, '.helios.yml'),
      ]
  let config = initialConfig()
  for (const path of paths) {
    if (!existsSync(path)) continue
    try {
      config = mergeConfig(config, readConfig(path))
    } catch (error) {
      throw new Error(`Invalid Helios config ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return config
}

export function outputJsonSchema(outcomes: string[]): ObjectJsonSchema {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      outcome: { type: 'string', enum: outcomes },
      summary: { type: 'string' },
      artifact: { type: 'string' },
      findings: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
            message: { type: 'string' },
            file: { type: 'string' },
            line: { type: 'integer' },
            repository: { type: 'string' },
          },
          required: ['severity', 'message'],
        },
        default: [],
      },
      checks: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string' },
            status: { type: 'string', enum: ['passed', 'failed', 'warning', 'skipped'] },
            command: { type: 'string' },
            output: { type: 'string' },
            repository: { type: 'string' },
          },
          required: ['name', 'status'],
        },
        default: [],
      },
      repositoryPaths: { type: 'array', items: { type: 'string' }, default: [] },
      acceptanceCriteria: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            text: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'met', 'unmet'] },
            evidence: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', enum: ['code', 'review', 'test'] },
                  detail: { type: 'string' },
                  reference: { type: 'string' },
                  repository: { type: 'string' },
                },
                required: ['kind', 'detail'],
              },
              default: [],
            },
          },
          required: ['id', 'text', 'status'],
        },
        default: [],
      },
    },
    required: ['outcome', 'summary', 'artifact'],
  }
}
