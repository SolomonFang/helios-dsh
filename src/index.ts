import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { registerCommands } from './commands.js'
import { HeliosService, isRootAgent } from './runner.js'
import { registerTools } from './tools.js'
import type { ConfigProfile, DeliveryMode } from './domain.js'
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
  language: Volatile<LanguageSetting>
  defaultMode: Volatile<DeliveryMode>
  profile: Volatile<'yaml' | ConfigProfile>
  worktreeIsolation: Volatile<boolean>
  requireWorktreeIsolation: Volatile<boolean>
  projectRegistry: Volatile<string>
  maxConcurrentRuns: Volatile<number>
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
  language: z.union(['auto', 'zh', 'en'] as const).default('auto').volatile(),
  defaultMode: z.union(['fast', 'standard', 'strict'] as const).default('standard').volatile(),
  profile: z.union(['yaml', 'minimal', 'team'] as const).default('yaml').volatile(),
  worktreeIsolation: z.boolean().default(true).volatile(),
  requireWorktreeIsolation: z.boolean().default(false).volatile(),
  projectRegistry: z.string().default('').volatile(),
  maxConcurrentRuns: z.number().min(1).default(2).volatile(),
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
})

const AUTO_DISPATCH_GUIDANCE = `Helios multi-agent delivery is available. When the user asks for a substantial software delivery task that benefits from requirements analysis, technical design, implementation, review and testing, first analyze the requirement, then call helios_start once to create its requirement card with the complete original task and relevant context. Before calling helios_start, you MUST obtain two confirmed inputs from the user: (1) role — the current user's role, one of frontend, backend or fullstack; different roles get different task scopes and stage instructions, so never assume fullstack; (2) base_branch — the local branch this delivery must be based on; the isolated worktree is cut from that branch and must not default to the currently checked-out branch. If the user has not stated either value, ask a concise question and wait for the answer before starting; never invent or silently default them. Also extract the requirement-card fields requirement_id, iteration_id, requirement_title and platform from the user's requirement; use read-only requirement/PRD queries to confirm them when available, ask the user if key fields are missing or conflicting, and never invent values. Pass role, base_branch, the extracted fields and the original task to helios_start; omit the identity fields only when the requirement genuinely has no ids. Do not require the user to type a slash command.

Do not start Helios for ordinary Q&A, repository explanation, a small direct edit, a single command, or when the user explicitly asks you to handle the task directly. Use the default workflow unless the user explicitly requests another configured workflow; use helios_list with kind=workflows to discover valid ids and never invent one. For the default workflow, the delivery mode may be selected per session in the UI, and the configured global default applies only when the session has no selection. Honor a delivery mode the user explicitly requests in the current message by passing it as mode; otherwise omit mode so the host uses the session selection and global default. Do not independently grade the task or substitute another mode for the session selection. Fast and strict modes do not apply to custom workflows. Before starting, use helios_status when a similar run may already exist and never start a duplicate task; independent tasks may run concurrently or enter the global queue. Once started, briefly tell the user which workflow and delivery mode are running and that the card will show progress and any required human approval. Do not approve, reject, pause, resume, retry, skip or cancel on the user's behalf unless they explicitly request that exact control action.`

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
  registerChineseWritingGuidance(ctx.systemPrompt)
  const service = new HeliosService(ctx, {
    language: () => detectLanguage(config.language.get()),
    ...(config.configPath ? { configPath: config.configPath } : {}),
    repositoryRoots: () => config.repositoryRoots.get().split(/\r?\n/).map(path => path.trim()).filter(Boolean),
    promptFor: (id) => AGENT_IDS.includes(id as BuiltinAgentId) ? config[`${id as BuiltinAgentId}Prompt`].get() : '',
    enabledFor: (id) => AGENT_IDS.includes(id as BuiltinAgentId) ? config[`${id as BuiltinAgentId}Enabled`].get() : undefined,
    defaultMode: () => config.defaultMode.get(),
    profile: () => {
      const selected = config.profile.get()
      return selected === 'minimal' || selected === 'team' ? selected : undefined
    },
    isolationEnabled: () => config.worktreeIsolation.get(),
    isolationRequired: () => config.requireWorktreeIsolation.get(),
    projectRegistry: () => config.projectRegistry.get(),
    maxConcurrentRuns: () => config.maxConcurrentRuns.get(),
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
export { PreviewManager } from './preview.js'
export type { AgentDefinition, ConfigProfile, ResolvedConfig, RunSnapshot, WorkflowDefinition } from './domain.js'
