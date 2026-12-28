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
  environmentConfigSchema,
  contextConfigSchema,
  batchesConfigSchema,
  principlesConfigSchema,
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
import { DEFAULT_AGENT_INSTRUCTIONS } from './prompt-presets.js'
import { OUTPUT_LIMITS } from './output-limits.js'
import { projectAgentOverrides, projectExecution, trustStorePath, untrustedExecution, type ProjectExecution } from './trust.js'

export const DEFAULT_STAGE_TIMEOUT_MS = 1800000

const defaultAgents: Record<string, AgentDefinition> = {
  requirements: agentDefinitionSchema.parse({
    description: '需求分析：范围、约束、验收标准、风险和待确认问题',
    preset: 'helios-requirements',
    timeoutMs: DEFAULT_STAGE_TIMEOUT_MS,
    instructions: DEFAULT_AGENT_INSTRUCTIONS.zh.requirements,
  }),
  design: agentDefinitionSchema.parse({
    description: '技术设计：基于仓库现状给出实现方案、影响范围和验证策略',
    preset: 'helios-design',
    timeoutMs: DEFAULT_STAGE_TIMEOUT_MS,
    instructions: DEFAULT_AGENT_INSTRUCTIONS.zh.design,
  }),
  development: agentDefinitionSchema.parse({
    description: '代码开发：实现设计并补充必要测试',
    preset: 'helios-development',
    timeoutMs: DEFAULT_STAGE_TIMEOUT_MS,
    instructions: DEFAULT_AGENT_INSTRUCTIONS.zh.development,
  }),
  review: agentDefinitionSchema.parse({
    description: '代码评审：检查当前改动的正确性、回归风险和测试覆盖',
    preset: 'helios-review',
    timeoutMs: DEFAULT_STAGE_TIMEOUT_MS,
    instructions: DEFAULT_AGENT_INSTRUCTIONS.zh.review,
  }),
  testing: agentDefinitionSchema.parse({
    description: '测试验证：识别并执行项目相关检查，报告真实结果',
    preset: 'helios-testing',
    timeoutMs: DEFAULT_STAGE_TIMEOUT_MS,
    instructions: DEFAULT_AGENT_INSTRUCTIONS.zh.testing,
  }),
  // Conflict fix is not a workflow stage: it is spawned on demand inside an
  // isolated worktree and defaults to the development preset.
  'conflict-fix': agentDefinitionSchema.parse({
    description: '冲突修复：在隔离 Worktree 内解决变基冲突',
    preset: 'helios-development',
    instructions: DEFAULT_AGENT_INSTRUCTIONS.zh.conflictFix,
  }),
}

