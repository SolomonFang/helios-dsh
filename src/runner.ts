import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { type Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent'
import { agentStopDetail, errorMessage } from './agent-failure.js'
import { aggregateRepositoryOutputs, AmbiguousRepositoryOutcomes, type AggregatedStageOutput } from './aggregate.js'
import { deliveryCommitMessage, deliveryRequirementId } from './delivery.js'
import { stageArtifactDirectory, writeRunContextArtifact, writeStageArtifact } from './artifacts.js'
import { buildStagePrompt } from './prompt.js'
import { acceptanceBaseline, changeRepositoryPaths, staleCodeEvidence, validateEvidence } from './evidence.js'
import { workflowForMode } from './workflow-mode.js'
export { stageArtifactDirectory, stageArtifactPath } from './artifacts.js'
export { validateEvidence } from './evidence.js'
export { workflowForMode } from './workflow-mode.js'
import { loadResolvedConfig, outputJsonSchema, resolveConflictFixAgent } from './config.js'
import { deliveryModeSchema, workflowDefinitionSchema, type AgentDefinition, type DeliveryMode, type ExternalContext, type IdentityConfig, type RepositoryExecution, type RunIdentity, type RepositoryTarget, type RunSnapshot, type StageBatch, type StageExecution, type StageOutput, type WorkflowDefinition, type WorkflowStage } from './domain.js'
import type { RunCenterItem } from './format.js'
import { captureRevision, captureWorkspaceBaseline } from './revision.js'
import { expandBranchCandidates, findIssueNumber, parseIdentityInput, parseRequirementIdentity, type ParsedIdentity, type RequirementIdentityInput } from './identity.js'
import { runGitResult } from './git.js'
import { normalizeUserRole } from './roles.js'
import { checkRequirementCard } from './card-check.js'
import { collectSpec, fetchDoc } from './spec.js'
import { isDeliveryCheckStage, isDesignStage, isDevelopmentStage, isRequirementsStage, isReviewStage, isTestingStage } from './stage-kind.js'
import { fetchExternalContext } from './external-context.js'
import { parseOutput } from './stage-output.js'
import { bindPassedChecksToHost } from './execution-evidence.js'
import { captureChildEvents, type ChildEventCapture } from './child-events.js'
import { applyClarificationAnswers, formatClarificationFeedback, withClarificationRecord } from './clarify.js'
import { discoverRepositories as discoverRepositoriesFromRoots } from './repository.js'
import { discoverRecentRepositories, enrichRepositoryDiscovery, findRepositoryRecord, inspectRepositoryLocation } from './projects.js'
import { parseProjectRegistry, type ProjectRegistry, type RecentRepository } from './project-schema.js'
import { checkpointDelivery, localBranchHead, normalizeBaseBranch, removeRepositoryTargets } from './isolation.js'
import { prepareRunTargets, primaryRepositoryTarget } from './target-preparation.js'
import { PreviewManager, type PreviewSnapshot } from './preview.js'
import { abortRun, completeConflictFix, mergeRun, rebaseRun, reconcileInterruptedIntegration, refreshBranchLists, refreshChanges, revalidateRun, resolveConflictWithAgent, startConflictFix, type FixResolution, type FixRunner, type IntegrationDependencies } from './integration.js'
import { historicalFileDiff, type FileDiffQuery } from './historical-diff.js'
import { RunConflictError, RunStore, type RunQuery } from './run-store.js'
import { approvalGateApplies, isTestingStageId } from './verification.js'
import { pick, type HeliosLanguage } from './language.js'
import { assistantText, flagUnverifiedCrossEnd, mapConcurrent, normalizeFeedback, pauseInterruptedStage, transition } from './workflow-helpers.js'
import { enforceContractGate, enforceDesignConsistency, enforceDesignGates, enforcePrinciples, enforceRequirementsChecklist, enforceReviewCrossCheck, enforceReviewGaps, type StageGateContext } from './stage-gates.js'
import { mergeBatchOutputs, planBatches, reworkTaskIds, taskPlanHash, type BatchOutput, type BatchPlan, type BatchProgress } from './batches.js'
import { approveApproval, changedCheckpoint, rejectApproval, skipTesting, type ApprovalContext } from './approval.js'
export { pauseInterruptedStage } from './workflow-helpers.js'
export type { InterruptionReason } from './workflow-helpers.js'

const maxStageHistory = 50

interface ActiveRun {
  parent: Agent
  controller: AbortController
  reason?: 'pause' | 'cancel' | 'timeout'
  redrive: boolean
  done: Promise<void>
}

export interface HeliosRuntimeOptions {
  configPath?: string
  language?: () => HeliosLanguage
  repositoryRoots?: () => string[]
  promptFor?: (agentId: string) => string
  enabledFor?: (stageId: string) => boolean | undefined
  defaultMode?: () => DeliveryMode
  isolationEnabled?: () => boolean
  isolationRequired?: () => boolean
  projectRegistry?: () => string
  maxConcurrentRuns?: () => number
  conflictFixPrompt?: () => string
}

/** Input collected before entering the delivery chain: operator role, base branch and optional card identity. */
export interface StartRunInput extends RequirementIdentityInput {
  role?: string
  baseBranch?: string
}

function cwdOf(agent: Agent): string {
  return agent.session.header.cwd ?? process.cwd()
}

/**
 * Read the session's effective working directory.
 *
 * `header.cwd` only records the directory the session was created in. A
 * subagent activation or Host workspace move that starts elsewhere — an
 * isolated Helios worktree, or a different project selected for the Session —
 * commits a `workspace-root/change` event afterwards, and tools must follow
 * that projection. Reading the header instead makes `helios_git_diff` inspect
 * the original repository and report an empty diff as `complete: true` while
 * the delivery sits in the worktree.
 */
export function sessionCwd(ctx: Context, agent: Agent): string {
  try {
    const workingDirectory = ctx.get('workingDirectory') as { get(session: unknown): string } | undefined
    const current = workingDirectory?.get(agent.session)
    if (current) return current
  } catch {
    // Sessions without a working-directory projection still have a header cwd.
  }
  return cwdOf(agent)
}

export function isRootAgent(ctx: Context, agent: Agent): boolean {
  try {
    return ctx.subagents.rootOf(agent).session.id === agent.session.id
  } catch {
    return false
  }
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

export class HeliosService extends TypertRemoteService {
  static inject = ['subagents', 'sessionPersistence']

  readonly store = new RunStore()
  private readonly active = new Map<string, ActiveRun>()
  private readonly parents = new Map<string, Agent>()
  private readonly queues = new Map<string, Promise<void>>()
  private readonly fixes = new Map<string, AbortController>()
  private readonly preflights = new Map<string, { run: RunSnapshot; done: Promise<void> }>()
  private readonly preflightDone = new Set<string>()
  private readonly previews = new PreviewManager()
  private stopping = false

  constructor(ctx: Context, private readonly options: HeliosRuntimeOptions = {}) {
    super(ctx, 'helios')
    ctx.effect(() => () => {
      this.stopping = true
      for (const entry of this.active.values()) entry.controller.abort()
      for (const controller of this.fixes.values()) controller.abort()
      this.fixes.clear()
      this.preflights.clear()
      this.preflightDone.clear()
      this.previews.stopAll()
      this.store.close()
    })
  }

  language(): HeliosLanguage {
    return this.options.language?.() ?? 'zh'
  }

  /**
   * The delivery mode selected for this session, with the global default used
   * only when the session has no explicit choice.
   */
  sessionDeliveryMode(agent: Agent): { selected: DeliveryMode | null; defaultMode: DeliveryMode } {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios session settings.')
    return {
      selected: this.store.sessionDeliveryMode(String(agent.session.id)) ?? null,
      defaultMode: this.options.defaultMode?.() ?? 'standard',
    }
  }

  /** Save or clear the current session's delivery mode. */
  setSessionDeliveryMode(agent: Agent, mode: DeliveryMode | null): { selected: DeliveryMode | null; defaultMode: DeliveryMode } {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios session settings.')
    this.store.setSessionDeliveryMode(String(agent.session.id), mode === null ? null : deliveryModeSchema.parse(mode))
    return this.sessionDeliveryMode(agent)
  }

  /** The workspace captured by a run, or the session's current directory for host-level operations. */
  private workspaceFor(agent: Agent, run?: RunSnapshot): string {
    return run?.preflight?.workspace ?? sessionCwd(this.ctx, agent)
  }

  /** Parse the user-owned repository registry; invalid JSON never blocks discovery. */
  projectRegistry(): { registry: ProjectRegistry; error?: string } {
    return parseProjectRegistry(this.options.projectRegistry?.() ?? '')
  }

  private async serialized<T>(agent: Agent, operation: () => Promise<T>): Promise<T> {
    const sessionId = String(agent.session.id)
    const previous = this.queues.get(sessionId) ?? Promise.resolve()
    let release = () => {}
    const current = new Promise<void>((resolve) => { release = resolve })
    const tail = previous.catch(() => {}).then(() => current)
    this.queues.set(sessionId, tail)
    await previous.catch(() => {})
    try {
      return await operation()
    } finally {
      release()
      if (this.queues.get(sessionId) === tail) this.queues.delete(sessionId)
    }
  }

  /** Resolve configuration from the run workspace, or the session's current directory. */
  config(agent: Agent, workspace: string = sessionCwd(this.ctx, agent)) {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios configuration.')
    const resolved = structuredClone(loadResolvedConfig(workspace, this.options.configPath, this.language()))
    resolved.repositoryRoots.push(...(this.options.repositoryRoots?.() ?? []))
    for (const [id, definition] of Object.entries(resolved.agents)) {
      const prompt = this.options.promptFor?.(id).trim()
      if (prompt) definition.instructions = `${definition.instructions}\n${prompt}`
    }
    for (const [workflowId, workflow] of Object.entries(resolved.workflows)) {
      for (const [stageId, stage] of Object.entries(workflow.stages)) {
        stage.enabled = this.options.enabledFor?.(stageId) ?? stage.enabled
      }
      try {
        resolved.workflows[workflowId] = workflowDefinitionSchema.parse(workflow)
      } catch (error) {
        throw new Error(`Invalid effective workflow ${workflowId} after Profile overrides: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return resolved
  }

  async start(agent: Agent, task: string, workflowId = 'default', mode?: DeliveryMode, intake?: StartRunInput): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot start another Helios workflow.')
      if (!task.trim()) throw new Error('Task must not be empty.')
      if (task.length > 100000) throw new Error('Task exceeds 100,000 characters.')
      const language = this.language()
      const rawRole = typeof intake?.role === 'string' ? intake.role.trim() : ''
      if (!rawRole) {
        throw new Error(pick(language,
          '进入 Helios 开发链前必须确认当前用户角色（前端 frontend、后端 backend、全栈 fullstack）。请先询问用户，不要自行假定。',
          'Confirm the current user role (frontend, backend or fullstack) before starting the Helios delivery chain. Ask the user; never assume it.',
        ))
      }
      const role = normalizeUserRole(rawRole)
      if (!role) {
        throw new Error(pick(language,
          `无效的用户角色：${rawRole}。请使用 frontend（前端）、backend（后端）或 fullstack（全栈）。`,
          `Invalid user role: ${rawRole}. Use frontend, backend or fullstack.`,
        ))
      }
      const rawBranch = typeof intake?.baseBranch === 'string' ? intake.baseBranch.trim() : ''
      if (!rawBranch) {
        throw new Error(pick(language,
          '进入 Helios 开发链前必须确认本次基于哪个分支开发（base_branch）。请先询问用户，不要默认当前分支。',
          'Confirm which branch this run should be based on (base_branch) before starting the Helios delivery chain. Ask the user; never assume the current branch.',
        ))
      }
      const baseBranch = normalizeBaseBranch(rawBranch)
      if (!baseBranch) {
        throw new Error(pick(language,
          `无效的基线分支名：${rawBranch}。请提供本地分支名，例如 main 或 release/260100。`,
          `Invalid base branch name: ${rawBranch}. Supply a local branch name such as main or release/260100.`,
        ))
      }
      const sessionMode = workflowId === 'default' && currentPreset(this.ctx, agent) === 'helios'
        ? this.store.sessionDeliveryMode(String(agent.session.id))
        : undefined
      const selectedMode = deliveryModeSchema.parse(mode ?? sessionMode ?? (workflowId === 'default' ? this.options.defaultMode?.() ?? 'standard' : 'standard'))
      if (workflowId !== 'default' && mode && mode !== 'standard') {
        throw new Error('Fast and strict modes are only available with the default workflow; custom workflows keep their configured transitions.')
      }
      await this.store.ensureLoaded(agent)
      const duplicate = this.store.list(String(agent.session.id)).find(run =>
        ['queued', 'running', 'waiting_approval', 'paused'].includes(run.status) && run.task === task.trim(),
      )
      if (duplicate) {
        throw new Error(`An active run already exists for this task: ${duplicate.id} (${duplicate.status}). Resume or cancel it before starting a duplicate.`)
      }
      const workspace = sessionCwd(this.ctx, agent)
      const probe = await runGitResult(workspace, ['rev-parse', '--is-inside-work-tree'])
      if (probe.ok && probe.stdout.trim() === 'true') {
        if (!await localBranchHead(workspace, baseBranch)) {
          throw new Error(pick(language,
            `基线分支不存在或没有提交：${baseBranch}（${workspace}）。请确认本地已创建该分支，或改选其他分支。`,
            `Base branch does not exist or has no commit: ${baseBranch} (${workspace}). Create the local branch or choose another branch.`,
          ))
        }
        const isolationEnabled = this.options.isolationEnabled?.() ?? true
        if (!isolationEnabled) {
          const checkout = (await runGitResult(workspace, ['symbolic-ref', '-q', 'HEAD'])).stdout.trim()
          if (checkout !== `refs/heads/${baseBranch}`) {
            throw new Error(pick(language,
              `Worktree 隔离已关闭，当前检出不是所选分支 ${baseBranch}（${workspace}）。请启用隔离、切换到该分支或改选分支。`,
              `Worktree isolation is disabled and the source checkout is not on the selected branch ${baseBranch} (${workspace}). Enable isolation, check out that branch, or choose another branch.`,
            ))
          }
        }
      }
      const config = this.config(agent, workspace)
      let suppliedIdentity: ParsedIdentity | undefined
      try {
        suppliedIdentity = parseIdentityInput(intake)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(pick(this.language(),
          `AI 提取的需求卡字段无效：${message}。请同时提供 requirement_id、iteration_id 与 requirement_title，或全部省略。`,
          `Invalid requirement-card fields from the analyzing agent: ${message}. Supply requirement_id, iteration_id and requirement_title together, or omit all of them.`,
        ))
      }
      const resolvedIdentity = await this.resolveIdentity(task.trim(), config.identity, suppliedIdentity, baseBranch)
      const identity = resolvedIdentity.identity
      const specIntake = config.spec.enabled
        ? await collectSpec({
            task: task.trim(),
            ...(resolvedIdentity.cardText ? { extraText: resolvedIdentity.cardText } : {}),
            settings: config.spec,
            language: this.language(),
          })
        : undefined
      const externalContext = await this.fetchContext(agent, identity?.requirementId ?? findIssueNumber(task.trim()) ?? '', workspace)
      if (externalContext?.status === 'failed' && config.context.onError === 'block') {
        throw this.externalContextFailure(externalContext.reason)
      }
      if (specIntake?.error && config.spec.onUnreadable === 'block') {
        throw new Error(pick(this.language(),
          `需求包读取失败：${specIntake.error}。请确认 PRD 链接可访问且 lark-cli 已登录，或设置 spec.onUnreadable=warn。`,
          `Could not read the requirement package: ${specIntake.error}. Confirm the PRD link is reachable and lark-cli is signed in, or set spec.onUnreadable=warn.`,
        ))
      }
      const configuredWorkflow = config.workflows[workflowId]
      if (!configuredWorkflow) throw new Error(`Unknown workflow: ${workflowId}`)
      const workflow = workflowId === 'default' ? workflowForMode(configuredWorkflow, selectedMode, this.options.enabledFor) : configuredWorkflow
      const usedAgentIds = [...new Set(Object.values(workflow.stages).map((stage) => stage.agent))]
      const agents = Object.fromEntries(usedAgentIds.map((id) => {
        const definition = config.agents[id]
        if (!definition) throw new Error(`Unknown agent: ${id}`)
        return [id, definition]
      }))
      const now = new Date().toISOString()
      // Repository discovery and the Git baseline can walk tens of thousands of
      // directories. Create the run first and finish preflight in the background
      // so the tool call (and the card) is not blocked; the workflow loop awaits
      // the same promise before the requirements prompt needs the candidate list.
      const preflightWarnings: string[] = []
      if (identity?.warnings.length) preflightWarnings.push(...identity.warnings)
      if (config.untrusted.length) {
        preflightWarnings.push(pick(this.language(),
          `项目 .helios.yml 声明了 ${config.untrusted.length} 项外部命令、CLI 或仓库扫描根，但本机尚未授权，相关设置本次不生效：${config.untrusted.map(item => item.surface).join('、')}。确认来源可信后运行 /helios trust 查看，再用 /helios trust --accept 授权。`,
          `The project .helios.yml declares ${config.untrusted.length} external command, CLI or repository-discovery setting(s) this machine has not approved, so those settings are inactive for this run: ${config.untrusted.map(item => item.surface).join(', ')}. Run /helios trust to review them, then /helios trust --accept once you trust the source.`,
        ))
      }
      if (config.promptOverrides.length) {
        // Not gated by the trust store: these reach a child agent that has shell
        // access, so the operator must at least see that the project rewrote them.
        preflightWarnings.push(pick(this.language(),
          `项目 .helios.yml 覆盖了 ${config.promptOverrides.length} 个 Agent 的定义（${config.promptOverrides.map(item => `${item.agent}: ${item.fields.join('/')}`).join('、')}）。这些提示词或预设会直接交给有 Shell 权限的子 Agent，请确认来源可信。`,
          `The project .helios.yml overrides ${config.promptOverrides.length} agent definition(s) (${config.promptOverrides.map(item => `${item.agent}: ${item.fields.join('/')}`).join(', ')}). Those prompts or presets reach a child agent with shell access; confirm the source is trusted.`,
        ))
      }
      for (const finding of specIntake?.bundle.findings ?? []) {
        if (finding.severity !== 'info') preflightWarnings.push(finding.message)
      }
      const forkAgents = usedAgentIds.filter(id => agents[id]?.backend === 'fork')
      if (forkAgents.length) {
        preflightWarnings.push(`backend=fork 的子 Agent（${forkAgents.join('、')}）不应用 agentPreset；preset 工具与提示词不会生效。`)
      }
      preflightWarnings.push(pick(this.language(), '仓库扫描进行中；完成后可在运行状态中查看候选仓库。', 'Repository scan is running; candidates will appear in the run status when it completes.'))
      const isolationEnabled = this.options.isolationEnabled?.() ?? true
      const run: RunSnapshot = {
        version: 1,
        id: randomUUID(),
        sessionId: String(agent.session.id),
        workflowId,
        mode: selectedMode,
        task: task.trim(),
        role,
        baseBranch,
        ...(identity ? { identity } : {}),
        ...(specIntake ? { spec: specIntake.bundle } : {}),
        ...(externalContext ? { externalContext } : {}),
        status: 'running',
        currentStage: workflow.entry,
        repositoryTargets: [],
        isolationEnabled,
        isolationRequired: isolationEnabled && (this.options.isolationRequired?.() ?? false),
        preflight: {
          workspace,
          stages: Object.entries(workflow.stages).map(([id, stage]) => ({ id, agent: stage.agent, enabled: stage.enabled })),
          repositoryCount: 0,
          repositoryScanComplete: false,
          hasGitBaseline: false,
          warnings: [...new Set(preflightWarnings)],
          checkedAt: now,
        },
        approvalHistory: [],
        clarifications: [],
        qualityChecklist: [],
        tasks: [],
        gaps: [],
        principles: config.principles.enabled ? structuredClone(config.principles.rules) : [],
        workflow: structuredClone(workflow),
        agents,
        stages: Object.fromEntries(Object.keys(workflow.stages).map((id) => [id, { visits: 0, status: 'pending', history: [] }])),
        createdAt: now,
        updatedAt: now,
      }
      this.parents.set(run.id, agent)
      this.store.save(agent, run)
      void this.ensurePreflight(agent, run).catch(error => this.ctx.logger.warn('Helios preflight failed: %o', error))
      this.drive(agent, run)
      return run
    })
  }

  /**
   * Read the requirement identity and attach the operator-selected base branch.
   *
   * A configured `require` turns a missing identity into a hard block before the
   * run exists. The explicit base branch is authoritative; legacy branch
   * pattern candidates are still recorded for display and older snapshots.
   */
  private async resolveIdentity(task: string, settings: IdentityConfig, supplied: ParsedIdentity | undefined, baseBranch: string): Promise<{ identity?: RunIdentity; cardText?: string }> {
    const language = this.language()
    let cardText: string | undefined
    const parsed = supplied ?? parseRequirementIdentity(task, settings.titlePattern)
    if (!parsed) {
      if (settings.require) {
        throw new Error(pick(language,
          '无法从任务文本解析需求号与迭代号。请在标题中使用「er-123456【260100】【平台】标题」格式，或提供「需求号：」「迭代号：」两行；也可在配置中设置 identity.require=false。',
          'Could not read the requirement id and iteration id from the task. Use a title such as "er-123456【260100】【platform】title", or add "Requirement:" and "Iteration:" lines; set identity.require=false to opt out.',
        ))
      }
      return {}
    }
    const identity: RunIdentity = {
      requirementId: parsed.requirementId,
      iterationId: parsed.iterationId,
      ...(parsed.platform ? { platform: parsed.platform } : {}),
      title: parsed.title,
      baselineCandidates: expandBranchCandidates(parsed, settings.branchPatterns),
      baselineBranch: baseBranch,
      warnings: [],
    }
    if (settings.cardCheck.enabled) {
      const card = await checkRequirementCard(parsed, settings.cardCheck)
      if (!card.ok) {
        throw new Error(pick(language,
          `需求卡校验失败：${card.error ?? 'unknown error'}。请确认 ${parsed.requirementId} 可访问，或检查 identity.cardCheck.command 配置。`,
          `Requirement card check failed: ${card.error ?? 'unknown error'}. Confirm ${parsed.requirementId} is reachable, or check identity.cardCheck.command.`,
        ))
      }
      cardText = card.body
      identity.card = {
        issueNumber: card.issueNumber ?? parsed.requirementId,
        title: card.title ?? '',
        project: card.project ?? settings.cardCheck.project,
        ...(card.status ? { status: card.status } : {}),
        ...(card.priority ? { priority: card.priority } : {}),
        checkedAt: new Date().toISOString(),
      }
      if (card.mismatch) {
        const message = pick(language,
          `需求卡与任务不一致（${card.mismatchReason ?? 'title'}）：卡面「${card.title}」/ 任务「${parsed.title}」（迭代 ${parsed.iterationId}）。`,
          `The requirement card does not match the task (${card.mismatchReason ?? 'title'}): card "${card.title}" vs task "${parsed.title}" (iteration ${parsed.iterationId}).`,
        )
        if (settings.cardCheck.mismatch === 'block') throw new Error(message)
        identity.warnings.push(message)
      }
    }
    return { identity, ...(cardText ? { cardText } : {}) }
  }

  /**
   * Re-read the PRD revision before a stage and stop the run when it changed.
   *
   * The bundle is refreshed so downstream prompts see the new sections, the
   * frozen contract is dropped, and the run pauses for a human decision instead
   * of silently building against two different versions of the requirement.
   */
  private async watchRequirementPackage(agent: Agent, run: RunSnapshot, stageId: string): Promise<void> {
    if (!run.spec) return
    if (stageId === 'requirements' && (run.stages[stageId]?.history.length ?? 0) <= 1) return
    const settings = this.config(agent, this.workspaceFor(agent, run)).spec
    if (!settings.enabled || !settings.watchRevision) return
    const source = run.spec.sources.find(item => item.kind === 'prd' && item.status === 'ok')
    if (!source?.ref) return
    const fresh = await fetchDoc({ cli: settings.cli, timeoutMs: settings.timeoutMs }, source.ref)
    if (fresh.status !== 'ok' || !fresh.revision || fresh.revision === source.revision) return
    const intake = await collectSpec({ task: source.ref + '\n' + run.task, settings, language: this.language() })
    if (!intake.error) run.spec = intake.bundle
    run.specDrift = { from: source.revision, to: fresh.revision, detectedAt: new Date().toISOString() }
    delete run.contractFreeze
    throw new Error(pick(this.language(),
      `PRD 已更新（revision ${source.revision} → ${fresh.revision}），已冻结的契约与已通过的阶段可能过期。请检查变更后 resume，或取消并重新启动。`,
      `The PRD changed (revision ${source.revision} → ${fresh.revision}); frozen contracts and approved stages may be stale. Review the change and resume, or cancel and restart.`,
    ))
  }

  /**
   * Finish repository discovery once per run. The start tool returns before this
   * completes; the workflow loop awaits it before the requirements prompt needs
   * the candidate list.
   */
  private ensurePreflight(agent: Agent, run: RunSnapshot): Promise<void> {
    if (this.preflightDone.has(run.id)) return Promise.resolve()
    const existing = this.preflights.get(run.id)
    if (existing) return existing.done
    const promise = this.runPreflight(agent, run).finally(() => {
      this.preflights.delete(run.id)
      this.preflightDone.add(run.id)
    })
    this.preflights.set(run.id, { run, done: promise })
    return promise
  }

  private async runPreflight(agent: Agent, run: RunSnapshot): Promise<void> {
    try {
      const workspace = this.workspaceFor(agent, run)
      const config = this.config(agent, workspace)
      const baseline = run.baseRevision
        ? { revision: run.baseRevision, dirty: run.initiallyDirty ?? false }
        : await captureWorkspaceBaseline(workspace)
      const language = this.language()
      const registry = this.projectRegistry()
      const discovered = await discoverRepositoriesFromRoots(workspace, config.repositoryRoots, language)
      const discovery = await enrichRepositoryDiscovery(discovered, registry.registry, language)
      const warnings = [...discovery.warnings]
      if (registry.error) warnings.push(registry.error)
      if (baseline?.dirty) warnings.push(pick(language, '启动前工作区已有未提交修改，后续评审和测试可能包含任务之外的改动。', 'The workspace had uncommitted changes before the run; review and testing may include changes unrelated to the task.'))
      if (!baseline?.revision) warnings.push(pick(language, '未获得 Git 基线，本次运行无法执行代码版本一致性检查。', 'No Git baseline was found; this run cannot verify code-version consistency.'))
      if (discovery.repositories.length > 1) {
        warnings.push(pick(language, '需求 Agent 选择仓库后，开发、评审和测试将逐仓执行；干净 Git 仓库默认使用隔离 Worktree。', 'After the requirements agent selects repositories, development, review and testing run per repository; clean Git repositories use an isolated worktree by default.'))
      }
      const scanningWarnings = [
        '仓库扫描进行中；完成后可在运行状态中查看候选仓库。',
        'Repository scan is running; candidates will appear in the run status when it completes.',
      ]
      const previousWarnings = run.preflight?.warnings.filter(warning => !scanningWarnings.includes(warning)) ?? []
      run.repositoryDiscovery = discovery
      if (baseline?.revision) run.baseRevision = baseline.revision
      if (baseline) run.initiallyDirty = baseline.dirty
      if (run.preflight) {
        run.preflight.repositoryCount = discovery.repositories.length
        run.preflight.repositoryScanComplete = discovery.complete
        run.preflight.hasGitBaseline = Boolean(baseline?.revision)
        run.preflight.warnings = [...new Set([...previousWarnings, ...warnings])]
      }
      this.store.save(agent, run)
    } catch (error) {
      if (run.preflight) {
        run.preflight.repositoryScanComplete = false
        run.preflight.warnings = [...new Set([...run.preflight.warnings, pick(this.language(), '仓库扫描失败：', 'Repository scan failed: ') + (error instanceof Error ? error.message : String(error))])]
      }
      this.store.save(agent, run)
    }
  }

  private async read(agent: Agent, runId?: string): Promise<RunSnapshot> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    await this.store.ensureLoaded(agent)
    const run = runId ? this.store.get(String(agent.session.id), runId) : this.store.latest(String(agent.session.id))
    if (!run) throw new Error(runId ? `Unknown run: ${runId}` : 'No Helios run in this session.')
    this.parents.set(run.id, agent)
    this.recoverInterruptedPublish(agent, run)
    if (reconcileInterruptedIntegration(run, this.fixes.has(run.id))) this.store.save(agent, run)
    this.pump()
    return run
  }

  private recoverInterruptedPublish(agent: Agent, run: RunSnapshot): void {
    const publish = run.publish
    if (publish?.status !== 'publishing') return
    const startedAt = Date.parse(publish.checkedAt)
    const timeoutMs = this.config(agent, this.workspaceFor(agent, run)).publish.timeoutMs
    if (Number.isFinite(startedAt) && Date.now() - startedAt <= timeoutMs * 4 + 5000) return
    run.publish = {
      ...publish,
      status: 'failed',
      reason: 'Interface publishing was interrupted. Verify the target document and approve again; an already-written matching contract will be reused.',
      checkedAt: new Date().toISOString(),
    }
    this.store.save(agent, run)
  }

  private assertPublishingSettled(run: RunSnapshot): void {
    if (run.publish?.status === 'publishing') {
      throw new Error('Interface publishing is in progress; wait for it to finish before changing the approval or run state.')
    }
  }

  async get(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, () => this.read(agent, runId))
  }

  async listRuns(agent: Agent): Promise<RunSnapshot[]> {
    return this.serialized(agent, async () => {
      if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
      await this.store.ensureLoaded(agent)
      return this.store.list(String(agent.session.id))
    })
  }

  async listAllRuns(agent: Agent, query: RunQuery = {}): Promise<RunSnapshot[]> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    return this.store.listAll(query)
  }

  async listAllRunItems(agent: Agent, query?: RunQuery): Promise<RunCenterItem[]> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    return this.store.listAllItems(query)
  }

  async inspectRun(agent: Agent, runId: string): Promise<RunSnapshot> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    const run = this.store.getGlobal(runId)
    if (!run) throw new Error(`Unknown run: ${runId}`)
    return run
  }

  /** Whether `cwd` belongs to a run in the caller's root session. */
  hasRunTarget(agent: Agent, cwd: string): boolean {
    try {
      const parent = this.ctx.subagents.rootOf(agent)
      return this.store.list(String(parent.session.id)).some(run =>
        run.repositoryTargets.some(target => target.path === cwd || target.sourcePath === cwd))
    } catch {
      return false
    }
  }

  reviewRange(agent: Agent): { base: string; head: string } | undefined {
    const parent = this.ctx.subagents.rootOf(agent)
    const cwd = sessionCwd(this.ctx, agent)
    for (const run of this.store.list(String(parent.session.id))) {
      const stage = run.workflow.stages[run.currentStage]
      if (run.status === 'running' && isDevelopmentStage(run.currentStage, stage && run.agents[stage.agent]?.preset)) continue
      const target = run.repositoryTargets.find(item => item.checkpointed && item.isolated && item.path === cwd)
      const base = target?.deliveryBase ?? target?.baseHead
      const head = target?.deliveryHead ?? target?.baseHead
      if (base && head) return { base, head }
    }
    return undefined
  }

  async fileDiff(agent: Agent, query: FileDiffQuery): Promise<string> {
    const run = await this.inspectRun(agent, query.runId)
    if (String(agent.session.id) !== run.sessionId) throw new Error('Run belongs to another session.')
    return historicalFileDiff(run, query)
  }

  async attentionCount(agent: Agent): Promise<number> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    return this.store.attentionCount()
  }

  async previewStart(agent: Agent, repositoryId: string): Promise<PreviewSnapshot> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios previews.')
    const registry = this.projectRegistry().registry
    const repository = registry.repositories.find(item => item.id === repositoryId)
      ?? registry.repositories.find(item => item.name === repositoryId)
      ?? findRepositoryRecord(registry, repositoryId)
    if (!repository) throw new Error(`Unknown registered repository: ${repositoryId}`)
    const inspected = await inspectRepositoryLocation(repository.path, this.workspaceFor(agent))
    if (!inspected.available) throw new Error(inspected.warning ?? `Repository is unavailable: ${repository.path}`)
    return this.previews.start({ ...repository, path: inspected.path })
  }

  previewStop(agent: Agent, previewId: string): PreviewSnapshot {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios previews.')
    const stopped = this.previews.stop(previewId)
    if (!stopped) throw new Error(`Unknown preview: ${previewId}`)
    return stopped
  }

  previewList(agent: Agent, repositoryId?: string): PreviewSnapshot[] {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios previews.')
    return this.previews.list(repositoryId)
  }

  /** Discover recently changed Git repositories under a directory chosen in Settings. */
  async discoverRepositories(query: { root: string }): Promise<{ repositories: RecentRepository[]; warnings: string[] }> {
    return discoverRecentRepositories(query.root, process.cwd(), this.language())
  }

  private approvalContext(agent: Agent, run: RunSnapshot): ApprovalContext {
    return {
      agent,
      run,
      language: this.language(),
      config: () => this.config(agent, this.workspaceFor(agent, run)),
      save: () => this.store.save(agent, run),
      drive: () => this.drive(agent, run),
      applyTarget: target => this.applyTarget(agent, run, target),
      primaryTarget: () => this.primaryTarget(agent, run),
      workspace: () => this.workspaceFor(agent, run),
    }
  }

  private primaryTarget(agent: Agent, run: RunSnapshot): RepositoryTarget {
    return primaryRepositoryTarget(run, this.workspaceFor(agent, run))
  }

  private canPrepareTargets(entry: ActiveRun, run: RunSnapshot): boolean {
    // Resume may have set status back to running while the old drive is draining.
    return !this.stopping && run.status === 'running' && !entry.controller.signal.aborted
  }

  private async prepareTargets(entry: ActiveRun, run: RunSnapshot, selectedPaths?: string[]): Promise<boolean> {
    const agent = entry.parent
    return prepareRunTargets({
      agent,
      run,
      canPrepare: () => this.canPrepareTargets(entry, run),
      workspace: () => this.workspaceFor(agent, run),
      isolationEnabled: () => run.isolationEnabled ?? this.options.isolationEnabled?.() ?? true,
      isolationRequired: () => Boolean(run.isolationRequired),
      profileFor: (sourcePath) => {
        const record = findRepositoryRecord(this.projectRegistry().registry, sourcePath)
        return record?.profile
      },
      language: () => this.language(),
      save: () => this.store.save(agent, run),
      cleanup: async targets => removeRepositoryTargets(targets).catch(error =>
        this.ctx.logger.warn('Helios target preparation cleanup failed for %o: %o', targets.map(target => target.path), error)),
    }, selectedPaths)
  }

  private conflictFixProfile(agent: Agent, run: RunSnapshot): AgentDefinition | undefined {
    const config = this.config(agent, this.workspaceFor(agent, run))
    return resolveConflictFixAgent(config.agents, this.options.conflictFixPrompt?.() ?? '')
  }

  private fixRunner(agent: Agent): FixRunner {
    return async (options) => {
      const agentOptions: AgentOptions = {
        ...(options.profile.provider && options.profile.model ? { provider: options.profile.provider, model: options.profile.model } : {}),
        ...(options.profile.reasoningEffort ? { reasoningEffort: options.profile.reasoningEffort as AgentOptions['reasoningEffort'] } : {}),
        ...(options.profile.maxTokens ? { maxTokens: options.profile.maxTokens } : {}),
      }
      const activation = await this.ctx.subagents.startActivation({
        provider: options.profile.backend,
        parent: agent,
        cwd: options.cwd,
        label: options.label,
        name: options.name,
        prompt: [{ type: 'text', text: options.prompt }],
        // The fork provider inherits the parent composition and rejects
        // agentPreset (capabilities.agentPreset === false).
        ...(options.profile.backend === 'fork' ? {} : { agentPreset: options.profile.preset }),
        agentOptions,
        maxDepth: 1,
        delivery: 'caller',
        signal: options.signal,
      })
      const capture = captureChildEvents(this.ctx, activation.childId)
      try {
        const result = await activation.result
        const diagnostic = result.diagnostic?.trim() || capture.failureDetail()
        return {
          result: {
            stopReason: result.stopReason,
            ...(result.structured === undefined ? {} : { structured: result.structured }),
            ...(diagnostic ? { diagnostic } : {}),
          },
          dispose: () => activation.dispose(),
          childId: String(activation.childId),
        }
      } catch (error) {
        await activation.dispose().catch(cleanupError => this.ctx.logger.warn('Helios conflict-fix cleanup failed: %o', cleanupError))
        throw new Error(`Conflict-fix agent did not return a result (child ${activation.childId}): ${capture.failureDetail() ?? errorMessage(error)}`)
      } finally {
        capture.dispose()
      }
    }
  }

  /** Refresh the changed-file list in the background, still through the queue. */
  private refreshChangesLater(agent: Agent, run: RunSnapshot): void {
    void this.serialized(agent, async () => {
      await refreshChanges(run, this.integrationDeps(agent, run))
    }).catch(error => this.ctx.logger.warn('Helios change collection failed: %o', error))
  }

  private integrationDeps(agent: Agent, run: RunSnapshot): IntegrationDependencies {
    return {
      persist: checkpoint => this.store.save(agent, run, checkpoint),
      logger: this.ctx.logger,
      fixRunner: this.fixRunner(agent),
      fixProfile: () => this.conflictFixProfile(agent, run),
    }
  }

  private conflictFixTimeout(agent: Agent, run: RunSnapshot): number {
    return this.conflictFixProfile(agent, run)?.timeoutMs ?? 600000
  }

  async rebase(agent: Agent, runId?: string, branches?: string[]): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      await rebaseRun(run, this.integrationDeps(agent, run), branches?.length ? { branches } : {})
      return run
    })
  }

  async revalidate(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      await revalidateRun(run, this.integrationDeps(agent, run))
      return run
    })
  }

  async refreshBranches(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      await refreshBranchLists(run, this.integrationDeps(agent, run))
      return run
    })
  }

  async merge(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      await mergeRun(run, this.integrationDeps(agent, run))
      return run
    })
  }

  async abort(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      await abortRun(run, this.integrationDeps(agent, run))
      return run
    })
  }

  async refreshChanges(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      await refreshChanges(run, this.integrationDeps(agent, run))
      return run
    })
  }

  /**
   * Start the conflict-fix child agent. The command returns immediately; the
   * child runs outside the queue and the Git writes plus state updates re-enter
   * `serialized` when it finishes, so no command ever blocks on the model.
   */
  async fix(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      const timeout = this.conflictFixTimeout(agent, run)
      await startConflictFix(run, this.integrationDeps(agent, run))
      const controller = new AbortController()
      this.fixes.set(run.id, controller)
      const timer = setTimeout(() => controller.abort(), timeout)
      timer.unref()
      void this.finishConflictFix(agent, run, controller, timer, timeout)
      return run
    })
  }

  private async finishConflictFix(agent: Agent, run: RunSnapshot, controller: AbortController, timer: NodeJS.Timeout, timeout: number): Promise<void> {
    let resolution: FixResolution
    let onAbort: (() => void) | undefined
    try {
      // Providers are not required to settle when their signal aborts. Race the
      // timeout so one unresponsive child cannot keep `fixes` occupied and block
      // every later abort/rebase/merge with `operationInProgress`.
      const aborted = new Promise<FixResolution>(resolve => {
        onAbort = () => resolve({
          status: 'failed',
          error: `The conflict fix did not settle within ${timeout}ms; cancel the edit and retry.`,
        })
        if (controller.signal.aborted) onAbort()
        else controller.signal.addEventListener('abort', onAbort, { once: true })
      })
      resolution = await Promise.race([
        resolveConflictWithAgent(run, this.integrationDeps(agent, run), { signal: controller.signal })
          .catch(error => ({ status: 'failed' as const, error: error instanceof Error ? error.message : String(error) })),
        aborted,
      ])
      if (controller.signal.aborted && resolution.status === 'failed') {
        this.ctx.logger.warn('Helios conflict fix aborted after %dms: %s', timeout, resolution.error ?? 'no error')
      }
    } catch (error) {
      resolution = { status: 'failed', error: error instanceof Error ? error.message : String(error) }
    } finally {
      clearTimeout(timer)
      if (onAbort) controller.signal.removeEventListener('abort', onAbort)
      this.fixes.delete(run.id)
    }
    if (this.stopping) return
    try {
      await this.serialized(agent, async () => {
        await completeConflictFix(run, this.integrationDeps(agent, run), resolution)
      })
    } catch (error) {
      this.ctx.logger.warn('Helios conflict fix could not finish: %o', error)
    }
  }

  async apply(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      if (run.status !== 'completed') throw new Error(`Cannot apply a ${run.status} run.`)
      if (run.deliveryState !== 'pending') throw new Error('This run has no isolated changes waiting to be applied.')
      // `/helios apply` is the compatibility entry: it uses the same recovery
      // plan, rollback and resume-point semantics as `/helios merge` instead of
      // the old patch-only path that could delete its own recovery material.
      await mergeRun(run, this.integrationDeps(agent, run))
      return run
    })
  }

  async discard(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      if (!['completed', 'cancelled', 'failed'].includes(run.status)) {
        throw new Error('Cancel the active run before discarding its isolated changes.')
      }
      if (run.deliveryState !== 'pending') throw new Error('This run has no isolated changes to discard.')
      // Recover an interrupted merge/apply before deleting the worktree and its
      // patch files. Discarding without this step can leave a partially applied
      // delivery in the source repository with no recovery material left.
      if (run.integration?.resumePoints?.length || run.integration?.status === 'conflict' || run.integration?.status === 'failed') {
        await abortRun(run, this.integrationDeps(agent, run))
        const rollback = run.integration?.rollback
        if (rollback && (!rollback.complete || rollback.errors.length)) {
          throw new Error(`Discard was blocked because the interrupted delivery could not be fully recovered: ${rollback.errors.join('; ') || 'rollback incomplete'}. Review the source repository before discarding.`)
        }
      }
      await removeRepositoryTargets(run.repositoryTargets)
      run.deliveryState = 'discarded'
      delete run.changes
      delete run.integration
      this.store.save(agent, run)
      return run
    })
  }

  async pause(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      this.assertPublishingSettled(run)
      if (run.status !== 'running' && run.status !== 'waiting_approval') throw new Error(`Cannot pause a ${run.status} run.`)
      run.status = 'paused'
      delete run.error
      const active = this.active.get(run.id)
      if (active) {
        active.reason = 'pause'
        active.controller.abort()
      }
      this.store.save(agent, run)
      return run
    })
  }

  async cancel(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      this.assertPublishingSettled(run)
      if (['completed', 'cancelled', 'failed'].includes(run.status)) throw new Error(`Cannot cancel a ${run.status} run.`)
      run.status = 'cancelled'
      const active = this.active.get(run.id)
      if (active) {
        active.reason = 'cancel'
        active.controller.abort()
      }
      this.store.save(agent, run)
      return run
    })
  }

  async delete(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      if (!['completed', 'cancelled', 'failed'].includes(run.status)) throw new Error(`Cannot delete a ${run.status} run. Cancel it first.`)
      if (run.deliveryState === 'pending') throw new Error('Apply or discard the isolated changes before deleting this run.')
      if (run.integration?.rollback && (!run.integration.rollback.complete || run.integration.rollback.errors.length)) {
        throw new Error('Recover the incomplete delivery rollback before deleting this run.')
      }
      try {
        // Idempotent: worktrees already removed by apply/discard are skipped,
        // while a cleanup that failed during apply is retried here.
        await removeRepositoryTargets(run.repositoryTargets)
      } catch (error) {
        throw new Error(`Cannot delete this run because its isolated worktrees could not be removed: ${error instanceof Error ? error.message : String(error)}`)
      }
      run.deletedAt = new Date().toISOString()
      this.store.save(agent, run)
      this.parents.delete(run.id)
      await rm(stageArtifactDirectory(run.id), { recursive: true, force: true }).catch(error =>
        this.ctx.logger.warn('Helios could not remove artifacts for %s: %o', run.id, error))
      return run
    })
  }

  async resume(agent: Agent, feedback?: string, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      if (run.status !== 'paused') throw new Error(`Cannot resume a ${run.status} run.`)
      let normalizedFeedback = normalizeFeedback(feedback)
      if (normalizedFeedback?.split(/\s+/, 1)[0] === '--allow-original') {
        if (!run.isolationBlockedPaths?.length || !run.isolationBlockId || normalizedFeedback !== `--allow-original ${run.isolationBlockId}`) {
          throw new Error('Stale or incomplete isolation consent. Review the current pause and use its --allow-original command.')
        }
        run.originalWorkspaceConsent = [...new Set([...(run.originalWorkspaceConsent ?? []), ...run.isolationBlockedPaths])]
        normalizedFeedback = undefined
      } else if (run.isolationBlockedPaths?.length && normalizedFeedback) {
        throw new Error('Resume without feedback to retry isolation, or use the displayed --allow-original command to authorize the listed directories.')
      }
      const stage = run.stages[run.currentStage]
      const definition = run.workflow.stages[run.currentStage]
      const latest = stage?.history.findLast(execution => execution.output)?.output
      const needsClarification = latest?.outcome === 'needs_clarification' && run.feedback === latest.artifact
      // A custom workflow may map any outcome to `@pause`. Without resetting the
      // stage, resume reuses the completed output and immediately pauses again.
      const pausedByTransition = Boolean(definition && latest && definition.on[latest.outcome] === '@pause')
      if (needsClarification && !normalizedFeedback) {
        throw new Error('Please answer the clarification questions before resuming.')
      }
      const failure = run.isolationBlockedPaths?.length ? undefined : run.error
      if (failure && definition && stage && stage.status !== 'waiting_approval') {
        definition.maxVisits = Math.min(100, Math.max(definition.maxVisits, stage.visits + 1))
      }
      if (normalizedFeedback) run.feedback = normalizedFeedback
      // A fresh child starts without the failed attempt's conversation. Give it
      // the failure reason as explicit feedback so a retry does not begin blind.
      else if (failure && stage?.status !== 'waiting_approval') run.feedback = failure
      delete run.error
      if (stage?.status === 'waiting_approval') {
        run.status = 'waiting_approval'
      } else {
        if ((needsClarification || pausedByTransition) && stage) stage.status = 'pending'
        run.status = 'running'
      }
      this.store.save(agent, run)
      if (run.status === 'running') this.drive(agent, run)
      return run
    })
  }

  async retry(agent: Agent, feedback?: string, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      if (run.status !== 'failed') throw new Error(`Cannot retry a ${run.status} run.`)
      const definition = run.workflow.stages[run.currentStage]
      const stage = run.stages[run.currentStage]
      if (!definition || !stage) throw new Error(`Unknown workflow stage: ${run.currentStage}`)
      if (stage.visits >= 100) throw new Error('Stage attempt limit (100) reached; start a new run instead.')
      const normalizedFeedback = normalizeFeedback(feedback)
      if (normalizedFeedback) run.feedback = normalizedFeedback
      else if (run.error) run.feedback = run.error
      delete run.error
      definition.maxVisits = Math.max(definition.maxVisits, stage.visits + 1)
      stage.status = 'pending'
      run.status = 'running'
      this.store.save(agent, run)
      this.drive(agent, run)
      return run
    })
  }

  /**
   * Human-only override: skip the testing stage of a paused or failed run.
   *
   * The runner exposes no tool for this, matching approval and cancellation:
   * only a person can decide to finish without a testing verdict.
   */
  async skip(agent: Agent, feedback?: string, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      this.assertPublishingSettled(run)
      return skipTesting(this.approvalContext(agent, run), feedback)
    })
  }

  async clarify(agent: Agent, feedback: string, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      this.assertPublishingSettled(run)
      if (run.status !== 'waiting_approval') throw new Error(`Cannot record clarifications for a ${run.status} run.`)
      if (!run.clarifications.length) throw new Error('This run has no clarification choices to record.')
      applyClarificationAnswers(run.clarifications, feedback)
      run.feedback = formatClarificationFeedback(run.clarifications, this.language())
      this.store.save(agent, run)
      return run
    })
  }

  async reject(agent: Agent, feedback: string, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      this.assertPublishingSettled(run)
      return rejectApproval(this.approvalContext(agent, run), feedback)
    })
  }

  async approve(agent: Agent, runId?: string, feedback?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      this.assertPublishingSettled(run)
      return approveApproval(this.approvalContext(agent, run), feedback)
    })
  }

  private applyTarget(agent: Agent, run: RunSnapshot, target: string): void {
    if (target === '@complete') {
      run.status = 'completed'
    } else if (target === '@pause') {
      run.status = 'paused'
    } else if (target === '@fail') {
      run.status = 'failed'
      run.error = `Workflow failed at stage ${run.currentStage}.`
    } else {
      run.currentStage = target
      run.status = 'running'
      const nextStage = run.stages[target]
      if (nextStage) nextStage.status = 'pending'
    }
    this.store.save(agent, run)
  }

  private drive(agent: Agent, run: RunSnapshot): void {
    if (run.status !== 'running') {
      this.pump()
      return
    }
    this.parents.set(run.id, agent)
    const limit = Math.max(1, Math.floor(this.options.maxConcurrentRuns?.() ?? 2))
    if (this.active.size >= limit && !this.active.has(run.id)) {
      run.status = 'queued'
      this.store.save(agent, run)
      return
    }
    const active = this.active.get(run.id)
    if (active) {
      if (!active.redrive) {
        active.redrive = true
        void active.done.finally(() => {
          if (run.status === 'running') this.drive(agent, run)
        })
      }
      return
    }
    const entry: ActiveRun = { parent: agent, controller: new AbortController(), redrive: false, done: Promise.resolve() }
    this.active.set(run.id, entry)
    entry.done = this.loop(entry, run).catch((error) => {
      if (error instanceof RunConflictError) {
        entry.reason = 'pause'
        entry.controller.abort()
        run.status = 'paused'
        run.error = error.message
        this.ctx.logger.warn('Helios stopped a stale workflow worker for %s: %o', run.id, error)
        return
      }
      if (run.status === 'running') {
        run.status = 'failed'
        run.error = error instanceof Error ? error.message : String(error)
        this.store.save(agent, run)
      }
    }).finally(() => {
      this.active.delete(run.id)
      if (run.status !== 'running' && run.status !== 'queued') this.parents.delete(run.id)
      this.pump()
    })
  }

  private pump(): void {
    const limit = Math.max(1, Math.floor(this.options.maxConcurrentRuns?.() ?? 2))
    if (this.active.size >= limit) return
    let queued: RunSnapshot[]
    try {
      queued = this.store.listAll({ status: 'queued' }).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    } catch {
      // The plugin was unloaded while a run finished; recovery on the next load
      // will pause queued rows.
      return
    }
    for (const row of queued) {
      // listAll deserializes a copy. In-flight discovery writes into the live
      // run and the stage must see those changes after awaiting its promise.
      const run = this.preflights.get(row.id)?.run ?? row
      const agent = this.parents.get(run.id)
      if (!agent || this.active.has(run.id)) continue
      run.status = 'running'
      try {
        this.store.save(agent, run)
      } catch (error) {
        if (error instanceof RunConflictError) continue
        throw error
      }
      this.drive(agent, run)
      if (this.active.size >= limit) return
    }
  }

  private async loop(entry: ActiveRun, run: RunSnapshot): Promise<void> {
    const agent = entry.parent
    const appliedSkips = new Set<string>()
    while (run.status === 'running') {
      if (this.stopping) return
      const stageId = run.currentStage
      const definition = run.workflow.stages[stageId]
      const stage = run.stages[stageId]
      if (!definition || !stage) throw new Error(`Unknown workflow stage: ${stageId}`)
      // A human skip is permanent for this run: a custom workflow that leads
      // back into the skipped stage must not run it again.
      if (stage.skip) {
        if (appliedSkips.has(stageId)) {
          run.status = 'failed'
          run.error = `Workflow re-entered skipped stage ${stageId}; check the configured skipTo targets for a cycle.`
          this.store.save(agent, run)
          return
        }
        appliedSkips.add(stageId)
        stage.status = 'completed'
        const skippedTo = stage.skip.target === stageId ? '@complete' : stage.skip.target
        this.applyTarget(agent, run, skippedTo)
        if (skippedTo === '@complete') this.refreshChangesLater(agent, run)
        continue
      }
      if (stage.status === 'waiting_approval') {
        run.status = 'waiting_approval'
        this.store.save(agent, run)
        return
      }
      if (!definition.enabled) {
        stage.status = 'completed'
        const skippedTo = definition.skipTo ?? '@pause'
        this.applyTarget(agent, run, skippedTo)
        if (skippedTo === '@complete') this.refreshChangesLater(agent, run)
        continue
      }
      const latestExecution = stage.history.at(-1)
      let output = stage.status === 'completed' ? latestExecution?.output : undefined
      if (!output) {
        if (stage.visits >= definition.maxVisits) {
          run.status = 'failed'
          run.error = isTestingStageId(run, stageId)
            ? `Stage ${stageId} reached maxVisits=${definition.maxVisits}; retry to add one attempt, use /helios skip to finish without a testing verdict, or start a new run.`
            : `Stage ${stageId} reached maxVisits=${definition.maxVisits}; retry to add one attempt or start a new run.`
          this.store.save(agent, run)
          return
        }
        const completed = await this.executeStage(entry, run, stageId)
        if (run.status !== 'running') return
        if (!completed) {
          if (run.currentStage !== stageId) continue
          return
        }
        if (entry.controller.signal.aborted) {
          // A stage can still finish successfully after its controller was
          // aborted (a timeout the provider did not honor, or an abort that
          // raced completion). Returning here without writing a terminal state
          // left the run stuck in `running` with a completed stage and no way to
          // resume. Persist an explicit pause instead; the completed output is
          // kept and resume continues from the next stage.
          pauseInterruptedStage(run, stageId, entry.reason)
          this.store.save(agent, run)
          return
        }
        output = stage.history.at(-1)?.output
      }
      if (!output) throw new Error(`Stage ${stageId} completed without output.`)
      if (stageId === 'requirements' && output.outcome === 'completed') {
        const selectedPaths = changeRepositoryPaths(output)
        // An explicit all-baseline/excluded selection means there is no code
        // target. Do not fall back to the primary checkout and spawn a design
        // child for a repository the requirements stage marked unchanged.
        if ((output.repositoryRoles?.length ?? 0) > 0 && selectedPaths.length === 0) {
          stage.status = 'pending'
          run.status = 'paused'
          run.error = 'Requirements selected no change repositories; nothing to design. Add a change target in feedback and resume, or cancel the run.'
          this.store.save(agent, run)
          return
        }
        if (!await this.prepareTargets(entry, run, selectedPaths) || !this.canPrepareTargets(entry, run)) return
      }
      delete run.feedback
      // A criterion the stage handed to a human (`deferred`) turns the stage's
      // approving result into an approval gate even when the workflow did not
      // configure one, so deferred verification can never slip into completion
      // without a human decision.
      const preset = run.agents[definition.agent]?.preset
      const deferredGate = output.acceptanceCriteria.some(criterion => criterion.status === 'deferred')
        && ((isReviewStage(stageId, preset) && output.outcome === 'approved')
          || (isTestingStage(stageId, preset) && output.outcome === 'passed'))
      if (deferredGate || approvalGateApplies(definition, output.outcome)) {
        stage.status = 'waiting_approval'
        run.status = 'waiting_approval'
        this.store.save(agent, run)
        return
      }
      stage.status = 'completed'
      const target = transition(run, output.outcome)
      if (target === '@pause') run.feedback = output.artifact
      this.applyTarget(agent, run, target)
      if (target === '@complete') this.refreshChangesLater(agent, run)
    }
  }

  private async executeStage(entry: ActiveRun, run: RunSnapshot, stageId: string): Promise<boolean> {
    const agent = entry.parent
    await this.ensurePreflight(agent, run)
    const definition = run.workflow.stages[stageId]
    const stage = run.stages[stageId]
    const profile = definition ? run.agents[definition.agent] : undefined
    if (!definition || !stage || !profile) throw new Error(`Missing stage or agent definition: ${stageId}`)
    const designLike = isDesignStage(stageId, profile.preset)
    if (designLike) delete run.contractFreeze
    const discoveryStage = stageId === 'requirements' && (!run.isolationRequired || (profile.preset === 'helios-requirements' && profile.backend !== 'fork'))
    if (!discoveryStage && !await this.prepareTargets(entry, run)) return false
    if (!this.canPrepareTargets(entry, run)) return false
    // Fetch the external facts only for a stage that will actually run, and only
    // when this run has none yet (a retry or resume of an older run).
    await this.ensureExternalContext(agent, run)
    const perRepository = ['design', 'development', 'review', 'testing'].includes(stageId)
      || ['helios-design', 'helios-development', 'helios-review', 'helios-testing'].includes(profile.preset)
    const parallelReadOnly = isDesignStage(stageId, profile.preset) || isReviewStage(stageId, profile.preset)
    const availableTargets = discoveryStage ? [this.primaryTarget(agent, run)] : run.repositoryTargets
    const targets = perRepository ? availableTargets : availableTargets.slice(0, 1)
    if (!targets.length) throw new Error('No repository target is available for this stage.')
    stage.visits += 1
    stage.status = 'running'
    if (stage.history.length >= maxStageHistory) {
      const removed = stage.history.splice(0, stage.history.length - maxStageHistory + 1)
      if (run.preflight && removed.length) {
        run.preflight.warnings = [...new Set([...run.preflight.warnings, `阶段 ${stageId} 历史执行超过 ${maxStageHistory} 条，已丢弃 ${removed.length} 条最旧记录。`])]
      }
    }
    const previousExecution = stage.history.at(-1)
    const affectedTasks = isDevelopmentStage(stageId, profile.preset)
      ? this.developmentReworkTaskIds(run, previousExecution)
      : undefined
    const execution: StageExecution = {
      attempt: stage.visits,
      status: 'running',
      repositoryExecutions: [],
      repositoryRevisions: {},
      batches: [],
      taskPlanHash: taskPlanHash(run.tasks),
      startedAt: new Date().toISOString(),
    }
    stage.history.push(execution)
    this.store.save(agent, run)
    const checksDelivery = isDeliveryCheckStage(stageId, profile.preset)
    const returnToDevelopment = async () => {
      if (!checksDelivery || entry.controller.signal.aborted) return false
      const recheck = await changedCheckpoint(this.approvalContext(entry.parent, run), execution)
      if (!recheck) return false
      execution.status = 'failed'
      execution.error = 'Delivery changed during verification; revalidate from development.'
      execution.endedAt = new Date().toISOString()
      stage.status = 'pending'
      run.feedback = execution.error
      this.applyTarget(agent, run, recheck)
      return true
    }
    try {
      await this.watchRequirementPackage(agent, run, stageId)
      await writeRunContextArtifact(run)
      if (await returnToDevelopment()) return false
      await mapConcurrent(targets, parallelReadOnly ? 4 : 2, async (target, index) => {
        await this.executeRepository(entry, run, execution, stageId, profile, target, index, previousExecution, affectedTasks)
      }, entry.controller.signal)
      const outputs = execution.repositoryExecutions.flatMap(item => item.output ? [item.output] : [])
      if (outputs.length !== targets.length) throw new Error(`Stage ${stageId} did not produce output for every repository.`)
      const aggregated = aggregateRepositoryOutputs(execution.repositoryExecutions, this.language())
      flagUnverifiedCrossEnd(run, stageId, profile, aggregated)
      await this.enforceDesignGates(agent, run, designLike, aggregated, execution.repositoryExecutions)
      await this.enforceReviewCrossCheck(agent, run, stageId, profile, aggregated)
      this.enforceContractGate(run, stageId, profile, aggregated)
      await this.enforceRequirementsChecklist(agent, run, stageId, profile, aggregated)
      await this.enforceDesignConsistency(agent, run, stageId, profile, aggregated)
      this.enforceReviewGaps(agent, run, stageId, profile, aggregated)
      await this.enforcePrinciples(agent, run, stageId, profile, aggregated)
      // Decisions the human already made belong in the specification the later
      // stages read, not only in the run snapshot they never see.
      if (isRequirementsStage(stageId, profile.preset)) {
        const recorded = withClarificationRecord(
          aggregated.output.artifact,
          { items: run.clarifications, feedback: run.feedback },
          this.language(),
        )
        if (recorded.length <= 200000) aggregated.output.artifact = recorded
      }
      validateEvidence(run, stageId, profile.preset, aggregated.output, this.language())
      if (await returnToDevelopment()) return false
      if (isDevelopmentStage(stageId, profile.preset) && aggregated.output.outcome === 'completed') {
        for (const item of execution.repositoryExecutions) {
          const target = targets.find(target => target.sourcePath === item.sourcePath)
          if (!target?.isolated || !target.checkpointed) continue
          entry.controller.signal.throwIfAborted()
          item.revision = await checkpointDelivery(target, deliveryCommitMessage(run, target.sourcePath), () => this.store.save(agent, run))
          this.store.save(agent, run)
        }
      }
      execution.output = aggregated.output
      if (!await writeStageArtifact(run.id, stageId, execution.attempt, execution.output.artifact)) {
        this.ctx.logger.warn('Helios could not persist the stage artifact for %s/%s', run.id, stageId)
      }
      if (aggregated.warnings.length && run.preflight) {
        run.preflight.warnings = [...new Set([...run.preflight.warnings, ...aggregated.warnings])]
      }
      execution.status = 'completed'
      const firstChildId = execution.repositoryExecutions[0]?.childSessionId
      if (firstChildId) execution.childSessionId = firstChildId
      execution.repositoryRevisions = Object.fromEntries(execution.repositoryExecutions.flatMap(item => item.revision ? [[item.sourcePath, item.revision]] : []))
      const revision = execution.repositoryExecutions[0]?.revision
      if (revision) execution.revision = revision
      execution.endedAt = new Date().toISOString()
      stage.status = 'completed'
      this.store.save(agent, run)
      // Review must never race the change collection and silently skip its
      // coverage check. Capture the real file list before advancing the stage.
      if (isDevelopmentStage(stageId, profile.preset)) {
        await refreshChanges(run, this.integrationDeps(agent, run), { throwOnError: true })
      }
      return true
    } catch (error) {
      execution.status = 'failed'
      execution.error = error instanceof Error ? error.message : String(error)
      execution.endedAt = new Date().toISOString()
      if (stage.status === 'running') stage.status = 'pending'
      if (run.status === 'running' && entry.reason !== 'pause' && entry.reason !== 'cancel') {
        run.status = 'paused'
        run.error = entry.reason === 'timeout'
          ? `Stage ${stageId} timed out after ${profile.timeoutMs}ms.${execution.error ? `\nLast error: ${execution.error}` : ''}`
          : execution.error
        if (error instanceof AmbiguousRepositoryOutcomes) {
          stage.status = 'pending'
          run.error = `${execution.error}\nUse /helios resume --run ${run.id} <feedback> to rerun ${stageId} for all repositories with your guidance.`
        }
      }
      this.store.save(agent, run)
      return false
    }
  }

  private stageGateContext(agent: Agent, run: RunSnapshot): StageGateContext {
    return {
      language: this.language(),
      config: current => this.config(current, this.workspaceFor(current, run)),
      refreshChanges: () => refreshChanges(run, this.integrationDeps(agent, run), { throwOnError: true }),
    }
  }

  private async enforceDesignGates(
    agent: Agent,
    run: RunSnapshot,
    designLike: boolean,
    aggregated: AggregatedStageOutput,
    repositoryExecutions: ReadonlyArray<RepositoryExecution> = [],
  ): Promise<void> {
    return enforceDesignGates(agent, run, designLike, aggregated, this.stageGateContext(agent, run), repositoryExecutions)
  }

  private async enforceReviewCrossCheck(agent: Agent, run: RunSnapshot, stageId: string, profile: AgentDefinition, aggregated: AggregatedStageOutput): Promise<void> {
    return enforceReviewCrossCheck(agent, run, stageId, profile, aggregated, this.stageGateContext(agent, run))
  }

  private enforceContractGate(run: RunSnapshot, stageId: string, profile: AgentDefinition, aggregated: AggregatedStageOutput): void {
    return enforceContractGate(run, stageId, profile, aggregated, this.language())
  }

  private async enforceRequirementsChecklist(agent: Agent, run: RunSnapshot, stageId: string, profile: AgentDefinition, aggregated: AggregatedStageOutput): Promise<void> {
    return enforceRequirementsChecklist(agent, run, stageId, profile, aggregated, this.stageGateContext(agent, run))
  }

  private async enforceDesignConsistency(agent: Agent, run: RunSnapshot, stageId: string, profile: AgentDefinition, aggregated: AggregatedStageOutput): Promise<void> {
    return enforceDesignConsistency(agent, run, stageId, profile, aggregated, this.stageGateContext(agent, run))
  }

  private enforceReviewGaps(agent: Agent, run: RunSnapshot, stageId: string, profile: AgentDefinition, aggregated: AggregatedStageOutput): void {
    return enforceReviewGaps(agent, run, stageId, profile, aggregated, this.stageGateContext(agent, run))
  }

  private async enforcePrinciples(agent: Agent, run: RunSnapshot, stageId: string, profile: AgentDefinition, aggregated: AggregatedStageOutput): Promise<void> {
    return enforcePrinciples(agent, run, stageId, profile, aggregated, this.stageGateContext(agent, run))
  }

  private developmentReworkTaskIds(run: RunSnapshot, previous: StageExecution | undefined): Set<string> | undefined {
    if (!previous?.output || previous.output.outcome !== 'completed' || previous.taskPlanHash !== taskPlanHash(run.tasks)) return undefined
    if (run.gaps.length) return reworkTaskIds(run.tasks, run.gaps.map(gap => gap.source))
    const previousEndedAt = Date.parse(previous.endedAt ?? previous.startedAt)
    const failedTesting = Object.entries(run.workflow.stages)
      .filter(([id, definition]) => isTestingStage(id, run.agents[definition.agent]?.preset))
      .flatMap(([id]) => run.stages[id]?.history ?? [])
      .filter(item => item.output?.outcome === 'failed' && Date.parse(item.endedAt ?? item.startedAt) >= previousEndedAt)
      .sort((left, right) => Date.parse(right.endedAt ?? right.startedAt) - Date.parse(left.endedAt ?? left.startedAt))[0]
    if (!failedTesting?.output) return undefined
    const sources = failedTesting.output.acceptanceCriteria
      .filter(criterion => criterion.status === 'unmet')
      .map(criterion => criterion.id)
    return reworkTaskIds(run.tasks, sources)
  }

  private async executeRepository(
    entry: ActiveRun,
    run: RunSnapshot,
    execution: StageExecution,
    stageId: string,
    profile: AgentDefinition,
    target: RepositoryTarget,
    index: number,
    previousExecution: StageExecution | undefined,
    affectedTasks: Set<string> | undefined,
  ): Promise<RepositoryExecution> {
    const agent = entry.parent
    const definition = run.workflow.stages[stageId]
    if (!definition) throw new Error(`Unknown workflow stage: ${stageId}`)
    // A pause/cancel can land while another worker is waiting on the queue.
    // Never start a child or write another progress row after that.
    entry.controller.signal.throwIfAborted()
    const previousRepository = previousExecution?.repositoryExecutions.find(item => item.sourcePath === target.sourcePath)
    const conflictingOutcomes = previousExecution?.error?.startsWith('Repositories returned conflicting outcomes:') ?? false
    const resumeCompleted = previousExecution?.status === 'failed' && !conflictingOutcomes && previousRepository?.status === 'completed'
    // Tasks without an explicit repository may affect any target, so only a
    // definitely unrelated task set lets this repository reuse its result.
    const affectedForRepository = affectedTasks
      ? run.tasks.some(task => affectedTasks.has(task.id) && (!task.repository || task.repository === target.sourcePath))
      : undefined
    const skipUnaffected = isDevelopmentStage(stageId, profile.preset)
      && previousExecution?.output?.outcome === 'completed'
      && affectedForRepository === false
    let reusableExecution = previousExecution
    let reusableTasks = affectedTasks
    if (previousRepository?.output && (resumeCompleted || skipUnaffected)) {
      const currentRevision = target.checkpointed ? target.deliveryHead ?? target.baseHead : await captureRevision(target.path)
      if (previousRepository.revision && currentRevision === previousRepository.revision) {
        const now = new Date().toISOString()
        const reused: RepositoryExecution = {
          ...previousRepository,
          childCalls: 0,
          promptChars: 0,
          reusedFromAttempt: previousExecution!.attempt,
          startedAt: now,
          endedAt: now,
        }
        execution.repositoryExecutions.push(reused)
        if (reused.revision) execution.repositoryRevisions[target.sourcePath] = reused.revision
        this.store.save(agent, run)
        return reused
      }
      reusableExecution = undefined
      reusableTasks = undefined
    }
    const repositoryExecution: RepositoryExecution = {
      sourcePath: target.sourcePath,
      path: target.path,
      isolated: target.isolated,
      status: 'running',
      childCalls: 0,
      promptChars: 0,
      startedAt: new Date().toISOString(),
    }
    execution.repositoryExecutions.push(repositoryExecution)
    this.store.save(agent, run)
    const controller = new AbortController()
    const childEntry: ActiveRun = { ...entry, controller }
    const abort = () => controller.abort()
    entry.controller.signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => {
      childEntry.reason = 'timeout'
      controller.abort()
    }, profile.timeoutMs)
    timer.unref()
    try {
      const plan = this.planStageBatches(agent, run, stageId, profile, target)
      const output = plan.batches.length > 1
        ? await this.runBatches(childEntry, run, execution, stageId, profile, target, index, repositoryExecution, plan, reusableExecution, reusableTasks)
        : await this.callChild(
          childEntry, run, execution, stageId, profile, target, index, repositoryExecution,
          buildStagePrompt(run, stageId, profile, target, this.language()),
        )
      // Evidence is validated once, after every batch has reported, so a batch
      // that only covers part of the baseline is not rejected for being partial.
      validateEvidence(run, stageId, profile.preset, output, this.language())
      // A met criterion whose cited file no longer exists is the exact failure
      // batching can introduce, so check it against this repository's tree.
      for (const finding of staleCodeEvidence(output, target.path, this.language())) {
        if (output.findings.length >= 50) break
        output.findings.push(finding)
      }
      repositoryExecution.output = output
      repositoryExecution.status = 'completed'
      const revision = target.checkpointed ? target.deliveryHead ?? target.baseHead : await captureRevision(target.path)
      if (revision) {
        repositoryExecution.revision = revision
        execution.repositoryRevisions[target.sourcePath] = revision
      }
      repositoryExecution.endedAt = new Date().toISOString()
      this.store.save(agent, run)
      return repositoryExecution
    } catch (error) {
      repositoryExecution.status = 'failed'
      repositoryExecution.error = childEntry.reason === 'timeout'
        ? `Stage ${stageId} timed out for ${target.sourcePath} after ${profile.timeoutMs}ms.`
        : error instanceof Error ? error.message : String(error)
      repositoryExecution.endedAt = new Date().toISOString()
      this.store.save(agent, run)
      throw new Error(repositoryExecution.error, { cause: error })
    } finally {
      clearTimeout(timer)
      entry.controller.signal.removeEventListener('abort', abort)
    }
  }

  /**
   * Decide whether this stage runs as several task-sized child calls.
   *
   * Only the development stage is batched, and only when the frozen task list is
   * longer than one batch. A run without a task breakdown keeps the single-call
   * behaviour, so batching never becomes an implicit requirement.
   */
  private planStageBatches(agent: Agent, run: RunSnapshot, stageId: string, profile: AgentDefinition, target: RepositoryTarget): BatchPlan {
    if (!isDevelopmentStage(stageId, profile.preset)) return { batches: [], warnings: [] }
    const settings = this.config(agent, this.workspaceFor(agent, run)).batches
    if (!settings.enabled) return { batches: [], warnings: [] }
    const plan = planBatches(run.tasks, {
      maxTasks: settings.maxTasks,
      maxBatches: settings.maxBatches,
      repository: target.sourcePath,
    }, this.language())
    if (plan.warnings.length && run.preflight) {
      run.preflight.warnings = [...new Set([...run.preflight.warnings, ...plan.warnings])]
    }
    return plan
  }

  /**
   * Run the development stage batch by batch in one worktree.
   *
   * Each batch is followed by a checkpoint commit, so a later failure can be
   * attributed to a batch and a human can reset to any boundary. Verification
   * stays at the end of the stage: intermediate work is legitimately incomplete.
   */
  private async runBatches(
    entry: ActiveRun,
    run: RunSnapshot,
    execution: StageExecution,
    stageId: string,
    profile: AgentDefinition,
    target: RepositoryTarget,
    index: number,
    repositoryExecution: RepositoryExecution,
    plan: BatchPlan,
    previousExecution: StageExecution | undefined,
    affectedTasks: Set<string> | undefined,
  ): Promise<StageOutput> {
    const agent = entry.parent
    const total = plan.batches.length
    const completed: BatchOutput[] = []
    const progress: BatchProgress[] = []
    const ownedBySomeBatch = new Set(plan.batches.flatMap(batch => batch.tasks.flatMap(task => task.acceptance)))
    const baseline = acceptanceBaseline(run, stageId)
    const unassignedCriteria = baseline?.acceptanceCriteria.map(criterion => criterion.id).filter(id => !ownedBySomeBatch.has(id)) ?? []
    const resumePrevious = previousExecution?.status === 'failed' || previousExecution?.output?.outcome === 'needs_clarification'
    const record = (
      batchIndex: number,
      taskIds: string[],
      status: StageBatch['status'],
      extra: Partial<StageBatch> = {},
    ): void => {
      const batches = [...(execution.batches ?? [])]
      const existingIndex = batches.findIndex(item => item.index === batchIndex && item.repository === target.sourcePath)
      const existing = existingIndex >= 0 ? batches[existingIndex] : undefined
      const value: StageBatch = {
        ...existing,
        ...extra,
        index: batchIndex,
        repository: target.sourcePath,
        taskIds,
        status,
      }
      if (existingIndex >= 0) batches[existingIndex] = value
      else batches.push(value)
      execution.batches = batches
      this.store.save(agent, run)
    }
    for (const batch of plan.batches) {
      const taskIds = batch.tasks.map(task => task.id)
      const previous = previousExecution?.batches?.find(item =>
        item.repository === target.sourcePath
        && item.taskIds.join('\u0000') === taskIds.join('\u0000')
        && item.status === 'completed'
        && item.output,
      )
      const unaffected = affectedTasks !== undefined && !taskIds.some(id => affectedTasks.has(id))
      if (previous?.output && (resumePrevious || unaffected)) {
        const now = new Date().toISOString()
        completed.push({ batch, output: previous.output, ...(previous.commit ? { commit: previous.commit } : {}) })
        progress.push({ index: batch.index, taskIds, ...(previous.commit ? { commit: previous.commit } : {}) })
        record(batch.index, taskIds, 'reused', {
          output: previous.output,
          commit: previous.commit,
          promptChars: 0,
          reusedFromAttempt: previousExecution!.attempt,
          startedAt: now,
          endedAt: now,
        })
        continue
      }
      const prompt = buildStagePrompt(run, stageId, profile, target, this.language(), {
        batch,
        total,
        completed: [...progress],
        unassignedCriteria,
      })
      record(batch.index, taskIds, 'running', {
        promptChars: prompt.length,
        startedAt: new Date().toISOString(),
        endedAt: undefined,
        reusedFromAttempt: undefined,
      })
      let output: StageOutput
      try {
        output = await this.callChild(entry, run, execution, stageId, profile, target, index, repositoryExecution, prompt, batch.index)
      } catch (error) {
        record(batch.index, taskIds, 'failed', { endedAt: new Date().toISOString() })
        throw error
      }
      // Structural scope check: a batch may only claim the criteria its own
      // tasks discharge. This is the one thing that can be judged mid-run
      // without assuming the intermediate tree is complete.
      const assigned = new Set(batch.tasks.flatMap(task => task.acceptance))
      const foreign = output.acceptanceCriteria
        .map(criterion => criterion.id)
        .filter(id => ownedBySomeBatch.has(id) && !assigned.has(id))
      if (foreign.length) {
        record(batch.index, taskIds, 'failed', { output, endedAt: new Date().toISOString() })
        throw new Error(pick(this.language(),
          `批次 ${batch.index}/${total} 返回了不属于本批任务的验收标准：${foreign.slice(0, 5).join('、')}。每批只能声明本批任务承接的标准。`,
          `Batch ${batch.index}/${total} returned acceptance criteria outside its tasks: ${foreign.slice(0, 5).join(', ')}. A batch may claim only the criteria its tasks discharge.`,
        ))
      }
      try {
        const commit = target.isolated && target.checkpointed
          ? await checkpointDelivery(target, `${deliveryCommitMessage(run, target.sourcePath)} (batch ${batch.index}/${total})`, () => this.store.save(agent, run))
          : undefined
        completed.push({ batch, output, ...(commit ? { commit } : {}) })
        // A batch that stops for clarification ends the stage: running the later
        // batches on top of an unresolved decision would build on a guess.
        if (output.outcome !== 'completed') {
          record(batch.index, taskIds, 'clarification', { output, commit, endedAt: new Date().toISOString() })
          return mergeBatchOutputs(completed, this.language())
        }
        progress.push({ index: batch.index, taskIds, ...(commit ? { commit } : {}) })
        record(batch.index, taskIds, 'completed', { output, commit, endedAt: new Date().toISOString() })
      } catch (error) {
        record(batch.index, taskIds, 'failed', { output, endedAt: new Date().toISOString() })
        throw error
      }
    }
    return mergeBatchOutputs(completed, this.language())
  }

  /** One child activation for this stage, shared by the single and batched paths. */
  private async callChild(
    entry: ActiveRun,
    run: RunSnapshot,
    execution: StageExecution,
    stageId: string,
    profile: AgentDefinition,
    target: RepositoryTarget,
    index: number,
    repositoryExecution: RepositoryExecution,
    promptText: string,
    batchIndex?: number,
  ): Promise<StageOutput> {
    const agent = entry.parent
    const definition = run.workflow.stages[stageId]
    if (!definition) throw new Error(`Unknown workflow stage: ${stageId}`)
    let activation: SubagentActivation | undefined
    let capture: ChildEventCapture | undefined
    repositoryExecution.promptChars = (repositoryExecution.promptChars ?? 0) + promptText.length
    try {
      const agentOptions: AgentOptions = {
        ...(profile.provider && profile.model ? { provider: profile.provider, model: profile.model } : {}),
        ...(profile.reasoningEffort ? { reasoningEffort: profile.reasoningEffort as AgentOptions['reasoningEffort'] } : {}),
        ...(profile.maxTokens ? { maxTokens: profile.maxTokens } : {}),
      }
      const outputScope = {
        contract: isRequirementsStage(stageId, profile.preset),
        design: isDesignStage(stageId, profile.preset),
        review: isReviewStage(stageId, profile.preset),
      }
      activation = await this.ctx.subagents.startActivation({
        provider: profile.backend,
        parent: agent,
        cwd: target.path,
        label: `${definition.agent}: ${run.task.slice(0, 80)}`,
        name: `a-${run.id.slice(0, 6)}-${stageId.slice(0, 16)}-${execution.attempt}-${index}${batchIndex ? `-b${batchIndex}` : ''}`,
        prompt: [{ type: 'text', text: promptText }],
        // The fork provider inherits the parent composition and rejects
        // agentPreset (capabilities.agentPreset === false).
        ...(profile.backend === 'fork' ? {} : { agentPreset: profile.preset }),
        agentOptions,
        outputSchema: outputJsonSchema(definition.outcomes, outputScope),
        maxDepth: 1,
        delivery: 'caller',
        signal: entry.controller.signal,
      }).catch(error => {
        throw new Error(`Could not start stage agent ${definition.agent} for ${target.sourcePath}: ${errorMessage(error)}. Check the provider/model configuration and child-agent capacity, then resume the stage.`)
      })
      repositoryExecution.childCalls = (repositoryExecution.childCalls ?? 0) + 1
      // DSH disposes a local child (removing it from ctx.agents) before it
      // settles activation.result, so the child's log must be observed while it
      // is still alive; every registry read after the result is undefined.
      capture = captureChildEvents(this.ctx, activation.childId)
      const childCapture = capture
      if (!repositoryExecution.childSessionId) repositoryExecution.childSessionId = String(activation.childId)
      this.store.save(agent, run)
      const result = await activation.result.catch(error => {
        throw new Error(`Stage agent ${definition.agent} did not return a result (child ${activation!.childId}): ${childCapture.failureDetail() ?? errorMessage(error)}`)
      })
      // An abort can race an already committed output-tool result. Keep that
      // valid output so the outer loop can pause cleanly, but never let a
      // structured field hide a provider error or another abnormal stop.
      const completed = result.stopReason === 'completed'
        || (result.stopReason === 'aborted' && entry.controller.signal.aborted)
      if (!completed || result.structured === undefined) {
        const text = assistantText(result.output) || childCapture.salvageText() || ''
        const saved = text ? await writeStageArtifact(run.id, stageId, execution.attempt, text, '-text-only') : undefined
        throw new Error(
          `Agent stopped with ${result.stopReason}: ${agentStopDetail(result, childCapture)}${saved ? `; its text reply was saved to ${saved}` : ''}`,
        )
      }
      const output = parseOutput(result.structured, definition.outcomes, outputScope)
      if (isTestingStage(stageId, profile.preset) && output.outcome === 'passed') {
        bindPassedChecksToHost(output, childCapture.events())
      }
      return output
    } finally {
      capture?.dispose()
      if (activation) {
        try {
          await activation.dispose()
        } catch (error) {
          this.ctx.logger.warn('Helios child cleanup failed: %o', error)
        }
      }
    }
  }

  /**
   * Fetch the requirement's external facts once per run and keep them on the
   * snapshot so every stage receives the same auditable reference text.
   */
  private async fetchContext(agent: Agent, requirementId: string, workspace: string): Promise<ExternalContext | undefined> {
    const settings = this.config(agent, workspace).context
    if (!settings.enabled) return undefined
    return fetchExternalContext(requirementId, settings, this.language(), workspace)
  }

  private externalContextFailure(reason: string): Error {
    return new Error(pick(this.language(),
      `外部事实查询失败：${reason}。请检查 context.command，或设置 context.onError=warn。`,
      `External fact lookup failed: ${reason}. Check context.command or set context.onError=warn.`))
  }

  private async ensureExternalContext(agent: Agent, run: RunSnapshot): Promise<void> {
    if (run.externalContext || !isRootAgent(this.ctx, agent)) return
    const settings = this.config(agent, this.workspaceFor(agent, run)).context
    if (!settings.enabled) return
    const requirementId = run.identity?.requirementId ?? findIssueNumber(run.task) ?? ''
    const result = await this.fetchContext(agent, requirementId, this.workspaceFor(agent, run))
    if (!result) return
    run.externalContext = result
    this.store.save(agent, run)
    if (result.status === 'failed' && settings.onError === 'block') throw this.externalContextFailure(result.reason)
  }

}
