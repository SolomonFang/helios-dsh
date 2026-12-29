import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { aggregateRepositoryOutputs, AmbiguousRepositoryOutcomes } from './aggregate.js'
import { deliveryCommitMessage } from './delivery.js'
import { stageArtifactDirectory, stageArtifactPath, writeRunContextArtifact, writeStageArtifact } from './artifacts.js'
import { changeRepositoryPaths, validateEvidence } from './evidence.js'
export { stageArtifactDirectory, stageArtifactPath } from './artifacts.js'
export { validateEvidence } from './evidence.js'
import { loadResolvedConfig } from './config.js'
import { emptyUsage } from './usage.js'
import { userRoleSchema, workflowDefinitionSchema, RepositoryTarget, RunSnapshot, StageExecution, UserRole } from './domain.js'
import { RunCenterItem } from './format.js'
import { RequirementIdentityInput } from './identity.js'
import { runGitResult } from './git.js'
import { checkWorkspace, diagnoseWorkspace } from './start-check.js'
import type { WorkspaceBranchesState } from './start-check-schema.js'
import { normalizeUserRole } from './roles.js'
import { isDeliveryCheckStage, isDesignStage, isDevelopmentStage, isRequirementsStage, isReviewStage, isTestingStage, runStageKind } from './stage-kind.js'
import { withClarificationRecord } from './clarify.js'
import { discoverRecentRepositories, findRepositoryRecord } from './projects.js'
import { parseProjectRegistry, ProjectRegistry, RecentRepository } from './project-schema.js'
import { checkpointDelivery, localBranchHead, normalizeBaseBranch, removeQueuedCandidate, removeRepositoryTargets } from './isolation.js'
import { confirmBaseline, prepareRunTargets, primaryRepositoryTarget } from './target-preparation.js'
import { reconcileInterruptedIntegration, refreshChanges, IntegrationDependencies } from './integration.js'
import { planIntegrationJobs, type IntegrationSchedule } from './integration-queue-scheduler.js'
import { INTEGRATION_SESSION_UNAVAILABLE_ERROR } from './integration-jobs.js'
import { historicalFileDiff, FileDiffQuery } from './historical-diff.js'
import { RunConflictError, RunStore, RunQuery } from './run-store.js'
import { approvalGateApplies, isTestingStageId } from './verification.js'
import { pick, HeliosLanguage } from './language.js'
import { clarificationPause, noChangeTarget, stageAttemptLimit, stageRecovery } from './stage-recovery.js'
import { flagUnverifiedCrossEnd, mapConcurrent, normalizeFeedback, pauseInterruptedStage, transition } from './workflow-helpers.js'
import { StageGateContext } from './stage-gates.js'
import { runGatePipeline, PolicyGate } from './core/gate-pipeline.js'
import { developmentReworkTaskIds } from './core/rework.js'
import { defaultDeliveryGates } from './policy/delivery-gates.js'
import { loadRunExternalContext, prepareRunIntake, runRepositoryPreflight } from './intake/run-intake.js'
import { runBeforeStageHooks, type BeforeStageHook, type IntakeHook } from './intake/hooks.js'
import { defaultIntakeHooks } from './policy/intake-hooks.js'
import { defaultBeforeStageHooks } from './policy/before-stage-hooks.js'
export type { BeforeStageHook, BeforeStageHookContext, IntakeHook, IntakeHookContext } from './intake/hooks.js'
export { defaultIntakeHooks } from './policy/intake-hooks.js'
export { defaultBeforeStageHooks } from './policy/before-stage-hooks.js'
import { DeliveryOperations } from './delivery/delivery-operations.js'
import { StageExecutor, ActiveRun } from './core/stage-executor.js'
export type { GateContext, PolicyGate } from './core/gate-pipeline.js'
export { defaultDeliveryGates } from './policy/delivery-gates.js'
import { taskPlanHash } from './batches.js'
import { changedCheckpoint, checkpointChange, type ApprovalContext } from './approval.js'
import { ApprovalOperations, assertPublishingSettled } from './approval-operations.js'
import { approvalBasisFor, approvalTokenFor } from './approval-token.js'
import { deliveryTokenFor } from './delivery-confirmation.js'
import { repositoryLockKey } from './repository-lock-key.js'
import { assessRisk, missingRiskChecks, riskGateApplies, sameRiskReasons } from './risk.js'
import type { ActivityQuery } from './activity.js'
import type { PilotQuery, PilotReport } from './pilot.js'
import type { EffortQuery, EffortReport } from './effort.js'
import type { QualityQuery, QualityReport } from './quality.js'
import type { CohortQuery, CohortResult } from './cohort.js'
import { activityPreview } from './run-evidence.js'
export { pauseInterruptedStage } from './workflow-helpers.js'
export type { InterruptionReason } from './workflow-helpers.js'

const maxStageHistory = 50

