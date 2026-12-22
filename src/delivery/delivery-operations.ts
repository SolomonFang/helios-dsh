import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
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
  rebaseRun,
  revalidateRun,
  refreshBranchLists,
  refreshChanges,
  resolveConflictWithAgent,
  startConflictFix,
  type FixResolution,
  type FixRunner,
  type IntegrationDependencies,
} from '../integration.js'
import { removeRepositoryTargets } from '../isolation.js'

export interface DeliveryOperationsHost {
  ctx: Context
  store: RunStore
  language(): HeliosLanguage
  config(agent: Agent, workspace: string): ResolvedConfig
  workspaceFor(agent: Agent, run: RunSnapshot): string
  isStopping(): boolean
  serialized<T>(agent: Agent, operation: () => Promise<T>): Promise<T>
  read(agent: Agent, runId?: string): Promise<RunSnapshot>
  conflictFixPrompt?(): string | undefined
}

/** Delivery apply/rebase/merge/discard and conflict-fix child lifecycle. */
export class DeliveryOperations {
  private readonly ctx: Context
  private readonly store: RunStore
  private readonly fixes = new Map<string, AbortController>()

  constructor(private readonly host: DeliveryOperationsHost) {
    this.ctx = host.ctx
    this.store = host.store
  }

  hasActiveFix(runId: string): boolean {
    return this.fixes.has(runId)
  }

  close(): void {
    for (const controller of this.fixes.values()) controller.abort()
    this.fixes.clear()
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

  private serialized<T>(agent: Agent, operation: () => Promise<T>): Promise<T> {
    return this.host.serialized(agent, operation)
  }

  private read(agent: Agent, runId?: string): Promise<RunSnapshot> {
    return this.host.read(agent, runId)
  }

  private conflictFixProfile(agent: Agent, run: RunSnapshot): AgentDefinition | undefined {
    const config = this.config(agent, this.workspaceFor(agent, run))
    return resolveConflictFixAgent(config.agents, this.host.conflictFixPrompt?.() ?? '')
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

  integrationDeps(agent: Agent, run: RunSnapshot): IntegrationDependencies {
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
    if (this.host.isStopping()) return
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

}
