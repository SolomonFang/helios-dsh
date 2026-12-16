import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { publicRun } from './format.js'
import type { RequirementIdentityInput } from './identity.js'
import { isRootAgent, sessionCwd, type HeliosService } from './runner.js'
import { captureWorkspaceDiff } from './revision.js'

export interface ToolOptions {
  /** Whether the profile allows the model to dispatch runs without the Helios mode. */
  autoDispatch?: () => boolean
}

interface PresetReader {
  presetForSession(session: unknown): string | null
}

/**
 * Resolve the session's current preset.
 *
 * The durable header records the preset at creation; switching the mode later
 * appends `agent-preset/selected`, so the header alone can be stale. The
 * registry exposes the latest selection synchronously.
 */
export function currentPreset(ctx: Context, agent: Agent): string | undefined {
  const reader = ctx.get('agentPresets') as PresetReader | undefined
  try {
    return reader?.presetForSession(agent.session) ?? agent.session.header.agentPreset
  } catch {
    return agent.session.header.agentPreset
  }
}

/** `helios` starts a run; only that mode or the explicit auto-dispatch setting may. */
export function isHeliosStartAllowed(ctx: Context, agent: Agent, autoDispatch: boolean): boolean {
  return autoDispatch || currentPreset(ctx, agent) === 'helios'
}

function isHeliosStageAgent(ctx: Context, agent: Agent): boolean {
  const preset = currentPreset(ctx, agent)
  return preset === 'helios' || (preset?.startsWith('helios-') ?? false)
}

function isHeliosWorktree(cwd: string | undefined): boolean {
  if (!cwd) return false
  const root = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'helios-worktrees')
  return cwd === root || cwd.startsWith(`${root}${sep}`)
}

const objectOutput = {
  schema: { type: 'json' },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
} as const

