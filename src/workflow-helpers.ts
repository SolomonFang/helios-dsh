import type { AggregatedStageOutput } from './aggregate.js'
import { runCrossEndSignal } from './cross-end.js'
import type { AgentDefinition, RunSnapshot, WorkflowStage } from './domain.js'
import { isRequirementsStage } from './stage-kind.js'
import { findingSource } from './finding-evidence.js'

/**
 * Pick the rework target for an implicit gate raised by deferred criteria.
 *
 * Such a gate has no configured `rejectTo`, so a rejection follows the stage's
 * non-approving transition: review `changes_requested` → development, testing
 * `failed` → development.
 */
export function reworkTarget(definition: WorkflowStage, outcome: string): string | undefined {
  const approved = definition.on[outcome]
  return Object.entries(definition.on)
    .find(([candidate, target]) => candidate !== outcome && target !== approved && !target.startsWith('@'))?.[1]
}

/** Concatenate the assistant's text blocks; used to salvage a text-only reply. */
export function assistantText(blocks: ReadonlyArray<unknown> | undefined): string {
  if (!Array.isArray(blocks)) return ''
  const parts: string[] = []
  for (const block of blocks) {
    const record = block as { type?: unknown; text?: unknown }
    if (record?.type === 'text' && typeof record.text === 'string' && record.text.trim()) parts.push(record.text)
  }
  return parts.join('\n\n')
}

export type InterruptionReason = 'pause' | 'cancel' | 'timeout'

/**
 * Turn an abort that no other code path persisted into an explicit paused state.
 * `pause()` and `cancel()` already write their own status before aborting, so only
 * timeouts (and rare races) reach this helper; leaving the run in `running` would
 * make it look active forever and block `/helios resume`.
 */
export function pauseInterruptedStage(run: RunSnapshot, stageId: string, reason?: InterruptionReason): void {
  const definition = run.workflow.stages[stageId]
  const profile = definition ? run.agents[definition.agent] : undefined
  run.status = 'paused'
  run.error = reason === 'timeout'
    ? `Stage ${stageId} timed out after ${profile?.timeoutMs ?? 0}ms.`
    : `Stage ${stageId} was interrupted before its state could advance; resume when ready.`
}

export async function mapConcurrent<T>(items: T[], limit: number, operation: (item: T, index: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let nextIndex = 0
  let failure: unknown
  const worker = async () => {
    while (!failure) {
      if (signal?.aborted) return
      const index = nextIndex++
      if (index >= items.length) return
      const item = items[index]!
      try {
        await operation(item, index)
      } catch (error) {
        failure ??= error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  if (failure) throw failure
}

export function normalizeFeedback(value: string | undefined): string | undefined {
  const feedback = value?.trim()
  if (feedback && feedback.length > 200000) throw new Error('Feedback exceeds 200,000 characters.')
  return feedback || undefined
}

export function transition(run: RunSnapshot, outcome: string): string {
  const target = run.workflow.stages[run.currentStage]?.on[outcome]
  if (!target) throw new Error(`No transition for ${run.currentStage}.${outcome}`)
  return target
}

export function flagUnverifiedCrossEnd(run: RunSnapshot, stageId: string, profile: AgentDefinition, aggregated: AggregatedStageOutput): void {
  if (isRequirementsStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind) && aggregated.output.outcome === 'needs_clarification') {
    // Pausing for a human is legitimate, but a cross-platform question left
    // unverified should at least be visible on the card.
    const signal = runCrossEndSignal(run)
    const excluded = (aggregated.output.repositoryExclusions ?? []).filter(entry => entry.reason.trim().length >= 12)
    if (signal.required && aggregated.output.repositoryPaths.length <= 1 && !excluded.length && aggregated.output.findings.length < 50) {
      aggregated.output.findings.push({
        severity: 'medium',
        file: 'repositoryComparisons',
        code: findingSource({ labels: signal.labels, anchors: signal.anchors, repositoryPaths: aggregated.output.repositoryPaths, repositoryExclusions: excluded }),
        message: `端间差异（${signal.labels.join('、') || '跨端'}）未做对端对照：只检查了主仓库，也没有给出排除理由${signal.anchors.length ? `；可用锚点：${signal.anchors.join('、')}` : ''}。`,
      })
    }
  }
}