const englishAgents: Record<string, { description: string; instructions: string }> = {
  requirements: {
    description: 'Requirements analysis: scope, constraints, acceptance criteria, risks and open questions',
    instructions: DEFAULT_AGENT_INSTRUCTIONS.en.requirements,
  },
  design: {
    description: 'Technical design: implementation plan, impact and verification strategy grounded in the repository',
    instructions: DEFAULT_AGENT_INSTRUCTIONS.en.design,
  },
  development: {
    description: 'Development: implement the design and add the necessary tests',
    instructions: DEFAULT_AGENT_INSTRUCTIONS.en.development,
  },
  review: {
    description: 'Code review: correctness, regression risk and test coverage of the current changes',
    instructions: DEFAULT_AGENT_INSTRUCTIONS.en.review,
  },
  testing: {
    description: 'Testing: identify and run the relevant project checks and report real results',
    instructions: DEFAULT_AGENT_INSTRUCTIONS.en.testing,
  },
  'conflict-fix': {
    description: 'Conflict repair: resolve rebase conflicts inside the isolated worktree',
    instructions: DEFAULT_AGENT_INSTRUCTIONS.en.conflictFix,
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
export function resolveConflictFixAgent(agents: Record<string, AgentDefinition>, prompt = '', explicitFields?: ReadonlyArray<keyof AgentDefinition>): AgentDefinition | undefined {
  const development = agents.development
  const conflict = agents['conflict-fix']
  if (!development && !conflict) return undefined
  const profile: AgentDefinition = { ...(development ?? (conflict as AgentDefinition)) }
  if (conflict) {
    const overrides = explicitFields ? new Set(explicitFields) : undefined
    const overridden = (field: keyof AgentDefinition): boolean => overrides?.has(field) ?? conflict[field] !== BUILTIN_CONFLICT_FIX[field]
    profile.description = conflict.description
    profile.instructions = conflict.instructions
    if (overridden('preset')) profile.preset = conflict.preset
    if (overridden('backend')) profile.backend = conflict.backend
    if ((overridden('provider') || overridden('model')) && conflict.provider && conflict.model) {
      profile.provider = conflict.provider
      profile.model = conflict.model
    }
    if (overridden('reasoningEffort') && conflict.reasoningEffort) {
      profile.reasoningEffort = conflict.reasoningEffort
    }
    if (overridden('maxTokens') && conflict.maxTokens) {
      profile.maxTokens = conflict.maxTokens
    }
    if (overridden('timeoutMs')) profile.timeoutMs = conflict.timeoutMs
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
    testing: defaultStage('testing', ['passed', 'failed', 'blocked'], { passed: '@complete', failed: 'development', blocked: '@pause' }, { enabled: true, approval: true, approvalOn: ['passed'], rejectTo: 'development', finalCheck: true, freshStages: ['review'], maxVisits: 4, skipTo: '@complete' }),
  },
}

function mergeConfig(base: ResolvedConfig, override: UserConfig & { sources?: string[] }): ResolvedConfig {
  const policyBase = base
  const agents = { ...policyBase.agents }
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
    tokenPricesUsdPerMillion: override.tokenPricesUsdPerMillion ?? base.tokenPricesUsdPerMillion,
    checks: checksConfigSchema.parse({
      ...policyBase.checks,
      ...(override.checks ?? {}),
      endPatterns: { ...policyBase.checks.endPatterns, ...(override.checks?.endPatterns ?? {}) },
      consistency: { ...policyBase.checks.consistency, ...(override.checks?.consistency ?? {}) },
      checklist: { ...policyBase.checks.checklist, ...(override.checks?.checklist ?? {}) },
    }),
    batches: batchesConfigSchema.parse({ ...base.batches, ...(override.batches ?? {}) }),
    environment: environmentConfigSchema.parse({
      ...policyBase.environment,
      ...(override.environment ?? {}),
      checks: override.environment?.checks ?? policyBase.environment.checks,
    }),
    principles: principlesConfigSchema.parse({
      ...base.principles,
      ...(override.principles ?? {}),
      // The rule list is replaced rather than merged: a half-applied principle
      // set would be harder to audit than either the old list or the new one.
      rules: override.principles?.rules ?? base.principles.rules,
    }),
    publish: publishConfigSchema.parse({ ...policyBase.publish, ...(override.publish ?? {}) }),
    spec: specConfigSchema.parse({ ...policyBase.spec, ...(override.spec ?? {}) }),
    context: contextConfigSchema.parse({ ...policyBase.context, ...(override.context ?? {}) }),
    identity: identityConfigSchema.parse({
      ...policyBase.identity,
      ...(override.identity ?? {}),
      cardCheck: { ...policyBase.identity.cardCheck, ...(override.identity?.cardCheck ?? {}) },
    }),
    repositoryRoots: [...base.repositoryRoots, ...override.repositoryRoots],
    agents,
    workflows,
    sources: [...base.sources, ...(override.sources ?? [])],
    // Trust is decided once the whole chain is merged; a later layer must not be
    // able to inherit an approval given to an earlier one.
    untrusted: base.untrusted,
    promptOverrides: base.promptOverrides,
    conflictFixOverrides: [...new Set([
      ...(base.conflictFixOverrides ?? []),
      ...Object.keys(override.agents['conflict-fix'] ?? {}) as Array<keyof AgentDefinition>,
    ])],
  }
}

export function readConfig(path: string): UserConfig & { sources: string[] } {
  // The composer can now check configuration before an explicit run. Never
  // block the Host reading a pipe/device or an oversized project file.
  const stat = statSync(path)
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('Expected a regular Helios configuration file up to 4 MiB.')
  const parsed = userConfigSchema.parse(load(readFileSync(path, 'utf8'), { filename: path }) ?? {})
  return { ...parsed, sources: [path] }
}

function initialConfig(language: HeliosLanguage): ResolvedConfig {
  return { checks: checksConfigSchema.parse({}), principles: principlesConfigSchema.parse({}), batches: batchesConfigSchema.parse({}), environment: environmentConfigSchema.parse({}), publish: publishConfigSchema.parse({}), spec: specConfigSchema.parse({}), context: contextConfigSchema.parse({}), identity: identityConfigSchema.parse({}), repositoryRoots: [], agents: language === 'en' ? defaultAgentsEn : defaultAgents, conflictFixOverrides: [], workflows: { default: defaultWorkflow }, sources: ['built-in'], untrusted: [], promptOverrides: [] }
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

/**
 * Make a project's executable and discovery settings inert until approved.
 *
 * A repository can ship `.helios.yml`; without this step, cloning it and
 * running Helios would execute whatever script the repository points at, or
 * extend discovery into unrelated local repositories. The approval lives in the
 * user's trust store and is pinned to the exact value, so editing the command or
 * root list later needs a new decision rather than inheriting the old one. The
 * affected features are switched off, or the project roots are dropped, instead
 * of silently falling back to a different program or scope.
 */
function applyProjectTrust(config: ResolvedConfig, projectRoot: string, declared: ProjectExecution[]): ResolvedConfig {
  if (!declared.length) return config
  const untrusted = untrustedExecution(projectRoot, declared)
  if (!untrusted.length) return config
  let next = config
  for (const setting of untrusted) {
    switch (setting.surface) {
      case 'context.command':
      case 'context.cwd':
      case 'context.project':
        next = { ...next, context: { ...next.context, enabled: false, command: [], cwd: '{workspace}', project: 'default' } }
        break
      case 'identity.cardCheck.command':
      case 'identity.cardCheck.project':
        next = { ...next, identity: { ...next.identity, cardCheck: { ...next.identity.cardCheck, enabled: false, command: [], project: 'default' } } }
        break
      case 'spec.cli':
        next = { ...next, spec: { ...next.spec, enabled: false, cli: 'lark-cli' } }
        break
      case 'publish.cli':
        next = { ...next, publish: { ...next.publish, mode: 'off', cli: 'lark-cli' } }
        break
      case 'environment.checks':
        next = { ...next, environment: { ...next.environment, enabled: false, checks: [] } }
        break
      case 'repositoryRoots':
        // Untrusted project roots are removed from the merge before this step;
        // keeping the case here makes the declared setting visible in `untrusted`.
        break
    }
  }
  return { ...next, untrusted }
}

export function loadResolvedConfig(cwd: string, explicitPath?: string, language: HeliosLanguage = 'zh'): ResolvedConfig {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const globalPath = join(home, 'helios.yml')
  const projectPath = join(cwd, '.helios.yml')
  const paths = explicitPath
    ? [isAbsolute(explicitPath) ? explicitPath : resolve(cwd, explicitPath)]
    : [globalPath, projectPath]
  // The trust store participates in the cache key: approving a command must
  // take effect without touching any YAML file.
  const signature = [...paths, trustStorePath(home)]
  const cached = cachedConfig(signature, language)
  if (cached) return cached
  let config = initialConfig(language)
  let declared: ProjectExecution[] = []
  let projectOverrides: Array<{ agent: string; fields: string[] }> = []
  for (const path of paths) {
    if (!existsSync(path)) continue
    try {
      const layer = readConfig(path)
      let merged = layer
      if (!explicitPath && path === projectPath) {
        // A checkout must not set the rates used to evaluate its own work.
        delete layer.tokenPricesUsdPerMillion
        declared = projectExecution(layer)
        projectOverrides = projectAgentOverrides(layer)
        const untrusted = untrustedExecution(cwd, declared)
        if (untrusted.some(setting => setting.surface === 'repositoryRoots')) {
          // Global roots are already trusted; only the project's additions are
          // dropped, so a rejected project file cannot widen the scan scope.
          merged = { ...layer, repositoryRoots: [] }
        }
      }
      config = mergeConfig(config, merged)
    } catch (error) {
      throw new Error(`Invalid Helios config ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  config = { ...applyProjectTrust(config, cwd, declared), promptOverrides: projectOverrides }
  rememberConfig(signature, language, config)
  return config
}

/**
 * Machine keys are validated as slugs by the zod schema, which the JSON schema
 * subset cannot express (it has no `pattern`). State the rule in the field
 * description so the model sees it while generating structured output instead
 * of learning it from a rejected parse.
 */
const SLUG_HINT = 'Lowercase ASCII slug: only a-z, 0-9 and hyphens, starting with a letter, at most 32 characters (for example order-status). Put the human-readable label, including Chinese text, in name.'
const bounded = (text: string, limit: number): string => `${text} Maximum ${limit} characters.`

export interface OutputSchemaScope {
  /** Include the decision-table contract owned by requirements. */
  contract?: boolean
  /** Include the coverage matrix and interface endpoints owned by design. */
  design?: boolean
  /** Include the gap ledger owned by review. */
  review?: boolean
}

export function outputJsonSchema(outcomes: string[], scope: OutputSchemaScope = {}): ObjectJsonSchema {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      outcome: { type: 'string', enum: outcomes },
      summary: { type: 'string', description: bounded('Short factual stage summary.', OUTPUT_LIMITS.summary) },
      artifact: { type: 'string', description: bounded('Complete Markdown handoff, not only a summary.', OUTPUT_LIMITS.artifact) },
      findings: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
            message: { type: 'string', description: bounded('Actionable finding with trigger, consequence and suggested fix.', OUTPUT_LIMITS.findingMessage) },
            file: { type: 'string', description: bounded('Source file path or concrete configuration, contract, document or error locator.', OUTPUT_LIMITS.findingFile) },
            line: { type: 'integer', description: 'Exact source line when known; required for every code review finding.' },
            code: { type: 'string', description: bounded('Exact relevant source lines. For non-code findings, quote the related configuration, requirement, document or error output instead; never invent an excerpt.', OUTPUT_LIMITS.findingCode) },
            repository: { type: 'string' },
          },
          // Conditional finding rules live in parseOutput: informational notes
          // need no excerpt, while actionable findings require code and a locator.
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
            name: { type: 'string', description: bounded('Concise check name.', OUTPUT_LIMITS.checkName) },
            status: { type: 'string', enum: ['passed', 'failed', 'warning', 'skipped'] },
            command: { type: 'string', description: bounded('Exact successful Shell command for a passed check.', OUTPUT_LIMITS.checkCommand) },
            output: { type: 'string', description: bounded('Key command output only; do not paste a full unbounded log.', OUTPUT_LIMITS.checkOutput) },
            repository: { type: 'string' },
          },
          required: ['name', 'status'],
        },
        default: [],
      },
      repositoryPaths: {
        type: 'array',
        items: { type: 'string', description: bounded('Absolute change-repository path.', OUTPUT_LIMITS.repositoryPath) },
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
            path: { type: 'string', description: bounded('Absolute repository path.', OUTPUT_LIMITS.repositoryPath) },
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
            path: { type: 'string', description: bounded('Absolute counterpart repository path.', OUTPUT_LIMITS.repositoryPath) },
            reference: { type: 'string', description: bounded('Concrete file, interface or symbol read; when the task provides anchors, include at least one of them.', OUTPUT_LIMITS.comparisonReference) },
            detail: { type: 'string', description: bounded('What the comparison showed, including the observed difference or the no-difference conclusion.', OUTPUT_LIMITS.comparisonDetail) },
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
            path: { type: 'string', description: bounded('Absolute baseline or excluded repository path.', OUTPUT_LIMITS.repositoryPath) },
            reason: { type: 'string', description: bounded('Why this repository is not a change target, citing concrete evidence rather than a generic statement.', OUTPUT_LIMITS.exclusionReason) },
          },
          required: ['path', 'reason'],
        },
      },
      ...(scope.contract === false ? {} : { contract: {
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
      } }),
      ...(scope.design === false ? {} : { coverage: {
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
      }, interfaces: {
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
      }, tasks: {
        type: 'array',
        description: 'Design-owned task breakdown for the development stage. Each task charges at least one acceptance criterion and names the ends it touches; every acceptance criterion and every change end needs at least one task.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', description: 'Sequential task id in the T001 form.' },
            title: { type: 'string', description: bounded('One imperative sentence describing the change.', OUTPUT_LIMITS.taskTitle) },
            detail: { type: 'string', description: bounded('Files, symbols and the verification for this task.', OUTPUT_LIMITS.taskDetail) },
            acceptance: { type: 'array', items: { type: 'string' }, description: 'Acceptance criterion ids this task discharges, copied verbatim from the baseline.' },
            ends: { type: 'array', items: { type: 'string' }, description: 'Ends from coverage.cells this task touches; required for every cell marked change.' },
            repository: { type: 'string', description: 'Change repository this task belongs to, when the run has more than one.' },
            dependsOn: { type: 'array', items: { type: 'string' }, description: 'Task ids that must finish first in the same repository; reference earlier ids and form no cycle. Cross-repository ordering belongs in handoff notes, not dependsOn.' },
          },
          required: ['id', 'title'],
        },
      } }),
      ...(scope.review === false ? {} : { gaps: {
        type: 'array',
        description: 'Review-owned rework ledger. When the review asks for changes, one entry per gap between the artifacts and the delivery. The host assigns GAP ids and validates the source reference, so cite real ids.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: {
              type: 'string',
              enum: ['missing', 'partial', 'contradicts', 'unrequested'],
              description: 'missing: the artifacts ask for it and it is absent. partial: present but incomplete or unverified. contradicts: the delivery does something the artifacts rule out. unrequested: extra work the artifacts never asked for.',
            },
            severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
            source: { type: 'string', description: bounded('Where the promise lives: an AC id from the baseline, a task id, coverage:<end>, or spec:/plan: followed by the artifact section.', OUTPUT_LIMITS.gapSource) },
            detail: { type: 'string', description: bounded('What is missing or wrong, and what evidence shows it; specific enough to act on without re-reading the whole artifact.', OUTPUT_LIMITS.gapDetail) },
          },
          required: ['kind', 'source', 'detail'],
        },
      } }),
      acceptanceCriteria: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', description: bounded('Stable criterion id such as AC-001; every later stage must reuse it verbatim.', OUTPUT_LIMITS.criterionId) },
            text: { type: 'string', description: bounded('Requirements must give the full text. Later stages may omit it: the host re-attaches the baseline text for the same id, so report only the status and evidence.', OUTPUT_LIMITS.criterionText) },
            status: { type: 'string', enum: ['pending', 'met', 'unmet', 'not_applicable', 'deferred'], description: 'pending until verified; met when this stage verified it; deferred when a later human or full workflow must verify it; an approved review or passed testing result carrying deferred forces a human approval gate; unmet when it failed; not_applicable when it does not apply to this repository.' },
            evidence: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', enum: ['code', 'review', 'test'] },
                  detail: { type: 'string', description: bounded('Evidence summary or the human verification steps.', OUTPUT_LIMITS.evidenceDetail) },
                  reference: { type: 'string', description: bounded('One locator only: a file path (with optional line), interface, symbol, real test command or test artifact. Never paste stdout, stderr, a stack, a diff or a full log; use checks.output for excerpts and artifact for long Markdown.', OUTPUT_LIMITS.evidenceReference) },
                  repository: { type: 'string' },
                },
                required: ['kind', 'detail'],
              },
              default: [],
            },
          },
          required: scope.contract === false ? ['id', 'status'] : ['id', 'text', 'status'],
        },
        default: [],
      },
    },
    required: ['outcome', 'summary', 'artifact'],
  }
}
