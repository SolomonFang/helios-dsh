import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import { repositoryLockKey } from '../repository-lock-key.js'
import { errorMessage } from '../agent-failure.js'
import { resolveConflictFixAgent } from '../config.js'
import type { AgentDefinition, ResolvedConfig, RunSnapshot } from '../domain.js'
import type { HeliosLanguage } from '../language.js'
import { captureChildEvents } from '../child-events.js'
import type { RunStore } from '../run-store.js'
import {
  abortRun,
  completeConflictFix,
  mergeRun,
  queuedDeliveryNeedsRebase,
  rebaseRun,
  revalidateRun,
  refreshBranchLists,
  refreshChanges,
  holdQueuedDelivery,
  resolveConflictWithAgent,
  startConflictFix,
  type FixResolution,
  type FixRunner,
  type IntegrationDependencies,
} from '../integration.js'
import {
  queuedDeliveryRef,
  queuedPublishReadiness,
  removeQueuedCandidate,
  removeRepositoryTargets,
} from '../isolation.js'
import {
  deliveryDecision,
  integrationBlockMessage,
  isolatedTargets,
  requireDeliveryAction,
  usesQueuedDelivery,
} from '../integration-rules.js'
import { integrationQueueTarget, singletonQueueTarget, type IntegrationJob, type IntegrationJobState } from '../integration-jobs.js'
import { assertDeliveryToken } from '../delivery-confirmation.js'
export interface DeliveryOperationsHost {
  ctx: Context
  store: RunStore
  language(): HeliosLanguage
  config(agent: Agent, workspace: string): ResolvedConfig
  workspaceFor(agent: Agent, run: RunSnapshot): string
  isStopping(): boolean
  serialized<T>(agent: Agent, operation: () => Promise<T>): Promise<T>
  read(agent: Agent, runId?: string): Promise<RunSnapshot>
  drive(agent: Agent, run: RunSnapshot): void
  conflictFixPrompt?(): string | undefined
}

/** Delivery apply/rebase/merge/discard and conflict-fix child lifecycle. */
export class DeliveryOperations {
  private readonly ctx: Context
  private readonly store: RunStore
  private readonly fixes = new Map<string, AbortController>()
  private readonly operations = new Set<Promise<unknown>>()

  constructor(private readonly host: DeliveryOperationsHost) {
    this.ctx = host.ctx
    this.store = host.store
  }

  hasActiveFix(runId: string): boolean {
    return this.fixes.has(runId)
  }

  async close(): Promise<void> {
    for (const controller of this.fixes.values()) controller.abort()
    await Promise.allSettled([...this.operations])
  }

  private track<T>(promise: Promise<T>): Promise<T> {
    this.operations.add(promise)
    return promise.finally(() => this.operations.delete(promise))
  }

  private async repositoryKeys(run: RunSnapshot): Promise<string[]> {
    return Promise.all(run.repositoryTargets.map(async target => {
      return repositoryLockKey(target.sourcePath)
    }))
  }

  private async acquire(run: RunSnapshot) {
    return this.store.acquireRepositoryLocks(run.id, await this.repositoryKeys(run))
  }

  private async withLocks<T>(run: RunSnapshot, operation: () => Promise<T>): Promise<T> {
    const lock = await this.acquire(run)
    return this.track((async () => {
      try { return await operation() }
      finally { this.store.releaseRepositoryLocks(lock) }
    })())
  }

  private language(): HeliosLanguage {
    return this.host.language()
  }

  private queuedJobOutcome(run: RunSnapshot): { state: Exclude<IntegrationJobState, 'processing'>; error?: string } {
    if (run.deliveryState === 'applied') return { state: 'applied' }
    if (run.deliveryState === 'discarded') return { state: 'cancelled' }
    const action = deliveryDecision(run).actions.merge
    const state = run.integration?.status === 'conflict' ? 'conflict'
      : run.integration?.status === 'failed' ? 'blocked'
      : !action.enabled && (action.reason === 'reapprovalRequired' || action.reason === 'verificationRequired') ? 'needs_revalidation'
        : !action.enabled ? 'blocked' : 'queued'
    const error = state === 'queued' ? undefined
      : run.integration?.message ?? (!action.enabled ? integrationBlockMessage(action.reason, 'merge') : undefined)
    return { state, ...(error ? { error } : {}) }
  }

