import type { Agent } from '@deepseek-ai/dsh-agent'
import { approveApproval, rejectApproval, skipTesting, type ApprovalContext } from './approval.js'
import { assertApprovalToken } from './approval-token.js'
import { applyClarificationAnswers, formatClarificationFeedback } from './clarify.js'
import { recoverPublishIntent } from './publish.js'
import type { RunSnapshot } from './domain.js'

/** Use the same session queue, scoped read and transition callbacks as the runner. */
export interface ApprovalOperationsHost {
  serialized<T>(agent: Agent, operation: () => Promise<T>): Promise<T>
  read(agent: Agent, runId?: string): Promise<RunSnapshot>
  context(agent: Agent, run: RunSnapshot): ApprovalContext
}

/** Pause/cancel must respect the same publishing lock as human decisions. */
export function assertPublishingSettled(run: RunSnapshot): void {
  if (run.publish?.status === 'publishing') {
    throw new Error('Interface publishing is in progress; wait for it to finish before changing the approval or run state.')
  }
}

/** Human decisions only. Read the latest run *inside* the queue; never queue a
 * second command to reject after recording clarification answers. */
export class ApprovalOperations {
  constructor(private readonly host: ApprovalOperationsHost) {}

  /** Called by the host during an already serialized session read. */
  async recoverInterruptedPublish(agent: Agent, run: RunSnapshot): Promise<void> {
    const publish = run.publish
    if (publish?.status !== 'publishing') return
    const context = this.host.context(agent, run)
    const startedAt = Date.parse(publish.checkedAt)
    const timeoutMs = context.config().publish.timeoutMs
    if (Number.isFinite(startedAt) && Date.now() - startedAt <= timeoutMs * 4 + 5000) return
    try {
      run.publish = await recoverPublishIntent(publish, context.config().publish, context.language)
    } catch (error) {
      run.publish = {
        ...publish,
        status: 'failed',
        reason: `Interface publishing recovery could not verify the target document. No retry or rollback was attempted: ${error instanceof Error ? error.message : String(error)}`,
        checkedAt: new Date().toISOString(),
      }
    }
    context.save()
  }

  private decide(agent: Agent, runId: string | undefined, operation: (context: ApprovalContext) => Promise<RunSnapshot>) {
    return this.host.serialized(agent, async () => {
      const run = await this.host.read(agent, runId)
      assertPublishingSettled(run)
      return operation(this.host.context(agent, run))
    })
  }

  approve(agent: Agent, runId: string, feedback: string | undefined, expectedToken: string, acknowledged?: string[]) {
    return this.decide(agent, runId, context => approveApproval(context, feedback, expectedToken, acknowledged))
  }

  reject(agent: Agent, feedback: string, runId: string, expectedToken: string) {
    return this.decide(agent, runId, context => rejectApproval(context, feedback, expectedToken))
  }

  skip(agent: Agent, feedback?: string, runId?: string) {
    return this.decide(agent, runId, context => skipTesting(context, feedback))
  }

  clarify(agent: Agent, feedback: string, runId: string, expectedToken: string, requestRework = false) {
    return this.decide(agent, runId, async context => {
      const { run } = context
      if (run.status !== 'waiting_approval') throw new Error(`Cannot record clarifications for a ${run.status} run.`)
      if (!run.clarifications.length) throw new Error('This run has no clarification choices to record.')
      assertApprovalToken(run, expectedToken)
      const answers = run.clarifications.map(item => ({ ...item }))
      const changed = applyClarificationAnswers(answers, feedback)
      const decisionFeedback = formatClarificationFeedback(answers, context.language)
      if (requestRework && changed.length) {
        // Keep the original token valid through rejection. Only commit answers
        // with the transition, never leak them into the cache on a failed gate.
        return rejectApproval({
          ...context,
          applyTarget: target => {
            run.clarifications = answers
            context.applyTarget(target)
          },
        }, decisionFeedback, expectedToken)
      }
      run.clarifications = answers
      run.feedback = decisionFeedback
      context.save()
      return run
    })
  }
}