export interface HeliosRuntimeOptions {
  configPath?: string
  language?: () => HeliosLanguage
  repositoryRoots?: () => string[]
  promptFor?: (agentId: string) => string
  enabledFor?: (stageId: string) => boolean | undefined
  /** Profile-level default operator role; session or per-run input still wins. */
  defaultRole?: () => UserRole | undefined
  isolationEnabled?: () => boolean
  isolationRequired?: () => boolean
  projectRegistry?: () => string
  maxConcurrentRuns?: () => number
  maxConcurrentRunsPerWorkspace?: () => number
  maxConcurrentIntegrations?: () => number
  maxConcurrentBootstraps?: () => number
  conflictFixPrompt?: () => string
  /** Replaces the default delivery gate pipeline. Use defaultDeliveryGates() to compose. */
  gates?: readonly PolicyGate[]
  /** Replaces startup intake providers (identity, PRD package, external facts). Pass [] to run without them. */
  intakeHooks?: readonly IntakeHook[]
  /** Replaces pre-execution stage checks (PRD revision watch). Pass [] to disable them. */
  beforeStageHooks?: readonly BeforeStageHook[]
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
  private readonly delivery: DeliveryOperations
  private readonly approvals: ApprovalOperations
  private readonly executor: StageExecutor
  private readonly preflights = new Map<string, { run: RunSnapshot; done: Promise<void> }>()
  private readonly preflightDone = new Set<string>()
  private readonly gates: readonly PolicyGate[]
  private readonly intakeHooks: readonly IntakeHook[]
  private readonly beforeStageHooks: readonly BeforeStageHook[]
  private readonly recoverExternalContext: boolean
  private integrationTimer: NodeJS.Timeout | undefined
  private readonly integrationInFlight = new Map<string, string>()
  private readonly integrationPumps = new Set<Promise<void>>()
  private stopping = false
  private closing: Promise<void> | undefined

  constructor(ctx: Context, private readonly options: HeliosRuntimeOptions = {}) {
    super(ctx, 'helios')
    this.gates = options.gates ?? defaultDeliveryGates()
    this.intakeHooks = options.intakeHooks ?? defaultIntakeHooks()
    this.beforeStageHooks = options.beforeStageHooks ?? defaultBeforeStageHooks()
    // Mid-stage lookup is only legacy recovery for runs created before intake
    // fetched facts at start. Never re-run it for pipelines that omitted the hook.
    this.recoverExternalContext = options.intakeHooks === undefined || this.intakeHooks.some(hook => hook.name === 'external-context')
    this.approvals = new ApprovalOperations({
      serialized: (agent, operation) => this.serialized(agent, operation),
      read: (agent, runId) => this.read(agent, runId),
      context: (agent, run) => this.approvalContext(agent, run),
    })
    this.delivery = new DeliveryOperations({
      ctx,
      drive: (agent, run) => this.drive(agent, run),
      store: this.store,
      language: () => this.language(),
      config: (agent, workspace) => this.config(agent, workspace),
      workspaceFor: (agent, run) => this.workspaceFor(agent, run),
      isStopping: () => this.stopping,
      serialized: (agent, operation) => this.serialized(agent, operation),
      read: (agent, runId) => this.read(agent, runId),
      conflictFixPrompt: () => this.options.conflictFixPrompt?.(),
    })
    this.executor = new StageExecutor({
      ctx,
      store: this.store,
      language: () => this.language(),
      config: (agent, workspace) => this.config(agent, workspace),
      workspaceFor: (agent, run) => this.workspaceFor(agent, run),
    })
    this.integrationTimer = setInterval(() => this.pumpIntegrationJobs(), 1000)
    this.integrationTimer.unref?.()
    ctx.effect(() => () => this.close())
  }

  /** Stop all writers before closing persistent state. Safe to call repeatedly. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      this.stopping = true
      if (this.integrationTimer) clearInterval(this.integrationTimer)
      this.integrationTimer = undefined
      for (const entry of this.active.values()) entry.controller.abort()
      await Promise.allSettled([...this.active.values()].map(entry => entry.done))
      await Promise.allSettled([...this.integrationPumps])
      await this.delivery.close()
      await Promise.allSettled([...this.preflights.values()].map(entry => entry.done))
      this.preflights.clear()
      this.preflightDone.clear()
      this.store.close()
    })()
    return this.closing
  }

  private agentForQueuedIntegration(sessionId: string): Agent | undefined {
    try {
      return this.ctx.agents.get(sessionId as never) as Agent | undefined
    } catch {
      return undefined
    }
  }

  /**
   * Up to the configured number of different target queues may progress at
   * once. The run lock and SQLite queue lease remain the authority; a closed or
   * absent session simply leaves its job queued for a later session load.
   */
  private pumpIntegrationJobs(): void {
    if (this.stopping) return
    const limit = Math.max(1, Math.floor(this.options.maxConcurrentIntegrations?.() ?? 1))
    if (this.integrationPumps.size >= limit) return
    let schedule: IntegrationSchedule = { selected: [], deferred: [] }
    try {
      const jobs = this.store.listIntegrationJobs()
      for (const job of jobs) {
        if (job.state === 'blocked' && job.error === INTEGRATION_SESSION_UNAVAILABLE_ERROR
          && this.agentForQueuedIntegration(job.sessionId)) {
          this.store.requeueSessionDeferredJob(job.id)
        }
      }
      schedule = planIntegrationJobs(
        this.store.listIntegrationJobs(),
        sessionId => Boolean(this.agentForQueuedIntegration(sessionId)),
        new Set(this.integrationInFlight.values()),
        limit - this.integrationPumps.size,
      )
      for (const deferred of schedule.deferred) {
        this.store.deferSessionUnavailableJob(deferred.id)
        if (deferred.queueRef && deferred.candidateHead) {
          void removeQueuedCandidate(
            { sourcePath: deferred.sourcePath, sourceBranch: deferred.targetRef },
            deferred.candidateHead,
          ).catch(error => this.ctx.logger.warn('Helios could not clear a deferred queue ref: %o', error))
        }
      }
    } catch {
      return
    }
    for (const candidate of schedule.selected) {
      if (this.integrationPumps.size >= limit) break
      const agent = this.agentForQueuedIntegration(candidate.sessionId)
      if (!agent) continue
      this.integrationInFlight.set(candidate.id, candidate.queueKey)
      const task = this.delivery.resumeIntegrationJob(agent, candidate.id)
        .then(() => undefined)
        .catch(error => this.ctx.logger.warn('Helios queued integration failed for %s: %o', candidate.id, error))
        .finally(() => {
          this.integrationInFlight.delete(candidate.id)
          this.integrationPumps.delete(task)
        })
      this.integrationPumps.add(task)
    }
  }

