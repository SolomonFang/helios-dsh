import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type Schema from '@deepseek-ai/schemastery'
import { registerCommands } from './commands.js'
import { HeliosService, isRootAgent } from './runner.js'
import { registerTools } from './tools.js'
import type { ConfigProfile, DeliveryMode, UserRole } from './domain.js'
import { detectLanguage } from './i18n.js'
import type { LanguageSetting } from './language.js'
import { registerChineseWritingGuidance } from './guidance.js'

export const name = 'helios'
export const inject = ['agents', 'commands', 'tools', 'subagents', 'sessionPersistence', 'systemPrompt']

export const AGENT_IDS = ['requirements', 'design', 'development', 'review', 'testing'] as const
export type BuiltinAgentId = typeof AGENT_IDS[number]

export interface Config {
  configPath: string
  repositoryRoots: Volatile<string>
  autoDispatch: Volatile<boolean | null>
  evaluationTools: Volatile<boolean>
  language: Volatile<LanguageSetting>
  /** @deprecated Legacy field kept for stored profile compatibility; unused. */
  defaultMode: Volatile<DeliveryMode>
  /** @deprecated Legacy field kept for stored profile compatibility; unused. */
  profile: Volatile<'yaml' | ConfigProfile>
  defaultRole: Volatile<'' | UserRole>
  worktreeIsolation: Volatile<boolean>
  requireWorktreeIsolation: Volatile<boolean>
  projectRegistry: Volatile<string>
  maxConcurrentRuns: Volatile<number>
  maxConcurrentRunsPerWorkspace: Volatile<number>
  maxConcurrentIntegrations: Volatile<number>
  maxConcurrentBootstraps: Volatile<number>
  requirementsPrompt: Volatile<string>
  designPrompt: Volatile<string>
  developmentPrompt: Volatile<string>
  reviewPrompt: Volatile<string>
  testingPrompt: Volatile<string>
  conflictFixPrompt: Volatile<string>
  requirementsEnabled: Volatile<boolean | undefined>
  designEnabled: Volatile<boolean | undefined>
  developmentEnabled: Volatile<boolean | undefined>
  reviewEnabled: Volatile<boolean | undefined>
  testingEnabled: Volatile<boolean | undefined>
}

const stageOverride = () => z.boolean().volatile()

export const Config = z.object({
  configPath: z.string().default(''),
  repositoryRoots: z.string().default('').volatile(),
  autoDispatch: z.boolean().default(false).volatile(),
  evaluationTools: z.boolean().default(false).volatile(),
  language: z.union(['auto', 'zh', 'en'] as const).default('auto').volatile(),
  defaultMode: z.union(['fast', 'standard', 'strict'] as const).default('standard').volatile(),
  profile: z.union(['yaml', 'minimal', 'team'] as const).default('yaml').volatile(),
  defaultRole: z.union(['', 'frontend', 'backend', 'fullstack'] as const).default('').volatile(),
  worktreeIsolation: z.boolean().default(true).volatile(),
  requireWorktreeIsolation: z.boolean().default(false).volatile(),
  projectRegistry: z.string().default('').volatile(),
  maxConcurrentRuns: z.number().min(1).default(2).volatile(),
  maxConcurrentRunsPerWorkspace: z.number().min(0).default(0).volatile(),
  maxConcurrentIntegrations: z.number().min(1).default(1).volatile(),
  maxConcurrentBootstraps: z.number().min(1).default(2).volatile(),
  requirementsPrompt: z.string().default('').volatile(),
  designPrompt: z.string().default('').volatile(),
  developmentPrompt: z.string().default('').volatile(),
  reviewPrompt: z.string().default('').volatile(),
  testingPrompt: z.string().default('').volatile(),
  conflictFixPrompt: z.string().default('').volatile(),
  requirementsEnabled: stageOverride(),
  designEnabled: stageOverride(),
  developmentEnabled: stageOverride(),
  reviewEnabled: stageOverride(),
  testingEnabled: stageOverride(),
}) as unknown as Schema<Config>

