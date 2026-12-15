import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { load } from 'js-yaml'
import type { ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { REQUIRED_ENDS } from './coverage.js'
import type { HeliosLanguage } from './language.js'
import {
  agentDefinitionSchema,
  identityConfigSchema,
  checksConfigSchema,
  contextConfigSchema,
  lanesConfigSchema,
  publishConfigSchema,
  specConfigSchema,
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
    instructions: '只分析，不修改文件。根据任务自行判断候选仓库的相关性并阅读必要代码，不要要求用户逐项指定仓库。需求清晰时给出可执行的需求规格；只把后续需要产生代码改动的仓库写入 repositoryPaths，并在 artifact 的“改动仓库”章节列出相同的绝对路径和选择依据。只是只读基线、对端对照或本次明确不改的仓库，写入 artifact 的“基线/排除仓库”章节，并在 repositoryExclusions 中返回相同路径和可核验理由，绝不能放进 repositoryPaths。为每个选中的仓库返回 repositoryRoles（path 与 role=change/baseline/excluded）；repositoryPaths 必须恰好等于 role=change 的路径，repositoryExclusions 必须覆盖 role=baseline/excluded 的路径。跨端任务还必须返回 repositoryComparisons（path、reference、detail）：path 写对端仓库，reference 写实际读取的文件/接口/符号，detail 写差异或结论；reference 必须包含任务给出的可用锚点之一。无法确定改动仓库或存在其他关键歧义时返回 needs_clarification。用 AC-001 等稳定 ID 输出至少一条验收标准 acceptanceCriteria，初始 status=pending；后续阶段必须原样沿用这些 ID 和文本。当需求属于规则/展示型（存在配置组合、入口归属、状态流转）时，必须在 contract 中给出 dimensions（每个维度的取值）与 rows（每一种完整取值组合的结果），无法确定的组合不要编造，返回 needs_clarification。dimensions[].id 必须是英文小写 slug（仅 a-z、0-9 和连字符，字母开头，最多 32 字符，如 order-status），中文名称写在同一个维度的 name 字段；rows[].when 以维度 id 为键。'
  }),
  design: agentDefinitionSchema.parse({
    description: '技术设计：基于仓库现状给出实现方案、影响范围和验证策略',
    preset: 'helios-design',
    timeoutMs: 7200000,
    instructions: '只做只读探索和设计，不修改文件。优先复用现有结构，明确改动文件、接口、数据流、兼容性和测试方案。原样沿用全部验收标准 ID 和文本，说明每条标准对应的代码改动位置和验证方式；当前仓库不适用的标准标记 not_applicable，不得用 pending 代替。上游 contract 由 requirements 定义并只读：不要重新返回 contract；逐格实现位置与验证方式写进 artifact（或 coverage 依据）；未定义的组合必须先澄清，不得自行假设。必须返回 coverage.cells，为入口、前端、BFF、服务、配置、DDL、消息、权限、i18n、灰度、埋点、外部契约逐项声明 change / no-change / not-applicable 并写明依据。cells[].end 只能取 entry、frontend、bff、service、config、ddl、message、permission、i18n、gray、telemetry、openapi 之一，不要写中文标签。需求链接了接口文档时，还必须返回 interfaces（name、method、path、auth、request、response、errors），供插件写回文档。',
  }),
  development: agentDefinitionSchema.parse({
    description: '代码开发：实现设计并补充必要测试',
    preset: 'helios-development',
    instructions: '实现已批准的设计，遵循项目现有约定并补充测试。不要提交、推送、rebase 或切换分支。完成后概述改动和已执行的检查。原样沿用全部验收标准 ID 和文本，逐条更新 status，并添加 kind=code 的证据，reference 使用实际文件路径或接口；当前仓库不适用的标准标记 not_applicable。',
  }),
  review: agentDefinitionSchema.parse({
    description: '代码评审：检查当前改动的正确性、回归风险和测试覆盖',
    preset: 'helios-review',
    instructions: '只读评审，不修改文件。检查实际 diff 与需求设计的一致性。helios_git_diff 返回 complete=false 时必须明确未覆盖范围，不得把不完整差异描述为完整评审。无阻塞问题时 approved；需要修改时 changes_requested。findings 必须提供 severity、message，并尽量提供 file 和 line；approved 不得包含 critical 或 high 级别发现。原样沿用全部验收标准 ID 和文本；当前仓库不适用的标准标记 not_applicable；approved 时每条适用标准必须为 met，并同时具备 kind=code 和 kind=review 的证据。只读评审确实无法执行、必须由人工在真实环境验证的标准（浏览器、真机、外部账号、后端数据），使用 status=deferred 并在 evidence 中写清人工验收步骤；带 deferred 的 approved 会让宿主暂停等待人工确认，不得用它替代本可完成的验证，也不得谎报 met。',
  }),
  testing: agentDefinitionSchema.parse({
    description: '测试验证：识别并执行项目相关检查，报告真实结果',
    preset: 'helios-testing',
    instructions: '识别项目标准测试命令并执行相关检查。不要修改产品代码或测试来掩盖失败。checks 必须逐项记录真实检查的 name、status、实际 command 和关键 output；passed 检查的 command 必须与本次会话中成功的 Shell 工具调用完全一致，宿主会核验调用记录，不能只填写结果文本。全部通过返回 passed，否则返回 failed。passed 至少需要一项 status=passed 的检查，且不能包含 status=failed 的检查。原样沿用全部验收标准 ID 和文本；当前仓库不适用的标准标记 not_applicable；passed 时每条适用标准必须为 met，并同时具备 kind=code 和 kind=test 的证据，test 的 reference 使用真实检查命令或测试文件。本会话无法执行、必须由人工在真实环境验收的标准使用 status=deferred，并在 evidence 中写清人工验收步骤；带 deferred 的 passed 会让宿主暂停等待人工确认。',
  }),
  // Conflict fix is not a workflow stage: it is spawned on demand inside an
  // isolated worktree and defaults to the development preset.
  'conflict-fix': agentDefinitionSchema.parse({
    description: '冲突修复：在隔离 Worktree 内解决变基冲突',
    preset: 'helios-development',
    instructions: '只解决当前隔离 Worktree 中的 Git 冲突，不修改原始仓库，也不执行改变历史或状态的 git 命令。直接编辑冲突文件并删除冲突标记，完成后说明每个文件的解决方式。',
  }),
}

