import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent'
import { createHash } from 'node:crypto'
import { agentStopDetail, errorMessage } from '../agent-failure.js'
import { writeStageArtifact } from '../artifacts.js'
import { buildStagePrompt } from '../prompt.js'
import { acceptanceBaseline, staleCodeEvidence, validateEvidence } from '../evidence.js'
import { deliveryCommitMessage } from '../delivery.js'
import { mergeBatchOutputs, planBatches, type BatchOutput, type BatchPlan, type BatchProgress } from '../batches.js'
import { checkpointDelivery } from '../isolation.js'
import { captureRevision } from '../revision.js'
import { parseOutputText } from '../stage-output.js'
import { bindPassedChecksToHost } from '../execution-evidence.js'
import { captureChildEvents, type ChildEventCapture } from '../child-events.js'
import { childMeter } from '../child-usage.js'
import { pick, type HeliosLanguage } from '../language.js'
import { isDevelopmentStage, isRequirementsStage, isDesignStage, isReviewStage, isTestingStage } from '../stage-kind.js'
import { assistantText } from '../workflow-helpers.js'
import { repositoryLockKey } from '../repository-lock-key.js'
import type { RunStore } from '../run-store.js'
import type { AgentDefinition, RepositoryExecution, ResolvedConfig, RepositoryTarget, RunSnapshot, StageBatch, StageExecution, StageOutput } from '../domain.js'

export interface ActiveRun {
  tokenPrices?: ResolvedConfig['tokenPricesUsdPerMillion']
  parent: Agent
  controller: AbortController
  reason?: 'pause' | 'cancel' | 'timeout'
  redrive: boolean
  done: Promise<void>
}

export interface StageExecutorHost {
  ctx: Context
  store: RunStore
  language(): HeliosLanguage
  config(agent: Agent, workspace: string): ResolvedConfig
  workspaceFor(agent: Agent, run: RunSnapshot): string
}

/** Stable, bounded identity for one exact stage/repository/batch activation. */
export function stageChildName(runId: string, stageId: string, attempt: number, index: number, batchIndex?: number): string {
  const digest = createHash('sha256').update(`${runId}\0${stageId}\0${attempt}\0${index}\0${batchIndex ?? ''}`).digest('hex').slice(0, 10)
  return `a-${runId.slice(0, 6)}-${digest}`
}

/** Runs one repository of a stage, including task batching and child activation lifecycle. */
export class StageExecutor {
  private readonly ctx: Context
  private readonly store: RunStore

  constructor(private readonly host: StageExecutorHost) {
    this.ctx = host.ctx
    this.store = host.store
  }

  private language(): HeliosLanguage {
    return this.host.language()
  }

  private config(agent: Agent, workspace: string): ResolvedConfig {
    return this.host.config(agent, workspace)
  }

  private workspaceFor(agent: Agent, run: RunSnapshot): string {
    return this.host.workspaceFor(agent, run)
  }

  async executeRepository(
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
    entry.controller.signal.throwIfAborted()
    if (target.isolated && target.path !== target.sourcePath) {
      return this.executeRepositoryUnlocked(entry, run, execution, stageId, profile, target, index, previousExecution, affectedTasks)
    }
    const lock = this.host.store.acquireRepositoryLocks(run.id, [await repositoryLockKey(target.sourcePath)])
    try {
      return await this.executeRepositoryUnlocked(entry, run, execution, stageId, profile, target, index, previousExecution, affectedTasks)
    } finally {
      this.host.store.releaseRepositoryLocks(lock)
    }
  }