  private async settleIntegrationJob(
    job: IntegrationJob,
    run: RunSnapshot,
    result?: 'published' | 'integrated' | 'waiting',
  ): Promise<void> {
    if (!job.leaseToken) return
    const targets = isolatedTargets(run)
    if (result === 'integrated' && targets.length === 1
      && targets[0]!.deliveryHead && targets[0]!.deliveryBase) {
      const target = targets[0]!
      this.store.releaseIntegrationJob(job.id, job.leaseToken, 'integrated', undefined, {
        queueRef: queuedDeliveryRef(target),
        head: target.deliveryHead!,
        base: target.deliveryBase!,
      })
      return
    }
    const outcome = this.queuedJobOutcome(run)
    this.store.releaseIntegrationJob(job.id, job.leaseToken, outcome.state, outcome.error)
    if (job.queueRef && job.candidateHead && targets[0]) {
      await removeQueuedCandidate(targets[0], job.candidateHead)
    }
  }

  /**
   * Replay onto the selected target branch's current tip in the run's own
   * worktree, then apply through the short publisher transaction. Caller owns
   * the queue lease and delivery token/authorization.
   */
  private async processQueuedDelivery(
    agent: Agent,
    run: RunSnapshot,
    holdWhenUnsafe: boolean,
  ): Promise<'published' | 'integrated' | 'waiting'> {
    if (await queuedDeliveryNeedsRebase(run)) {
      await rebaseRun(run, this.integrationDeps(agent, run))
      if (!deliveryDecision(run).actions.merge.enabled) return 'waiting'
    }
    requireDeliveryAction(run, 'merge')
    if (holdWhenUnsafe) {
      const target = isolatedTargets(run)[0]
      if (target && !(await queuedPublishReadiness(target)).ready) {
        await holdQueuedDelivery(run, this.integrationDeps(agent, run))
        return 'integrated'
      }
    }
    await this.withLocks(run, () => mergeRun(run, this.integrationDeps(agent, run)))
    return run.deliveryState === 'applied' ? 'published' : 'waiting'
  }

  /**
   * Worker entry point for a persisted merge request. The original human merge
   * authorization is retained in the job; this method never creates a request.
   */
  async resumeIntegrationJob(agent: Agent, jobId: string): Promise<boolean> {
    return this.serialized(agent, async () => {
      const job = this.store.claimIntegrationJob(jobId)
      if (!job?.leaseToken) return false
      try {
        const run = await this.read(agent, job.runId)
        if (run.deliveryState === 'discarded' || !usesQueuedDelivery(run)
          || !deliveryDecision(run).actions.merge.enabled) {
          await this.settleIntegrationJob(job, run)
          return false
        }
        const result = await this.processQueuedDelivery(agent, run, true)
        await this.settleIntegrationJob(job, run, result)
        return run.deliveryState === 'applied'
      } catch (error) {
        if (job.queueRef && job.candidateHead) {
          await removeQueuedCandidate({ sourcePath: job.sourcePath, sourceBranch: job.targetRef }, job.candidateHead)
        }
        this.store.releaseIntegrationJob(job.id, job.leaseToken, 'blocked', errorMessage(error))
        throw error
      }
    })
  }

  private config(agent: Agent, workspace: string): ResolvedConfig {
    return this.host.config(agent, workspace)
  }

  private workspaceFor(agent: Agent, run: RunSnapshot): string {
    return this.host.workspaceFor(agent, run)
  }

  private serialized<T>(agent: Agent, operation: () => Promise<T>): Promise<T> {
    return this.host.serialized(agent, operation)
  }

  private read(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.host.read(agent, runId)
  }