const englishAgents: Record<string, { description: string; instructions: string }> = {
  requirements: {
    description: 'Requirements analysis: scope, constraints, acceptance criteria, risks and open questions',
    instructions: 'Analyze only; do not modify files. Infer the relevant candidate repositories from the task and read the necessary code instead of asking the user to list them. When the requirement is clear, produce an executable specification; put only the repositories that later stages must change into repositoryPaths, and list the same absolute paths and selection rationale in the "Change repositories" section of the artifact. Repositories that are read-only baselines, counterparts for comparison, or explicitly unchanged in this run belong in the "Baseline/excluded repositories" section and in repositoryExclusions with the same paths and a verifiable reason; never put them in repositoryPaths. Return repositoryRoles (path plus role=change/baseline/excluded) for every selected repository; repositoryPaths must equal exactly the role=change paths, and repositoryExclusions must cover every role=baseline/excluded path. Cross-platform requirements must also return repositoryComparisons (path, reference, detail): the counterpart repository, the concrete file/interface/symbol read, and the observed difference or conclusion; reference must include at least one of the anchors supplied by the task. Return needs_clarification when the change repositories or another material ambiguity cannot be resolved. Emit at least one acceptance criterion with a stable ID such as AC-001 and initial status=pending; later stages must preserve these IDs and texts verbatim. When the requirement is a rules/display shape (configuration combinations, entry ownership or state transitions), emit contract.dimensions and contract.rows covering every complete value combination; never invent a missing combination, return needs_clarification instead. Every contract.dimensions[].id must be a lowercase ASCII slug (a-z, 0-9 and hyphens, starting with a letter, at most 32 characters, for example order-status); the human-readable label, including Chinese text, belongs in name, and rows[].when is keyed by these ids.',
  },
  design: {
    description: 'Technical design: implementation plan, impact and verification strategy grounded in the repository',
    instructions: 'Read-only exploration and design; do not modify files. Reuse existing structures first and specify the files, interfaces, data flow, compatibility concerns and test plan. Preserve every acceptance criterion ID and text verbatim, and explain the implementation location and verification for each criterion; mark criteria that do not apply to this repository as not_applicable, never pending. An upstream contract is owned by requirements and is read-only: do not return a new contract; describe per-cell implementation and verification in the artifact (or coverage rationale), and clarify undefined combinations instead of assuming them. Return coverage.cells declaring change / no-change / not-applicable for entry, frontend, BFF, service, configuration, DDL, message, permission, i18n, feature flag, telemetry and external contract, each with its rationale. cells[].end must be one of entry, frontend, bff, service, config, ddl, message, permission, i18n, gray, telemetry, openapi; never use a translated label.',
  },
  development: {
    description: 'Development: implement the design and add the necessary tests',
    instructions: 'Implement the approved design, follow the project conventions and add tests. Do not commit, push, rebase or switch branches. Summarize the changes and executed checks. Preserve every acceptance criterion ID and text verbatim, update each status, and add kind=code evidence whose reference is the actual file path or interface; mark criteria that do not apply to this repository as not_applicable.',
  },
  review: {
    description: 'Code review: correctness, regression risk and test coverage of the current changes',
    instructions: 'Read-only review; do not modify files. Check the actual diff against the requirements and design. When helios_git_diff returns complete=false, disclose the uncovered scope; never describe an incomplete diff as a complete review. Return approved when there are no blocking issues, otherwise changes_requested. Findings must include severity and message and should include file and line; approved must not contain critical or high findings. Preserve every acceptance criterion ID and text verbatim; mark criteria that do not apply to this repository as not_applicable; when approved, every applicable criterion must be met with both code and review evidence. A check this read-only review cannot run and a human must verify in the real environment (browser, device, external account, backend data) uses status=deferred with the human verification steps in evidence; an approved carrying deferred pauses for human confirmation, so never use it for verification you can complete and never claim met dishonestly.',
  },
  testing: {
    description: 'Testing: identify and run the relevant project checks and report real results',
    instructions: 'Identify the project standard test commands and run the relevant checks. Do not modify product code or tests to hide failures. Record the real name, status, command and key output of every check in checks. For every passed check, command must exactly match a successful Shell tool call in this session; the host verifies that call record, so result text alone is insufficient. Return passed only when all checks pass, otherwise failed. passed requires at least one passed check, no failed check, and every applicable acceptance criterion met with both code and test evidence whose reference is the real command or test file. Preserve every acceptance criterion ID and text verbatim; mark criteria that do not apply to this repository as not_applicable. A check this session cannot run and a human must verify in the real environment uses status=deferred with the human verification steps in evidence; a passed carrying deferred pauses for human confirmation.',
  },
  'conflict-fix': {
    description: 'Conflict repair: resolve rebase conflicts inside the isolated worktree',
    instructions: 'Resolve only the Git conflicts in the current isolated worktree. Do not modify the original repository and do not run Git commands that change history or state. Edit the conflicted files directly, remove the conflict markers, and explain how each file was resolved.',
  },
}