const AUTO_DISPATCH_GUIDANCE = `Helios multi-agent delivery is available for internal software delivery tasks. When the user asks for a substantial software delivery task that benefits from requirements analysis, technical design, implementation, review and testing, call helios_start once to start the workflow with the complete original task and relevant context. Start inputs: role (frontend, backend, or fullstack) and base_branch (local base branch). Omit role and base_branch unless the user explicitly stated them in the current message: the host uses the session start bar selections in the composer tool row, plus the configured default role for role. If the host reports a missing role or base_branch, ask the user only for what is missing and never guess or default to the current branch. Also extract the requirement-card fields requirement_id, iteration_id (6 digits), requirement_title and platform from the user's requirement; use read-only requirement/PRD queries to confirm them when available, ask the user if key fields are missing or conflicting, and never invent values. Omit the identity fields only when the requirement genuinely has no ids. Do not require the user to type a slash command.

Do not start Helios for ordinary Q&A, repository explanation, a small direct edit, a single command, or when the user explicitly asks you to handle the task directly. Use the default workflow unless the user explicitly requests another configured workflow; use helios_list with kind=workflows to discover valid ids and never invent one. Before starting, use helios_status when a similar run may already exist and never start a duplicate task; independent tasks may run concurrently or enter the global queue. Once started, briefly tell the user which workflow is running and that the card will show progress and any required human approval. Do not approve, reject, pause, resume, retry, skip or cancel on the user's behalf unless they explicitly request that exact control action.`

/**
 * Auto-dispatch guidance belongs to the root session that owns helios_start.
 * Stage subagents receive the global system-prompt layer but have no
 * helios_start tool, so the guidance must stay empty for them.
 */
export function autoDispatchText(ctx: Context, config: Config, sessionId: Parameters<Context['agents']['get']>[0] | undefined): string {
  if (!config.autoDispatch.get() || !sessionId) return ''
  const agent = ctx.agents.get(sessionId)
  return agent !== undefined && isRootAgent(ctx, agent) ? AUTO_DISPATCH_GUIDANCE : ''
}

export function apply(ctx: Context, config: Config): void {
  registerChineseWritingGuidance(ctx)
  const service = new HeliosService(ctx, {
    language: () => detectLanguage(config.language.get()),
    ...(config.configPath ? { configPath: config.configPath } : {}),
    repositoryRoots: () => config.repositoryRoots.get().split(/\r?\n/).map(path => path.trim()).filter(Boolean),
    promptFor: (id) => AGENT_IDS.includes(id as BuiltinAgentId) ? config[`${id as BuiltinAgentId}Prompt`].get() : '',
    enabledFor: (id) => AGENT_IDS.includes(id as BuiltinAgentId) ? config[`${id as BuiltinAgentId}Enabled`].get() : undefined,
    defaultRole: () => config.defaultRole.get() || undefined,
    isolationEnabled: () => config.worktreeIsolation.get(),
    isolationRequired: () => config.requireWorktreeIsolation.get(),
    projectRegistry: () => config.projectRegistry.get(),
    maxConcurrentRuns: () => config.maxConcurrentRuns.get(),
    maxConcurrentRunsPerWorkspace: () => config.maxConcurrentRunsPerWorkspace.get(),
    maxConcurrentIntegrations: () => config.maxConcurrentIntegrations.get(),
    maxConcurrentBootstraps: () => config.maxConcurrentBootstraps.get(),
    conflictFixPrompt: () => config.conflictFixPrompt.get(),
  })
  registerCommands(ctx, service)
  registerTools(ctx, service, { autoDispatch: () => Boolean(config.autoDispatch.get()) })
  ctx.systemPrompt.section({
    name: 'helios:auto-dispatch',
    order: 650,
    text: context => autoDispatchText(ctx, config, context.session?.id),
  })
}

export { defaultDeliveryGates, HeliosService } from './runner.js'
export type { GateContext, PolicyGate } from './core/gate-pipeline.js'
export { defaultBeforeStageHooks, defaultIntakeHooks } from './runner.js'
export type { BeforeStageHook, BeforeStageHookContext, IntakeHook, IntakeHookContext } from './intake/hooks.js'
export type { StageKind } from './stage-kind.js'
export { loadResolvedConfig } from './config.js'
export { buildDeliverySummary, commandWithRunId } from './format.js'
export { discoverRepositories } from './repository.js'
export type { DiscoveredRepository, RepositoryDiscovery } from './repository.js'
export { emptyProjectRegistry, parseProjectRegistry, serializeProjectRegistry } from './project-schema.js'
export type { ProjectRegistry, RecentRepository, RepositoryRecord, RepositoryProfile } from './project-schema.js'
export { discoverRecentRepositories, enrichRepositoryDiscovery, findRepositoryRecord, inspectRepositoryLocation } from './projects.js'
export { prepareRepositoryTarget } from './target-setup.js'
export type { AgentDefinition, ConfigProfile, ResolvedConfig, RunSnapshot, WorkflowDefinition } from './domain.js'
