import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { publicRun } from './format.js'
import { isRootAgent, type HeliosService } from './runner.js'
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

export function registerTools(ctx: Context, service: HeliosService, options: ToolOptions = {}): void {
  ctx.tools.register(defineTool({
    name: 'helios_git_diff',
    description: 'Read Git HEAD, status and a bounded textual diff without modifying the repository or following untracked symbolic links. Check complete and warnings; an incomplete diff must not be treated as a complete review.',
    parameters: {},
    output: objectOutput,
    async execute(_args, exec) {
      const agent = requireAgent(exec)
      return json(await captureWorkspaceDiff(agent.session.header.cwd ?? process.cwd(), await service.reviewRange(agent)))
    },
  }), {
    when: ({ agent }) => {
      const cwd = agent.session.header.cwd
      return isRootAgent(ctx, agent) || isHeliosStageAgent(ctx, agent) || isHeliosWorktree(cwd)
        || (cwd ? service.hasRunTarget(agent, cwd) : false)
    },
  })

  ctx.tools.register(defineTool({
    name: 'helios_start',
    description: 'Start a configurable multi-agent software delivery workflow. Use this instead of writing code directly when the task changes the repository. It runs in the background; use helios_status to inspect it. Human approval gates cannot be approved by the model.',
    parameters: {
      task: { type: 'string', required: true, description: 'Complete user task and relevant context' },
      workflow: { type: 'string', description: 'Workflow id; defaults to default' },
      mode: { type: 'string', enum: ['fast', 'standard', 'strict'], description: 'For the default workflow. Fast skips design and review by default. Standard follows the current configuration. Strict defaults to all five stages with approval after design, review and testing. Explicit stage settings take precedence in every mode.' },
    },
    output: objectOutput,
    async execute(args, exec) {
      return publicRun(await service.start(requireAgent(exec), args.task, args.workflow, args.mode))
    },
  }), { when: ({ agent }) => isRootAgent(ctx, agent) && isHeliosStartAllowed(ctx, agent, options.autoDispatch?.() ?? true) })

  ctx.tools.register(defineTool({
    name: 'helios_status',
    description: 'Read the current Helios workflow status, stage, summary and error. Approval, rejection, pause, resume and cancellation are human-only slash commands.',
    parameters: {
      run_id: { type: 'string', description: 'Optional run id; defaults to the latest run in this session' },
    },
    output: objectOutput,
    async execute(args, exec) {
      return publicRun(await service.get(requireAgent(exec), args.run_id))
    },
  }), { when: ({ agent }) => isRootAgent(ctx, agent) })

  ctx.tools.register(defineTool({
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
  }), { when: ({ agent }) => isRootAgent(ctx, agent) })

  ctx.tools.register(defineTool({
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
  }), { when: ({ agent }) => isRootAgent(ctx, agent) })
}