function json(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function requireAgent(exec: { agent?: Agent }): Agent {
  if (!exec.agent) throw new Error('Helios tools require an active agent.')
  return exec.agent
}

export interface ToolRegistration {
  tools: AgentToolRegistry
  sync: (agent: Agent) => void
  syncAll: () => void
}

export function registerTools(ctx: Context, service: HeliosService, options: ToolOptions = {}): ToolRegistration {
  const tools = new AgentToolRegistry()
  // Tool visibility is a per-Agent decision now. Recompute it at load, when an
  // Agent is created, when its preset or working directory changes, and before
  // each model step so run targets that appeared or disappeared are reflected.
  const last = new WeakMap<Agent, string>()
  const sync = (agent: Agent): void => {
    const names: string[] = []
    if (isRootAgent(ctx, agent)) {
      names.push('helios_git_diff', 'helios_status', 'helios_list', 'helios_artifact')
      if (isHeliosStartAllowed(ctx, agent, options.autoDispatch?.() ?? true)) names.push('helios_start')
    } else {
      const cwd = sessionCwd(ctx, agent)
      if (isHeliosStageAgent(ctx, agent) || isHeliosWorktree(cwd) || (cwd ? service.hasRunTarget(agent, cwd) : false)) {
        names.push('helios_git_diff')
      }
    }
    names.sort()
    const signature = names.join('\0')
    if (last.get(agent) === signature) return
    last.set(agent, signature)
    tools.set(agent, names)
  }
  const syncAll = (): void => { for (const agent of ctx.agents.list()) sync(agent) }
  ctx.on('agent/created', ({ agent }) => { sync(agent) })
  ctx.on('session/event', (session, event) => {
    const type = event.type as string
    if (type !== 'agent-preset/selected' && type !== 'workspace-root/change') return
    const agent = ctx.agents.get(session.id)
    if (agent) sync(agent)
  })
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    sync(agent)
    return next()
  })

  ctx.effect(() => tools.register(defineTool({
    name: 'helios_git_diff',
    description: 'Read Git HEAD, status and a bounded textual diff without modifying the repository or following untracked symbolic links. Check complete and warnings; an incomplete diff must not be treated as a complete review.',
    parameters: {},
    output: objectOutput,
    async execute(_args, exec) {
      const agent = requireAgent(exec)
      return json(await captureWorkspaceDiff(sessionCwd(ctx, agent), await service.reviewRange(agent)))
    },
  })), 'helios:helios_git_diff')

  ctx.effect(() => tools.register(defineTool({
    name: 'helios_start',
    description: 'Analyze the user requirement first, then create its requirement card and start the multi-agent software delivery workflow. Before calling, extract the key requirement-card fields (requirement_id, iteration_id, requirement_title, platform); use read-only requirement/PRD queries to confirm them when available and never invent unknown values. Pass those fields together with the complete original task. Omit the identity fields only when the requirement genuinely has no ids. Use this instead of writing code directly when the task changes the repository. It runs in the background; use helios_status to inspect it. Human approval gates cannot be approved by the model.',
    parameters: {
      task: { type: 'string', required: true, description: 'Complete user task and relevant context' },
      requirement_id: { type: 'string', description: 'Requirement number extracted from the user requirement, e.g. er-212158. Supply together with iteration_id and requirement_title.' },
      iteration_id: { type: 'string', description: 'Six-digit iteration number extracted from the user requirement, e.g. 270115. Supply together with requirement_id and requirement_title.' },
      requirement_title: { type: 'string', description: 'Requirement title analyzed from the user requirement, without inventing or paraphrasing the business meaning.' },
      platform: { type: 'string', description: 'Platform or end named by the requirement, e.g. APP, 中控 后端, H5.' },
      workflow: { type: 'string', description: 'Workflow id; defaults to default' },
      mode: { type: 'string', enum: ['fast', 'standard', 'strict'], description: 'For the default workflow. Fast skips design and review by default. Standard follows the current configuration. Strict defaults to all five stages with approval after design, review and testing. Explicit stage settings take precedence in every mode.' },
    },
    output: objectOutput,
    async execute(args, exec) {
      const identity: RequirementIdentityInput | undefined = args.requirement_id || args.iteration_id || args.requirement_title || args.platform
        ? {
            ...(args.requirement_id ? { requirementId: args.requirement_id } : {}),
            ...(args.iteration_id ? { iterationId: args.iteration_id } : {}),
            ...(args.requirement_title ? { title: args.requirement_title } : {}),
            ...(args.platform ? { platform: args.platform } : {}),
          }
        : undefined
      const started = identity
        ? await service.start(requireAgent(exec), args.task, args.workflow, args.mode, identity)
        : await service.start(requireAgent(exec), args.task, args.workflow, args.mode)
      return publicRun(started)
    },
  })), 'helios:helios_start')

  ctx.effect(() => tools.register(defineTool({
    name: 'helios_status',
    description: 'Read the current Helios workflow status, stage, summary and error. Approval, rejection, pause, resume and cancellation are human-only slash commands.',
    parameters: {
      run_id: { type: 'string', description: 'Optional run id; defaults to the latest run in this session' },
    },
    output: objectOutput,
    async execute(args, exec) {
      return publicRun(await service.get(requireAgent(exec), args.run_id))
    },
  })), 'helios:helios_status')

  ctx.effect(() => tools.register(defineTool({
    name: 'helios_list',
    description: 'List effective Helios agents, workflows, or runs in the current session.',
    parameters: {
      kind: { type: 'string', enum: ['agents', 'workflows', 'runs'], required: true },
    },
    output: objectOutput,
    async execute(args, exec) {
      const agent = requireAgent(exec)
      if (args.kind === 'runs') {
        return { runs: (await service.listRuns(agent)).map(publicRun) }
      }
      const config = service.config(agent)
      return json(args.kind === 'agents' ? { agents: config.agents, sources: config.sources } : { workflows: config.workflows, sources: config.sources })
    },
  })), 'helios:helios_list')

  ctx.effect(() => tools.register(defineTool({
    name: 'helios_artifact',
    description: 'Read a structured Markdown artifact produced by an Helios workflow stage.',
    parameters: {
      stage: { type: 'string', description: 'Stage id; defaults to the current stage' },
      run_id: { type: 'string', description: 'Optional run id; defaults to the latest run' },
    },
    output: objectOutput,
    async execute(args, exec) {
      const run = await service.get(requireAgent(exec), args.run_id)
      const stage = args.stage ?? run.currentStage
      const output = run.stages[stage]?.history.findLast((execution) => execution.output)?.output
      if (!output) throw new Error(`No artifact for stage ${stage}.`)
      return json({ runId: run.id, stage, ...output })
    },
  })), 'helios:helios_artifact')

  ctx.tools.include(tools)
  syncAll()
  return { tools, sync, syncAll }
}