  language(): HeliosLanguage {
    return this.options.language?.() ?? 'zh'
  }

  /** Start inputs selected for this session plus the profile's default role. */
  sessionStartOptions(agent: Agent): { role: UserRole | null; baseBranch: string | null; defaultRole: UserRole | null } {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios session settings.')
    const saved = this.store.sessionStartOptions(String(agent.session.id))
    return {
      role: saved.role ?? null,
      baseBranch: saved.baseBranch ?? null,
      defaultRole: this.options.defaultRole?.() ?? null,
    }
  }

  /** Save or clear role / base branch remembered for this session. */
  setSessionStartOptions(agent: Agent, patch: { role?: UserRole | null; baseBranch?: string | null }): { role: UserRole | null; baseBranch: string | null; defaultRole: UserRole | null } {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios session settings.')
    const clean: { role?: UserRole | null; baseBranch?: string | null } = {}
    if (patch.role !== undefined) clean.role = patch.role === null ? null : userRoleSchema.parse(patch.role)
    if (patch.baseBranch !== undefined) {
      const branch = patch.baseBranch === null ? '' : patch.baseBranch.trim()
      clean.baseBranch = branch ? (normalizeBaseBranch(branch) ?? null) : null
      if (branch && !clean.baseBranch) throw new Error(`Invalid base branch: ${patch.baseBranch}`)
    }
    this.store.setSessionStartOptions(String(agent.session.id), clean)
    return this.sessionStartOptions(agent)
  }