const defaultAgentsEn: Record<string, AgentDefinition> = Object.fromEntries(Object.entries(defaultAgents).map(([id, agent]) => [
  id,
  agentDefinitionSchema.parse({ ...agent, ...(englishAgents[id] ?? {}) }),
]))

/** Built-in conflict-fix definition; differences from it are user overrides. */
export const BUILTIN_CONFLICT_FIX: AgentDefinition = defaultAgents['conflict-fix'] as AgentDefinition

/**
 * Resolve the agent that fixes a rebase conflict. It inherits the development
 * model settings (preset/backend/provider/model/limits) and only fields the
 * user explicitly changed on `agents.conflict-fix` override them.
 */
export function resolveConflictFixAgent(agents: Record<string, AgentDefinition>, prompt = ''): AgentDefinition | undefined {
  const development = agents.development
  const conflict = agents['conflict-fix']
  if (!development && !conflict) return undefined
  const profile: AgentDefinition = { ...(development ?? (conflict as AgentDefinition)) }
  if (conflict) {
    profile.description = conflict.description
    profile.instructions = conflict.instructions
    if (conflict.preset !== BUILTIN_CONFLICT_FIX.preset) profile.preset = conflict.preset
    if (conflict.backend !== BUILTIN_CONFLICT_FIX.backend) profile.backend = conflict.backend
    if (conflict.provider && conflict.model) {
      profile.provider = conflict.provider
      profile.model = conflict.model
    }
    if (conflict.reasoningEffort !== BUILTIN_CONFLICT_FIX.reasoningEffort && conflict.reasoningEffort) {
      profile.reasoningEffort = conflict.reasoningEffort
    }
    if (conflict.maxTokens !== BUILTIN_CONFLICT_FIX.maxTokens && conflict.maxTokens) {
      profile.maxTokens = conflict.maxTokens
    }
    if (conflict.timeoutMs !== BUILTIN_CONFLICT_FIX.timeoutMs) profile.timeoutMs = conflict.timeoutMs
  }
  const trimmed = prompt.trim()
  if (trimmed) profile.instructions = `${profile.instructions}\n${trimmed}`
  return profile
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
    design: defaultStage('design', ['completed', 'needs_clarification'], { completed: 'development', needs_clarification: '@pause' }, { approval: true, approvalOn: ['completed'], rejectTo: 'design', skipTo: 'development' }),
    development: defaultStage('development', ['completed', 'needs_clarification'], { completed: 'review', needs_clarification: '@pause' }, { maxVisits: 5, skipTo: 'review' }),
    review: defaultStage('review', ['approved', 'changes_requested'], { approved: 'testing', changes_requested: 'development' }, { maxVisits: 4, skipTo: 'testing' }),
    testing: defaultStage('testing', ['passed', 'failed'], { passed: '@complete', failed: 'development' }, { enabled: true, approval: true, approvalOn: ['passed'], rejectTo: 'development', finalCheck: true, freshStages: ['review'], maxVisits: 4, skipTo: '@complete' }),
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
        ...(stage.approval === false && stage.approvalOn === undefined ? { approvalOn: undefined } : {}),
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
    checks: checksConfigSchema.parse({
      ...base.checks,
      ...(override.checks ?? {}),
      endPatterns: { ...base.checks.endPatterns, ...(override.checks?.endPatterns ?? {}) },
    }),
    lanes: lanesConfigSchema.parse({ owners: { ...base.lanes.owners, ...(override.lanes?.owners ?? {}) } }),
    publish: publishConfigSchema.parse({ ...base.publish, ...(override.publish ?? {}) }),
    spec: specConfigSchema.parse({ ...base.spec, ...(override.spec ?? {}) }),
    context: contextConfigSchema.parse({ ...base.context, ...(override.context ?? {}) }),
    identity: identityConfigSchema.parse({
      ...base.identity,
      ...(override.identity ?? {}),
      cardCheck: { ...base.identity.cardCheck, ...(override.identity?.cardCheck ?? {}) },
    }),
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

function initialConfig(language: HeliosLanguage): ResolvedConfig {
  return { checks: checksConfigSchema.parse({}), lanes: lanesConfigSchema.parse({}), publish: publishConfigSchema.parse({}), spec: specConfigSchema.parse({}), context: contextConfigSchema.parse({}), identity: identityConfigSchema.parse({}), repositoryRoots: [], agents: language === 'en' ? defaultAgentsEn : defaultAgents, workflows: { default: defaultWorkflow }, sources: ['built-in'] }
}

const resolvedCache = new Map<string, ResolvedConfig>()
const resolvedCacheLimit = 8

function fileSignature(path: string): string {
  try {
    const stat = statSync(path)
    return `${path}:${stat.mtimeMs}:${stat.size}`
  } catch {
    return `${path}:missing`
  }
}

/** Parse the YAML layers only when one of them changed on disk. */
function cachedConfig(paths: string[], language: HeliosLanguage): ResolvedConfig | undefined {
  const key = `${language}\0${paths.map(fileSignature).join('\0')}`
  const cached = resolvedCache.get(key)
  if (!cached) return undefined
  // Refresh LRU order so frequently used configurations survive eviction.
  resolvedCache.delete(key)
  resolvedCache.set(key, cached)
  return structuredClone(cached)
}

function rememberConfig(paths: string[], language: HeliosLanguage, config: ResolvedConfig): void {
  const key = `${language}\0${paths.map(fileSignature).join('\0')}`
  resolvedCache.set(key, structuredClone(config))
  while (resolvedCache.size > resolvedCacheLimit) {
    const oldest = resolvedCache.keys().next().value
    if (oldest === undefined) break
    resolvedCache.delete(oldest)
  }
}

export function loadResolvedConfig(cwd: string, explicitPath?: string, language: HeliosLanguage = 'zh'): ResolvedConfig {
  const paths = explicitPath
    ? [isAbsolute(explicitPath) ? explicitPath : resolve(cwd, explicitPath)]
    : [
        join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'helios.yml'),
        join(cwd, '.helios.yml'),
      ]
  const cached = cachedConfig(paths, language)
  if (cached) return cached
  let config = initialConfig(language)
  for (const path of paths) {
    if (!existsSync(path)) continue
    try {
      config = mergeConfig(config, readConfig(path))
    } catch (error) {
      throw new Error(`Invalid Helios config ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  rememberConfig(paths, language, config)
  return config
}

/**
 * Machine keys are validated as slugs by the zod schema, which the JSON schema
 * subset cannot express (it has no `pattern`). State the rule in the field
 * description so the model sees it while generating structured output instead
 * of learning it from a rejected parse.
 */
const SLUG_HINT = 'Lowercase ASCII slug: only a-z, 0-9 and hyphens, starting with a letter, at most 32 characters (for example order-status). Put the human-readable label, including Chinese text, in name.'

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
      repositoryPaths: {
        type: 'array',
        items: { type: 'string' },
        default: [],
        description: 'Repositories that later stages must change. Include only change targets; put read-only baseline, counterpart or otherwise unchanged repositories in repositoryExclusions, never here.',
      },
      repositoryRoles: {
        type: 'array',
        default: [],
        description: 'One entry for every repository named in repositoryPaths or repositoryExclusions: change (later stages must modify it), baseline (read-only counterpart), or excluded (irrelevant or deliberately not inspected). Requirements must return this whenever it selects any repository.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string' },
            role: { type: 'string', enum: ['change', 'baseline', 'excluded'] },
          },
          required: ['path', 'role'],
        },
      },
      repositoryComparisons: {
        type: 'array',
        default: [],
        description: 'Cross-platform comparisons actually performed: the counterpart repository path, the file/API/symbol read, and the difference or conclusion. Cross-platform requirements must return at least one entry, and when the counterpart is not a change target the comparison path must appear in repositoryExclusions.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string' },
            reference: { type: 'string', description: 'Concrete file, interface or symbol read; when the task provides anchors, include at least one of them.' },
            detail: { type: 'string', description: 'What the comparison showed, including the observed difference or the no-difference conclusion.' },
          },
          required: ['path', 'reference', 'detail'],
        },
      },
      repositoryExclusions: {
        type: 'array',
        default: [],
        description: 'Repositories inspected or known but deliberately excluded from change targets (baseline, counterpart, or irrelevant), each with a verifiable reason. A path listed here must not also appear in repositoryPaths.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string' },
            reason: { type: 'string', description: 'Why this repository is not a change target, citing concrete evidence rather than a generic statement.' },
          },
          required: ['path', 'reason'],
        },
      },
      contract: {
        type: 'object',
        description: 'Requirements owns the decision table. Later stages must not return a new contract; use the upstream dimensions and values in the artifact instead.',
        additionalProperties: false,
        properties: {
          dimensions: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', description: SLUG_HINT },
                name: { type: 'string', description: 'Human-readable dimension label, for example 订单状态.' },
                values: { type: 'array', items: { type: 'string' }, description: 'Every declared value of this dimension.' },
              },
              required: ['id', 'name', 'values'],
            },
          },
          rows: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                when: { type: 'object', additionalProperties: true, description: 'Keyed by dimension id: every dimension must be present with one of its declared values.' },
                then: { type: 'string' },
              },
              required: ['when', 'then'],
            },
          },
          invariants: { type: 'array', items: { type: 'string' } },
          undefinedCells: { type: 'array', items: { type: 'string' } },
        },
        required: ['dimensions'],
      },      coverage: {
        type: 'object',
        additionalProperties: false,
        properties: {
          cells: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                end: { type: 'string', description: 'End key, exactly one of: ' + REQUIRED_ENDS.join(', ') + '. Never use a translated label.' },
                decision: { type: 'string', enum: ['change', 'no-change', 'not-applicable'] },
                reason: { type: 'string' },
              },
              required: ['end', 'decision', 'reason'],
            },
          },
        },
        required: ['cells'],
      },      interfaces: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string' },
            method: { type: 'string' },
            path: { type: 'string' },
            auth: { type: 'string' },
            request: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, type: { type: 'string' }, required: { type: 'boolean' }, description: { type: 'string' }, example: { type: 'string' } }, required: ['name', 'type'] } },
            response: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, type: { type: 'string' }, required: { type: 'boolean' }, description: { type: 'string' }, example: { type: 'string' } }, required: ['name', 'type'] } },
            errors: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { code: { type: 'string' }, message: { type: 'string' } }, required: ['code', 'message'] } },
            callers: { type: 'array', items: { type: 'string' } },
          },
          required: ['name', 'method', 'path'],
        },
      },      acceptanceCriteria: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', description: 'Stable criterion id such as AC-001; every later stage must reuse it verbatim.' },
            text: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'met', 'unmet', 'not_applicable', 'deferred'], description: 'pending until verified; met when this stage verified it; deferred when only a human can verify it in the real environment (forces a human approval gate); unmet when it failed; not_applicable when it does not apply to this repository.' },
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