  private conflictFixProfile(agent: Agent, run: RunSnapshot): AgentDefinition | undefined {
    const config = this.config(agent, this.workspaceFor(agent, run))
    return resolveConflictFixAgent(config.agents, this.host.conflictFixPrompt?.() ?? '', config.conflictFixOverrides)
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
        const result = await Promise.race([
          activation.result,
          new Promise<never>((_, reject) => {
            const stop = () => reject(new Error('Conflict fix was interrupted; the child activation is being disposed.'))
            if (options.signal.aborted) stop()
            else options.signal.addEventListener('abort', stop, { once: true })
          }),
        ])
        await capture.ready()
        const diagnostic = result.diagnostic?.trim() || capture.failureDetail()
        return {
          result: {
            stopReason: result.stopReason,
            ...(diagnostic ? { diagnostic } : {}),
          },
          dispose: () => activation.dispose(),
          childId: String(activation.childId),
        }
      } catch (error) {
        await activation.dispose().catch(cleanupError => this.ctx.logger.warn('Helios conflict-fix cleanup failed: %o', cleanupError))
        await capture.ready()
        throw new Error(`Conflict-fix agent did not return a result (child ${activation.childId}): ${capture.failureDetail() ?? errorMessage(error)}`)
      } finally {
        capture.dispose()
      }
    }
  }

  integrationDeps(agent: Agent, run: RunSnapshot): IntegrationDependencies {
    return {
      persist: checkpoint => this.store.save(agent, run, checkpoint),
      logger: this.ctx.logger,
      language: this.language(),
      fixRunner: this.fixRunner(agent),
      fixProfile: () => this.conflictFixProfile(agent, run),
    }
  }

  private conflictFixTimeout(agent: Agent, run: RunSnapshot): number {
    return this.conflictFixProfile(agent, run)?.timeoutMs ?? 600000
  }

  async rebase(agent: Agent, runId: string | undefined, branches: string[] | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      requireDeliveryAction(run, 'rebase')
      assertDeliveryToken(run, expectedToken)
      if (usesQueuedDelivery(run) && !branches?.length) {
        // The delivery is replayed only into the run's isolated worktree. The
        // target branch is read, never written, so no repository lock is held.
        await rebaseRun(run, this.integrationDeps(agent, run))
      } else {
        await this.withLocks(run, () => rebaseRun(run, this.integrationDeps(agent, run), branches?.length ? { branches } : {}))
      }
      return run
    })
  }

  async revalidate(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      requireDeliveryAction(run, 'revalidate')
      assertDeliveryToken(run, expectedToken)
      await this.withLocks(run, () => revalidateRun(run, this.integrationDeps(agent, run)))
      if (run.status === 'running') this.host.drive(agent, run)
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

  async merge(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      requireDeliveryAction(run, 'merge')
      assertDeliveryToken(run, expectedToken)
      const target = usesQueuedDelivery(run) ? singletonQueueTarget(run.repositoryTargets) : undefined
      const queueTarget = target ? integrationQueueTarget(target) : undefined
      const pendingJob = target && queueTarget ? this.store.ensureIntegrationJob(run, queueTarget) : undefined
      const job = pendingJob ? this.store.claimIntegrationJob(pendingJob.id) : undefined
      if (pendingJob && !job) {
        if (pendingJob.leaseOwner || pendingJob.state === 'processing') {
          throw new Error(`This integration job is already being processed by another Helios host; retry after it finishes: ${pendingJob.targetRef}`)
        }
        if (pendingJob.queueRef && pendingJob.candidateHead && target) {
          await removeQueuedCandidate(target, pendingJob.candidateHead)
        }
        run.integration = {
          action: 'merge',
          status: 'idle',
          stage: 'queued',
          attempt: run.integration?.attempt ?? 0,
          conflicts: [],
          fixAttempts: [],
        }
        this.store.save(agent, run)
        return run
      }
      try {
        let result: 'published' | 'integrated' | 'waiting' | undefined
        if (usesQueuedDelivery(run)) {
          result = await this.processQueuedDelivery(agent, run, Boolean(job))
        } else {
          await this.withLocks(run, () => mergeRun(run, this.integrationDeps(agent, run)))
        }
        if (job) await this.settleIntegrationJob(job, run, result)
        return run
      } catch (error) {
        if (job?.leaseToken) this.store.releaseIntegrationJob(job.id, job.leaseToken, 'blocked', errorMessage(error))
        throw error
      }
    })
  }

  async abort(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      requireDeliveryAction(run, 'abort')
      assertDeliveryToken(run, expectedToken)
      await this.withLocks(run, () => abortRun(run, this.integrationDeps(agent, run)))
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
  async fix(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      requireDeliveryAction(run, 'fix')
      assertDeliveryToken(run, expectedToken)
      const timeout = this.conflictFixTimeout(agent, run)
      const queued = usesQueuedDelivery(run)
      const lock = queued ? undefined : await this.acquire(run)
      const controller = new AbortController()
      this.fixes.set(run.id, controller)
      const timer = setTimeout(() => controller.abort(), timeout)
      timer.unref()
      try {
        await startConflictFix(run, this.integrationDeps(agent, run))
      } catch (error) {
        clearTimeout(timer)
        this.fixes.delete(run.id)
        if (lock) this.store.releaseRepositoryLocks(lock)
        throw error
      }
      this.track(this.finishConflictFix(agent, run, controller, timer, timeout, lock))
      return run
    })
  }

  private async finishConflictFix(agent: Agent, run: RunSnapshot, controller: AbortController, timer: NodeJS.Timeout, timeout: number, lock: { token: string; keys: readonly string[] } | undefined): Promise<void> {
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
      const resolving = resolveConflictWithAgent(run, this.integrationDeps(agent, run), { signal: controller.signal })
        .catch(error => ({ status: 'failed' as const, error: error instanceof Error ? error.message : String(error) }))
      resolution = await Promise.race([resolving, aborted])
      if (controller.signal.aborted && resolution.status === 'failed') {
        // The timeout settles the user-facing race first, but it must not make
        // the repository writable while the old child is still disposing. The
        // fix runner resolves only after activation disposal has finished.
        resolution = await resolving
      }
      if (controller.signal.aborted && resolution.status === 'failed') {
        this.ctx.logger.warn('Helios conflict fix aborted after %dms: %s', timeout, resolution.error ?? 'no error')
      }
    } catch (error) {
      resolution = { status: 'failed', error: error instanceof Error ? error.message : String(error) }
    } finally {
      clearTimeout(timer)
      if (onAbort) controller.signal.removeEventListener('abort', onAbort)
    }
    try {
      if (this.host.isStopping()) return
      await this.serialized(agent, async () => {
        await completeConflictFix(run, this.integrationDeps(agent, run), resolution)
      })
    } catch (error) {
      this.ctx.logger.warn('Helios conflict fix could not finish: %o', error)
    } finally {
      this.fixes.delete(run.id)
      if (lock) this.store.releaseRepositoryLocks(lock)
    }
  }

  async apply(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.merge(agent, runId, expectedToken)
  }

  async discard(agent: Agent, runId: string | undefined, expectedToken: string | undefined): Promise<RunSnapshot> {
    return this.serialized(agent, async () => {
      const run = await this.read(agent, runId)
      requireDeliveryAction(run, 'discard')
      assertDeliveryToken(run, expectedToken)
      return this.withLocks(run, async () => {
        // Source recovery requires an explicit abort. Clean up any remaining
        // worktree operation before removing its files.
        if (run.integration?.resumePoints?.length || run.integration?.status === 'conflict' || run.integration?.status === 'failed') {
          await abortRun(run, this.integrationDeps(agent, run))
          const rollback = run.integration?.rollback
          if (rollback && (!rollback.complete || rollback.errors.length)) {
            throw new Error(`Discard was blocked because the interrupted delivery could not be fully recovered: ${rollback.errors.join('; ') || 'rollback incomplete'}. Review the source repository before discarding.`)
          }
        }
        await removeRepositoryTargets(run.repositoryTargets)
        const job = this.store.latestIntegrationJob(run.id)
        if (job && job.state !== 'applied' && job.state !== 'cancelled' && !job.leaseOwner) {
          this.store.updateIntegrationJob(job.id, 'cancelled')
          const target = isolatedTargets(run)[0]
          if (target && job.queueRef && job.candidateHead) {
            await removeQueuedCandidate(target, job.candidateHead)
          }
        }
        run.deliveryState = 'discarded'
        delete run.changes
        delete run.integration
        this.store.save(agent, run)
        return run
      })
    })
  }

}