  /** Resolve only the root session's workspace and saved branch, never a client-supplied path. */
  async workspaceBranches(agent: Agent): Promise<WorkspaceBranchesState> {
    const { baseBranch } = this.sessionStartOptions(agent)
    const workspace = sessionCwd(this.ctx, agent)
    const isolation = !(this.options.isolationEnabled?.() ?? true) ? 'off' : this.options.isolationRequired?.() ? 'required' : 'optional'
    let configuration: WorkspaceBranchesState['configuration'] = 'invalid'
    let diagnostics: WorkspaceBranchesState['diagnostics']
    try {
      const config = this.config(agent, workspace)
      diagnostics = diagnoseWorkspace(config)
      if (config.workflows.default) configuration = config.untrusted.length || config.promptOverrides.length ? 'review' : 'valid'
    } catch { /* Never send YAML, prompt text or parser diagnostics to the composer. */ }
    return checkWorkspace({ workspace, checkedBranch: baseBranch, isolation, configuration, ...(diagnostics ? { diagnostics } : {}) })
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

  async start(agent: Agent, task: string, workflowId = 'default', intake?: StartRunInput): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot start another Helios workflow.')
      if (!task.trim()) throw new Error('Task must not be empty.')
      if (task.length > 100000) throw new Error('Task exceeds 100,000 characters.')
      const language = this.language()
      const sessionId = String(agent.session.id)
      const saved = this.store.sessionStartOptions(sessionId)
      const rawRole = (typeof intake?.role === 'string' && intake.role.trim()) || saved.role || this.options.defaultRole?.() || ''
      if (!rawRole) {
        throw new Error(pick(language,
          '进入 Helios 开发链前必须确认当前用户角色（前端 frontend、后端 backend、全栈 fullstack）。可在输入框工具行（「完全权限」旁）的角色选择里指定，或在设置中配置默认角色。',
          'Confirm the current user role (frontend, backend or fullstack) before starting. Pick it in the session start bar in the composer tool row, or configure a default role in Settings.',
        ))
      }
      const role = normalizeUserRole(rawRole)
      if (!role) {
        throw new Error(pick(language,
          `无效的用户角色：${rawRole}。请使用 frontend（前端）、backend（后端）或 fullstack（全栈）。`,
          `Invalid user role: ${rawRole}. Use frontend, backend or fullstack.`,
        ))
      }
      const rawBranch = (typeof intake?.baseBranch === 'string' && intake.baseBranch.trim()) || saved.baseBranch || ''
      if (!rawBranch) {
        throw new Error(pick(language,
          '进入 Helios 开发链前必须确认本次基于哪个分支开发（base_branch）。请在输入框工具行的基线分支控件里选择分支，或先询问用户；不要自行默认当前分支。',
          'Confirm which branch this run is based on (base_branch) in the session start bar in the composer tool row, or ask the user; never assume the current branch.',
        ))
      }
      const baseBranch = normalizeBaseBranch(rawBranch)
      if (!baseBranch) {
        throw new Error(pick(language,
          `无效的基线分支名：${rawBranch}。请提供本地分支名，例如 main 或 release/260100。`,
          `Invalid base branch name: ${rawBranch}. Supply a local branch name such as main or release/260100.`,
        ))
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
      const prepared = await prepareRunIntake({
        task: task.trim(),
        baseBranch,
        workspace,
        workflowId,
        hooks: this.intakeHooks,
        intake,
        config,
        language,
      })
      const now = new Date().toISOString()
      const isolationEnabled = this.options.isolationEnabled?.() ?? true
      const run: RunSnapshot = {
        version: 1,
        id: randomUUID(),
        sessionId: String(agent.session.id),
        workflowId,
        mode: 'standard',
        task: task.trim(),
        role,
        baseBranch,
        ...(prepared.identity ? { identity: prepared.identity } : {}),
        ...(prepared.spec ? { spec: prepared.spec } : {}),
        ...(prepared.externalContext ? { externalContext: prepared.externalContext } : {}),
        status: 'running',
        currentStage: prepared.workflow.entry,
        repositoryTargets: [],
        deliveryProtocol: 'queue-v1',
        isolationEnabled,
        isolationRequired: isolationEnabled && (this.options.isolationRequired?.() ?? false),
        preflight: {
          workspace,
          stages: Object.entries(prepared.workflow.stages).map(([id, stage]) => ({ id, agent: stage.agent, enabled: stage.enabled })),
          repositoryCount: 0,
          repositoryScanComplete: false,
          hasGitBaseline: false,
          warnings: [...new Set(prepared.preflightWarnings)],
          checkedAt: now,
        },
        approvalHistory: [],
        clarifications: [],
        qualityChecklist: [],
        tasks: [],
        gaps: [],
        principles: config.principles.enabled ? structuredClone(config.principles.rules) : [],
        workflow: structuredClone(prepared.workflow),
        agents: prepared.agents,
        stages: Object.fromEntries(Object.keys(prepared.workflow.stages).map((id) => [id, { visits: 0, status: 'pending', history: [] }])),
        createdAt: now,
        updatedAt: now,
      }
      this.parents.set(run.id, agent)
      this.store.save(agent, run)
      this.store.setSessionStartOptions(sessionId, { role, baseBranch })
      void this.ensurePreflight(agent, run).catch(error => this.ctx.logger.warn('Helios preflight failed: %o', error))
      this.drive(agent, run)
      return run
    })
  }

  private async runPreflight(agent: Agent, run: RunSnapshot): Promise<void> {
    const workspace = this.workspaceFor(agent, run)
    await runRepositoryPreflight(run, {
      workspace,
      repositoryRoots: this.config(agent, workspace).repositoryRoots,
      language: this.language(),
      registry: this.projectRegistry(),
      save: () => this.store.save(agent, run),
    })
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

  private async read(agent: Agent, runId?: string): Promise<RunSnapshot> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    await this.store.ensureLoaded(agent)
    const run = runId ? this.store.get(String(agent.session.id), runId) : this.store.latest(String(agent.session.id))
    if (!run) throw new Error(runId ? `Unknown run: ${runId}` : 'No Helios run in this session.')
    this.parents.set(run.id, agent)
    await this.approvals.recoverInterruptedPublish(agent, run)
    if (!this.store.foreignIntegrationActive(run) && reconcileInterruptedIntegration(run, this.delivery.hasActiveFix(run.id))) this.store.save(agent, run)
    const deliveryToken = deliveryTokenFor(run)
    if (deliveryToken) run.deliveryToken = deliveryToken
    else delete run.deliveryToken
    this.pump()
    return run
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

  async runCenterPage(agent: Agent, query?: RunQuery) {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    return this.store.runCenterPage(query)
  }

  async evidence(agent: Agent, runId: string, before?: number) {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    return this.store.evidence(runId, before)
  }

  async activity(agent: Agent, query: ActivityQuery) {
    return activityPreview(await this.evidence(agent, query.runId, query.before))
  }

  async pilot(agent: Agent, query: PilotQuery): Promise<PilotReport> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    return this.store.pilot(query)
  }

  async effort(agent: Agent, query: EffortQuery): Promise<EffortReport> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios effort records.')
    return this.store.effort(query)
  }

  async quality(agent: Agent, query: QualityQuery): Promise<QualityReport> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios quality records.')
    return this.store.quality(query)
  }

  async dueReviews(agent: Agent, after?: string) {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios quality records.')
    return this.store.dueReviews(after)
  }

  async cohort(agent: Agent, query: CohortQuery): Promise<CohortResult> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios pilot cohorts.')
    return this.store.cohort(query)
  }

  async deletionImpact(agent: Agent, runId: string) {
    const run = await this.inspectRun(agent, runId)
    this.assertDeletable(run)
    return this.store.deletionImpact(runId)
  }

  async inspectRun(agent: Agent, runId: string): Promise<RunSnapshot> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    const global = this.store.getGlobal(runId)
    if (!global) throw new Error(`Unknown run: ${runId}`)
    const run = global.sessionId === String(agent.session.id)
      ? await this.serialized(agent, () => this.read(agent, runId))
      : global
    const token = approvalTokenFor(run)
    if (token) run.approvalToken = token
    else delete run.approvalToken
    const deliveryToken = deliveryTokenFor(run)
    if (deliveryToken) run.deliveryToken = deliveryToken
    else delete run.deliveryToken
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
      if (run.status === 'running' && isDevelopmentStage(run.currentStage, stage && run.agents[stage.agent]?.preset, run.workflow.stages[run.currentStage]?.kind)) continue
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

  async artifactPath(agent: Agent, query: { runId: string; stage: string; attempt: number }): Promise<string> {
    const run = await this.inspectRun(agent, query.runId)
    if (String(agent.session.id) !== run.sessionId) throw new Error('Run belongs to another session.')
    const execution = run.stages[query.stage]?.history.find(item => item.attempt === query.attempt)
    if (!execution?.output) throw new Error(`No artifact for stage ${query.stage} #${query.attempt}.`)
    const path = stageArtifactPath(run.id, query.stage, query.attempt)
    try {
      if (await readFile(path, 'utf8') !== execution.output.artifact) throw new Error('artifact content changed')
    } catch {
      throw new Error(`Artifact file is unavailable for stage ${query.stage} #${query.attempt}.`)
    }
    return path
  }

  async attentionCount(agent: Agent): Promise<number> {
    if (!isRootAgent(this.ctx, agent)) throw new Error('Nested agents cannot access Helios runs.')
    return this.store.attentionCount()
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
      withBootstrapLease: async (sourcePath, operation) => {
        const bootstrapLimit = Math.max(1, Math.floor(this.options.maxConcurrentBootstraps?.() ?? 2))
        const runLimit = Math.max(1, Math.floor(this.options.maxConcurrentRuns?.() ?? 2))
        const workspaceLimit = Math.max(0, Math.floor(this.options.maxConcurrentRunsPerWorkspace?.() ?? 0))
        const workspace = this.workspaceFor(agent, run)
        let token: string | undefined
        let executionHeld = true
        while (this.canPrepareTargets(entry, run)) {
          token = this.store.tryAcquireBootstrapLease(run.id, sourcePath, workspace, bootstrapLimit)
          if (!token) {
            if (executionHeld) {
              // Waiting for initialization capacity must not occupy a global or
              // workspace execution slot. The active drive reacquires it before
              // opening the Worktree or running the bootstrap command.
              this.store.releaseExecutionLease(run)
              executionHeld = false
            }
            await new Promise(resolve => setTimeout(resolve, 200))
            continue
          }
          if (!executionHeld) {
            if (!this.store.tryAcquireExecutionLease(run, runLimit, workspaceLimit, workspace)) {
              this.store.releaseBootstrapLease(run.id, sourcePath, token)
              token = undefined
              await new Promise(resolve => setTimeout(resolve, 200))
              continue
            }
            executionHeld = true
          }
          break
        }
        if (!token) throw new Error('Run was cancelled while waiting for a Worktree bootstrap slot.')
        try {
          return await operation()
        } finally {
          this.store.releaseBootstrapLease(run.id, sourcePath, token)
        }
      },
      language: () => this.language(),
      save: () => this.store.save(agent, run),
      cleanup: async targets => removeRepositoryTargets(targets).catch(error =>
        this.ctx.logger.warn('Helios target preparation cleanup failed for %o: %o', targets.map(target => target.path), error)),
    }, selectedPaths)
  }

  private integrationDeps(agent: Agent, run: RunSnapshot): IntegrationDependencies {
    return this.delivery.integrationDeps(agent, run)
  }

  async rebase(agent: Agent, runId: string | undefined, branches: string[] | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.delivery.rebase(agent, runId, branches, expectedToken)
  }

  async revalidate(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.delivery.revalidate(agent, runId, expectedToken)
  }

  async refreshBranches(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.delivery.refreshBranches(agent, runId)
  }

  async merge(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.delivery.merge(agent, runId, expectedToken)
  }

  async abort(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.delivery.abort(agent, runId, expectedToken)
  }

  async refreshChanges(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.delivery.refreshChanges(agent, runId)
  }

  async fix(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.delivery.fix(agent, runId, expectedToken)
  }

  async apply(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.delivery.apply(agent, runId, expectedToken)
  }

  async discard(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.delivery.discard(agent, runId, expectedToken)
  }

  /** Refresh the changed-file list in the background, still through the queue. */
  private refreshChangesLater(agent: Agent, run: RunSnapshot): void {
    void this.serialized(agent, async () => {
      await refreshChanges(run, this.integrationDeps(agent, run))
    }).catch(error => this.ctx.logger.warn('Helios change collection failed: %o', error))
  }

  async pause(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      assertPublishingSettled(run)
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
      assertPublishingSettled(run)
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

  private assertDeletable(run: RunSnapshot) {
    if (!['completed', 'cancelled', 'failed'].includes(run.status)) throw new Error(`Cannot delete a ${run.status} run. Cancel it first.`)
    if (run.deliveryState === 'pending') throw new Error('Apply or discard the isolated changes before deleting this run.')
    if (run.integration?.rollback && (!run.integration.rollback.complete || run.integration.rollback.errors.length)) {
      throw new Error('Recover the incomplete delivery rollback before deleting this run.')
    }
  }

  async delete(agent: Agent, runId: string, deletionToken?: string): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      this.assertDeletable(run)
      this.assertExecutionStopped(run.id)
      const checkedToken = this.store.checkDeletion(run.id, deletionToken)
      try {
        // Idempotent: worktrees already removed by apply/discard are skipped,
        // while a cleanup that failed during apply is retried here. Applied
        // worktrees retain the dirty-worktree protection used by merge cleanup.
        const keys = await Promise.all(run.repositoryTargets.map(target => repositoryLockKey(target.sourcePath)))
        const lock = this.store.acquireRepositoryLocks(run.id, keys)
        try {
          await removeRepositoryTargets(run.repositoryTargets, { applied: run.deliveryState === 'applied' })
        } finally {
          this.store.releaseRepositoryLocks(lock)
        }
      } catch (error) {
        throw new Error(`Cannot delete this run because its isolated worktrees could not be removed: ${error instanceof Error ? error.message : String(error)}`)
      }
      run.deletedAt = new Date().toISOString()
      this.store.save(agent, run, { deletionToken: checkedToken })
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
      this.assertExecutionStopped(run.id)
      let normalizedFeedback = normalizeFeedback(feedback)
      const baselinePause = Boolean(run.baselineBlock)
      if (baselinePause || /^--(?:refresh-)?baseline(?:\s|$)/.test(normalizedFeedback ?? '')) {
        confirmBaseline(run, normalizedFeedback)
        normalizedFeedback = undefined
      } else if (normalizedFeedback?.split(/\s+/, 1)[0] === '--allow-original') {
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
      const recovery = stageRecovery(run)
      const latest = stage?.history.findLast(execution => execution.output)?.output
      const needsClarification = clarificationPause(run)
      // A custom workflow may map any outcome to `@pause`. Without resetting the
      // stage, resume reuses the completed output and immediately pauses again.
      const pausedByTransition = Boolean(definition && latest && definition.on[latest.outcome] === '@pause')
      if (recovery && ['limit', 'cycle', 'discarded'].includes(recovery.kind)) {
        throw new Error(`This run cannot be resumed after ${recovery.kind}; start a new run instead.`)
      }
      if ((needsClarification || recovery?.kind === 'target') && !normalizedFeedback) {
        throw new Error('Please answer the clarification questions before resuming.')
      }
      const failure = baselinePause || run.isolationBlockedPaths?.length ? undefined : run.error
      if (failure && definition && stage && recovery?.kind !== 'carry' && stage.status !== 'waiting_approval') {
        definition.maxVisits = Math.min(stageAttemptLimit, Math.max(definition.maxVisits, stage.visits + 1))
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
      this.assertExecutionStopped(run.id)
      const definition = run.workflow.stages[run.currentStage]
      const stage = run.stages[run.currentStage]
      if (!definition || !stage) throw new Error(`Unknown workflow stage: ${run.currentStage}`)
      const recovery = stageRecovery(run)
      if (recovery && ['limit', 'cycle', 'discarded'].includes(recovery.kind)) {
        throw new Error(`This failed run cannot be retried after ${recovery.kind}; start a new run instead.`)
      }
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
    return this.approvals.skip(agent, feedback, runId)
  }

  async clarify(agent: Agent, feedback: string, runId: string, expectedToken: string, requestRework = false): Promise<RunSnapshot> {
    return this.approvals.clarify(agent, feedback, runId, expectedToken, requestRework)
  }

  async reject(agent: Agent, feedback: string, runId: string, expectedToken: string): Promise<RunSnapshot> {
    return this.approvals.reject(agent, feedback, runId, expectedToken)
  }

  async approve(agent: Agent, runId: string, feedback: string | undefined, expectedToken: string, acknowledged?: string[]): Promise<RunSnapshot> {
    return this.approvals.approve(agent, runId, feedback, expectedToken, acknowledged)
  }

  private applyTarget(agent: Agent, run: RunSnapshot, target: string): void {
    if (target === '@complete') {
      run.status = 'completed'
      run.workflowCompletedAt = new Date().toISOString()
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
    if (target === '@complete' && run.deliveryState === 'pending') {
      try {
        // A revalidation that completed with fresh evidence turns the original
        // human merge request back into a runnable queue job.
        this.store.requeueRevalidationJobs(run.id)
      } catch (error) {
        this.ctx.logger.warn('Helios could not requeue revalidated delivery %s: %o', run.id, error)
      }
    }
  }

  private drive(agent: Agent, run: RunSnapshot): void {
    if (run.status !== 'running') {
      this.pump()
      return
    }
    this.parents.set(run.id, agent)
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
    const limit = Math.max(1, Math.floor(this.options.maxConcurrentRuns?.() ?? 2))
    const workspaceLimit = Math.max(0, Math.floor(this.options.maxConcurrentRunsPerWorkspace?.() ?? 0))
    if (!this.store.tryAcquireExecutionLease(run, limit, workspaceLimit, this.workspaceFor(agent, run))) {
      run.status = 'queued'
      this.store.save(agent, run)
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
      try {
        this.store.releaseExecutionLease(run)
      } finally {
        this.active.delete(run.id)
        if (run.status !== 'running' && run.status !== 'queued') this.parents.delete(run.id)
        this.pump()
      }
    })
  }

  private assertExecutionStopped(runId: string): void {
    if (this.active.has(runId)) {
      throw new Error(`EXECUTION_STOPPING: the previous stage is still stopping for run ${runId}; wait for its child agent to be disposed before resuming.`)
    }
    this.store.assertExecutionLeaseInactive(runId)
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

  /** An approval is reusable only for the exact execution and revisions already decided. */
  private hasCurrentApproval(run: RunSnapshot, stageId: string, execution: StageExecution): boolean {
    const output = execution.output
    const definition = run.workflow.stages[stageId]
    if (!output || !definition) return false
    const decision = run.approvalHistory.findLast(item => item.stage === stageId && item.attempt === execution.attempt)
    if (decision?.action !== 'approved' || decision.outcome !== output.outcome || decision.target !== definition.on[output.outcome]) return false
    if (!decision.approvalBasis || decision.approvalBasis !== approvalBasisFor(run, stageId, execution)) return false
    for (const target of run.repositoryTargets) {
      const expected = execution.repositoryRevisions[target.sourcePath]
      const recorded = decision.repositoryRevisions[target.checkpointed ? target.sourcePath : target.path]
      if (!expected || recorded !== expected) return false
    }
    return true
  }

  /**
   * Re-entering a verification stage after a no-op development cleanup must not
   * spend another model call or approval. Only positive review evidence at the
   * exact current revisions qualifies; testing always executes afresh.
   */
  private async reusableVerification(
    agent: Agent,
    run: RunSnapshot,
    stageId: string,
    execution: StageExecution,
  ): Promise<{ execution: StageExecution; approved: boolean } | undefined> {
    if (execution.status !== 'completed' || !execution.output) return undefined
    const definition = run.workflow.stages[stageId]
    const next = execution.output.outcome === 'approved' && definition?.on.approved
    if (runStageKind(run, stageId) !== 'review' || !next || !isTestingStageId(run, next) || !run.repositoryTargets.length) return undefined
    // This fast path is deliberately limited to checkpointed review evidence.
    // Testing is never reused here: a later verification must execute again.
    if (run.repositoryTargets.some(target => !target.checkpointed)) return undefined
    if (execution.risk && run.risk && (execution.risk.level !== run.risk.level || !sameRiskReasons(execution.risk.reasons, run.risk.reasons))) return undefined
    // Besides comparing SHAs, this rejects dirty or externally changed isolated worktrees.
    if (await changedCheckpoint(this.approvalContext(agent, run), execution)) return undefined
    for (const target of run.repositoryTargets) {
      const repository = execution.repositoryExecutions.find(item => item.sourcePath === target.sourcePath && item.path === target.path)
      const expected = execution.repositoryRevisions[target.sourcePath] ?? repository?.revision
      if (!repository?.output || !expected) return undefined
      const current = target.deliveryHead ?? target.baseHead
      if (!current || current !== expected) return undefined
    }
    return { execution, approved: this.hasCurrentApproval(run, stageId, execution) }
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
      // A prior manual skip cannot waive a later escalation to L4.
      if (stage.skip && definition.enabled && run.risk?.level === 'L4') {
        delete stage.skip
        stage.status = 'pending'
      }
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
      let reusedApproval = false
      if (!output && stage.status === 'pending' && latestExecution) {
        const reused = await this.reusableVerification(agent, run, stageId, latestExecution)
        if (reused?.execution.output) {
          output = reused.execution.output
          reusedApproval = reused.approved
          stage.status = 'completed'
          this.store.save(agent, run)
        }
      }
      if (!output) {
        if (stage.visits >= definition.maxVisits) {
          run.status = 'failed'
          run.error = stage.visits >= stageAttemptLimit
            ? `Stage ${stageId} reached the attempt limit (${stageAttemptLimit}); start a new run with the retained context instead.`
            : isTestingStageId(run, stageId) && run.risk?.level !== 'L4' && definition.skipTo !== stageId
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
      if (runStageKind(run, stageId) === 'requirements' && output.outcome === 'completed') {
        const selectedPaths = changeRepositoryPaths(output)
        // An explicit all-baseline/excluded selection means there is no code
        // target. Do not fall back to the primary checkout and spawn a design
        // child for a repository the requirements stage marked unchanged.
        if (noChangeTarget(output) && selectedPaths.length === 0) {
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
        && ((isReviewStage(stageId, preset, definition.kind) && output.outcome === 'approved')
          || (isTestingStage(stageId, preset, definition.kind) && output.outcome === 'passed'))
      // A protected test/build/CI change needs an explicit human confirmation
      // even when the review agent and the workflow would otherwise auto-advance.
      const protectedGate = isReviewStage(stageId, preset, definition.kind)
        && output.outcome === 'approved' && (run.protectedChanges?.length ?? 0) > 0
      if (!reusedApproval && (deferredGate || protectedGate || approvalGateApplies(definition, output.outcome) || riskGateApplies(run, definition.on[output.outcome]))) {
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
    const designLike = isDesignStage(stageId, profile.preset, definition.kind)
    if (designLike) delete run.contractFreeze
    const discoveryStage = isRequirementsStage(stageId, profile.preset, definition.kind) && (!run.isolationRequired || (profile.preset === 'helios-requirements' && profile.backend !== 'fork'))
    if (!discoveryStage && !await this.prepareTargets(entry, run)) return false
    if (!this.canPrepareTargets(entry, run)) return false
    // Fetch the external facts only for a stage that will actually run, and only
    // when this run has none yet (a retry or resume of an older run).
    await this.ensureExternalContext(agent, run)
    const kind = runStageKind(run, stageId)
    const perRepository = kind === 'design' || kind === 'development' || kind === 'review' || kind === 'testing'
    const parallelReadOnly = isDesignStage(stageId, profile.preset, definition.kind) || isReviewStage(stageId, profile.preset, definition.kind)
    const availableTargets = discoveryStage ? [this.primaryTarget(agent, run)] : run.repositoryTargets
    const targets = perRepository ? availableTargets : availableTargets.slice(0, 1)
    if (!targets.length) throw new Error('No repository target is available for this stage.')
    stage.visits += 1
    stage.status = 'running'
    if (stage.history.length >= maxStageHistory) {
      const removed = stage.history.splice(0, stage.history.length - maxStageHistory + 1)
      if (run.preflight && removed.length) {
        run.preflight.warnings = [...new Set([...run.preflight.warnings, `阶段 ${stageId} 仅展示最近 ${maxStageHistory} 次执行；更早的证据可通过 /helios evidence ${run.id} 查看。`])]
      }
    }
    const previousExecution = stage.history.at(-1)
    const affectedTasks = isDevelopmentStage(stageId, profile.preset, definition.kind)
      ? developmentReworkTaskIds(run, previousExecution)
      : undefined
    const execution: StageExecution = {
      attempt: stage.visits,
      usage: emptyUsage(),
      status: 'running',
      repositoryExecutions: [],
      repositoryRevisions: {},
      batches: [],
      taskPlanHash: taskPlanHash(run.tasks),
      startedAt: new Date().toISOString(),
    }
    stage.history.push(execution)
    this.store.save(agent, run)
    const checksDelivery = isDeliveryCheckStage(stageId, profile.preset, definition.kind)
    const assertDeliveryUnchanged = async () => {
      if (!checksDelivery || entry.controller.signal.aborted) return
      const change = await checkpointChange(this.approvalContext(entry.parent, run), execution)
      if (!change) return
      throw new Error(pick(this.language(),
        `验证期间交付发生变化：${change.reason}。本次 ${stageId} 验证结果已作废，现场已保留；宿主没有自动提交、清理或转交开发。请检查变化，只清理已确认由验证产生的副作用并恢复先前交付内容，然后从当前阶段恢复。`,
        `Delivery changed during verification: ${change.reason}. The ${stageId} result is discarded and the worktree is preserved; the host did not auto-commit, clean or reroute to development. Inspect the change, remove only confirmed verification side effects to restore the recorded delivery, then resume this stage.`,
      ))
    }
    try {
      const config = this.config(agent, this.workspaceFor(agent, run))
      const stageEntry = { ...entry, tokenPrices: config.tokenPricesUsdPerMillion }
      await runBeforeStageHooks(this.beforeStageHooks, {
        run,
        stageId,
        config,
        language: this.language(),
      })
      // Freeze one policy for every repository/batch in this attempt. Later
      // changes to the diff affect the next attempt, not the historical policy.
      execution.risk = assessRisk(run)
      await writeRunContextArtifact(run)
      await assertDeliveryUnchanged()
      await mapConcurrent(targets, parallelReadOnly ? 4 : 2, async (target, index) => {
        await this.executor.executeRepository(stageEntry, run, execution, stageId, profile, target, index, previousExecution, affectedTasks)
      }, entry.controller.signal)
      const outputs = execution.repositoryExecutions.flatMap(item => item.output ? [item.output] : [])
      if (outputs.length !== targets.length) throw new Error(`Stage ${stageId} did not produce output for every repository.`)
      const aggregated = aggregateRepositoryOutputs(execution.repositoryExecutions, this.language())
      flagUnverifiedCrossEnd(run, stageId, profile, aggregated)
      await runGatePipeline(this.gates, {
        ...this.stageGateContext(agent, run),
        agent,
        run,
        stageId,
        profile,
        designLike,
        aggregated,
        repositoryExecutions: execution.repositoryExecutions,
      })
      // Decisions the human already made belong in the specification the later
      // stages read, not only in the run snapshot they never see.
      if (isRequirementsStage(stageId, profile.preset, definition.kind)) {
        const recorded = withClarificationRecord(
          aggregated.output.artifact,
          { items: run.clarifications, feedback: run.feedback },
          this.language(),
        )
        if (recorded.length <= 200000) aggregated.output.artifact = recorded
      }
      validateEvidence(run, stageId, profile.preset, aggregated.output, this.language())
      await assertDeliveryUnchanged()
      if (isDevelopmentStage(stageId, profile.preset, definition.kind) && aggregated.output.outcome === 'completed') {
        for (const item of execution.repositoryExecutions) {
          const target = targets.find(target => target.sourcePath === item.sourcePath)
          if (!target?.isolated || !target.checkpointed) continue
          entry.controller.signal.throwIfAborted()
          item.revision = await checkpointDelivery(target, deliveryCommitMessage(run, target.sourcePath), () => this.store.save(agent, run))
          this.store.save(agent, run)
        }
      }
      execution.output = aggregated.output
      if (kind === 'testing' && execution.output.outcome === 'passed') {
        // Include signals first observed in the new output. Check every row,
        // even if the aggregated display has clipped the list to 50 checks.
        const risk = assessRisk(run)
        const missing = missingRiskChecks(risk, outputs.flatMap(output => output.checks))
        if (missing.length) {
          // Keep per-repository diagnostics, not a passing aggregate verdict.
          run.risk = risk
          delete execution.output
          const tags = missing.map(reason => `[risk:${reason}]`).join(', ')
          throw new Error(pick(this.language(),
            `L4 专项检查缺失或未通过：${tags}。请恢复测试，执行对应命令并以这些标记开头记录检查。`,
            `Missing or unsuccessful L4 checks: ${tags}. Resume testing, run the relevant commands and prefix each check name with its tag.`))
        }
      }
      if (!await writeStageArtifact(run.id, stageId, execution.attempt, execution.output.artifact)) {
        this.ctx.logger.warn('Helios could not persist the stage artifact for %s/%s', run.id, stageId)
      }
      if (aggregated.warnings.length && run.preflight) {
        run.preflight.warnings = [...new Set([...run.preflight.warnings, ...aggregated.warnings])]
      }
      const firstChildId = execution.repositoryExecutions[0]?.childSessionId
      if (firstChildId) execution.childSessionId = firstChildId
      execution.repositoryRevisions = Object.fromEntries(execution.repositoryExecutions.flatMap(item => item.revision ? [[item.sourcePath, item.revision]] : []))
      const revision = execution.repositoryExecutions[0]?.revision
      if (revision) execution.revision = revision
      // Change collection can still fail. Do not seal this attempt as completed
      // until all fallible stage work has finished.
      if (isDevelopmentStage(stageId, profile.preset, definition.kind)) {
        await refreshChanges(run, this.integrationDeps(agent, run), { throwOnError: true })
      }
      execution.status = 'completed'
      execution.endedAt = new Date().toISOString()
      stage.status = 'completed'
      this.store.save(agent, run)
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


  private async ensureExternalContext(agent: Agent, run: RunSnapshot): Promise<void> {
    if (!this.recoverExternalContext || run.externalContext || !isRootAgent(this.ctx, agent)) return
    const workspace = this.workspaceFor(agent, run)
    await loadRunExternalContext(run, this.config(agent, workspace).context, workspace, this.language(), () => this.store.save(agent, run))
  }
}