  private async executeRepositoryUnlocked(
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
    const samePlan = previousExecution?.taskPlanHash === execution.taskPlanHash
    const hasFailedRepository = previousExecution?.repositoryExecutions.some(item => item.status === 'failed') ?? false
    const canReuse = previousExecution?.status !== 'failed' || hasFailedRepository
    const conflictingOutcomes = previousExecution?.error?.startsWith('Repositories returned conflicting outcomes:') ?? false
    // Missing aggregate L4 evidence can pause a stage even though every
    // repository returned successfully. Reusing them would repeat that failure.
    const freshVerification = execution.risk?.level === 'L4' && isTestingStage(stageId, profile.preset, definition.kind)
    const resumeCompleted = samePlan && hasFailedRepository && !freshVerification && previousExecution?.status === 'failed' && !conflictingOutcomes && previousRepository?.status === 'completed'
    // Tasks without an explicit repository may affect any target, so only a
    // definitely unrelated task set lets this repository reuse its result.
    const affectedForRepository = affectedTasks
      ? run.tasks.some(task => affectedTasks.has(task.id) && (!task.repository || task.repository === target.sourcePath || task.repository === target.path))
      : undefined
    const skipUnaffected = canReuse && isDevelopmentStage(stageId, profile.preset, definition.kind)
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
    if (!isDevelopmentStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind)) return { batches: [], warnings: [] }
    const settings = this.config(agent, this.workspaceFor(agent, run)).batches
    if (!settings.enabled) return { batches: [], warnings: [] }
    const plan = planBatches(run.tasks, {
      maxTasks: settings.maxTasks,
      maxBatches: settings.maxBatches,
      repository: target.sourcePath,
      repositoryAliases: [target.path],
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
    const samePlan = previousExecution?.taskPlanHash === execution.taskPlanHash
    const canReuse = previousExecution?.status !== 'failed' || previousExecution.repositoryExecutions.some(item => item.status === 'failed')
    const total = plan.batches.length
    const completed: BatchOutput[] = []
    const progress: BatchProgress[] = []
    const ownedBySomeBatch = new Set(plan.batches.flatMap(batch => batch.tasks.flatMap(task => task.acceptance)))
    const baseline = acceptanceBaseline(run, stageId)
    const unassignedCriteria = baseline?.acceptanceCriteria.map(criterion => criterion.id).filter(id => !ownedBySomeBatch.has(id)) ?? []
    const resumePrevious = samePlan && (previousExecution?.status === 'failed' || previousExecution?.output?.outcome === 'needs_clarification')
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
      const previous = samePlan ? previousExecution?.batches?.find(item =>
        item.repository === target.sourcePath
        && item.taskIds.join('\u0000') === taskIds.join('\u0000')
        && item.status === 'completed'
        && item.output,
      ) : undefined
      const unaffected = affectedTasks !== undefined && !taskIds.some(id => affectedTasks.has(id))
      if (previous?.output && canReuse && (resumePrevious || unaffected)) {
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
    let disposal: Promise<void> | undefined
    let abortListener: (() => void) | undefined
    let disposeActivation: (() => Promise<void>) | undefined
    repositoryExecution.promptChars = (repositoryExecution.promptChars ?? 0) + promptText.length
    try {
      const agentOptions: AgentOptions = {
        ...(profile.provider && profile.model ? { provider: profile.provider, model: profile.model } : {}),
        ...(profile.reasoningEffort ? { reasoningEffort: profile.reasoningEffort as AgentOptions['reasoningEffort'] } : {}),
        ...(profile.maxTokens ? { maxTokens: profile.maxTokens } : {}),
      }
      const outputScope = {
        contract: isRequirementsStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind),
        design: isDesignStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind),
        review: isReviewStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind),
      }
      activation = await this.ctx.subagents.startActivation({
        provider: profile.backend,
        parent: agent,
        cwd: target.path,
        label: `${definition.agent}: ${run.task.slice(0, 80)}`,
        name: stageChildName(run.id, stageId, execution.attempt, index, batchIndex),
        prompt: [{ type: 'text', text: promptText }],
        // The fork provider inherits the parent composition and rejects
        // agentPreset (capabilities.agentPreset === false).
        ...(profile.backend === 'fork' ? {} : { agentPreset: profile.preset }),
        agentOptions,
        maxDepth: 1,
        delivery: 'caller',
        signal: entry.controller.signal,
      }).catch(error => {
        throw new Error(`Could not start stage agent ${definition.agent} for ${target.sourcePath}: ${errorMessage(error)}. Check the provider/model configuration and child-agent capacity, then resume the stage.`)
      })
      repositoryExecution.childCalls = (repositoryExecution.childCalls ?? 0) + 1
      disposeActivation = () => {
        disposal ??= activation!.dispose().catch(error => {
          this.ctx.logger.warn('Helios child cleanup failed: %o', error)
        })
        return disposal
      }
      // The start signal covers publication only. After publication, stopping
      // this exact activation requires disposal. Delay the abort rejection
      // until disposal so entry.done also means the child can no longer write.
      const aborted = new Promise<never>((_, reject) => {
        abortListener = () => {
          void disposeActivation!().then(() => {
            // A committed result may be queued in the same task as the abort.
            // Give that result one macrotask to win before falling back to an
            // interruption when the backend never settles activation.result.
            setTimeout(() => reject(new Error(
              `Stage agent ${definition.agent} was interrupted (child ${activation!.childId}).`,
            )), 0)
          })
        }
        if (entry.controller.signal.aborted) abortListener()
        else entry.controller.signal.addEventListener('abort', abortListener, { once: true })
      })
      // DSH disposes a local child (removing it from ctx.agents) before it
      // settles activation.result, so the child's log must be observed while it
      // is still alive; every registry read after the result is undefined.
      // Reused repositories and batches never enter this path. Each fresh
      // child has its own sequence space, even during parallel execution.
      if (!entry.controller.signal.aborted) {
        capture = captureChildEvents(this.ctx, activation.childId,
          execution.usage && childMeter(execution.usage, entry.tokenPrices ?? [], execution.usageRoutes ??= []))
      }
      const childCapture = capture
      if (!repositoryExecution.childSessionId) repositoryExecution.childSessionId = String(activation.childId)
      if (!entry.controller.signal.aborted) this.store.save(agent, run)
      let result
      try {
        result = await Promise.race([
          activation.result.catch(error => {
            throw new Error(`Stage agent ${definition.agent} did not return a result (child ${activation!.childId}): ${childCapture?.failureDetail() ?? errorMessage(error)}`)
          }),
          aborted,
        ])
      } catch (error) {
        await capture?.ready()
        throw error
      }
      await capture?.ready()
      const text = assistantText(result.output) || childCapture?.salvageText() || ''
      // An abort can race a completed reply. Keep that valid output so the
      // outer loop can pause cleanly, but never let a successful parse hide a
      // provider error or another abnormal stop.
      const completed = result.stopReason === 'completed'
        || (result.stopReason === 'aborted' && entry.controller.signal.aborted)
      if (!completed) {
        const saved = text ? await writeStageArtifact(run.id, stageId, execution.attempt, text, '-text-only') : undefined
        throw new Error(
          `Agent stopped with ${result.stopReason}: ${agentStopDetail(result, {
            failureDetail: () => childCapture?.failureDetail(),
          })}${saved ? `; its text reply was saved to ${saved}` : ''}`,
        )
      }
      let output: StageOutput
      try {
        output = parseOutputText(text, definition.outcomes, outputScope)
      } catch (error) {
        const saved = text ? await writeStageArtifact(run.id, stageId, execution.attempt, text, '-text-only') : undefined
        throw new Error(
          `Agent stopped with ${result.stopReason}: ${errorMessage(error)}${saved ? `; its text reply was saved to ${saved}` : ''}`,
        )
      }
      if (isTestingStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind) && output.outcome === 'passed') {
        bindPassedChecksToHost(output, childCapture?.events() ?? [])
      }
      return output
    } finally {
      if (abortListener) entry.controller.signal.removeEventListener('abort', abortListener)
      capture?.dispose()
      if (activation) await disposeActivation?.()
    }
  }

}
