import type { RunSnapshot, StageOutput } from '../domain.js'
import { deliveryDecision } from '../integration-rules.js'
import { stageRecovery } from '../stage-recovery.js'
import { acceptanceGaps } from '../verification.js'
import { acceptanceGapLabel } from './summary.js'
import { conciseTaskLabel } from './run-center-logic.js'
import { stageLabel, type HeliosTranslate } from './copy.js'

export interface RunCardAttentionItem {
  id: string
  text: string
  tone: 'info' | 'warning' | 'error'
}

const actionable = /[?？]$|^(?:请|是否需要|是否|能否|需要用户|需要您|需要你|确认|选择|提供|说明)|^(?:please|confirm|select|provide|specify|authorize)\b|需要(?:用户|您|你)(?:明确)?(?:回答|确认|授权|选择|提供|补充)/i
const genericClarification = /^(?:当前阶段)?需要(?:补充|更多)信息[。.]?$/

function plainMarkdown(value: string): string {
  return value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:#{1,6}\s+|>|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Extract questions or explicit decisions, never the whole diagnostic artifact. */
export function clarificationItems(summary: string, artifact: string, limit = 20): string[] {
  const collect = (source: string): string[] => {
    const items: string[] = []
    let fenced = false
    for (const line of source.split(/\r?\n/)) {
      if (/^\s*```/.test(line)) {
        fenced = !fenced
        continue
      }
      if (fenced || /^\s*\|/.test(line)) continue
      const plain = plainMarkdown(line)
      if (!plain || genericClarification.test(plain)) continue
      const sentences = plain.match(/[^。！？!?]+[。！？!?]?/g) ?? [plain]
      for (const sentence of sentences) {
        const candidate = sentence.trim()
        if (!candidate || !actionable.test(candidate)) continue
        const text = conciseTaskLabel(candidate, 240)
        if (!items.includes(text)) items.push(text)
        if (items.length >= limit) return items
      }
    }
    return items
  }
  const items = collect(summary)
  for (const item of collect(artifact)) {
    if (!items.includes(item)) items.push(item)
    if (items.length >= limit) break
  }
  return items.slice(0, limit)
}

function latestOutput(run: RunSnapshot): StageOutput | undefined {
  return run.stages[run.currentStage]?.history.findLast(item => item.output)?.output
}

/** Only current, actionable work belongs on the collapsed conversation card. */
export function runCardAttention(run: RunSnapshot, t: HeliosTranslate): RunCardAttentionItem[] {
  const output = latestOutput(run)
  const recovery = stageRecovery(run)
  if (recovery) {
    if (recovery.kind === 'questions' || recovery.kind === 'target') {
      // New agents write summary as the concise action list. Legacy snapshots
      // fall back to the full artifact; the expanded recovery view merges both.
      const summaryQuestions = clarificationItems(output?.summary ?? '', '')
      const questions = summaryQuestions.length ? summaryQuestions : clarificationItems('', run.feedback ?? output?.artifact ?? '')
      if (questions.length) return [
        ...questions.slice(0, 3).map((text, index) => ({ id: `question-${index}`, text, tone: 'warning' as const })),
        ...(questions.length > 3 ? [{ id: 'more-questions', text: t('card.attention.more', { count: questions.length - 3 }), tone: 'info' as const }] : []),
      ]
      return [{ id: 'questions', text: t('card.attention.clarificationFallback'), tone: 'warning' }]
    }
    const reason = run.error?.replace(/\s+/g, ' ').trim()
    if ((recovery.kind === 'retry' || recovery.kind === 'error') && reason) {
      return [{ id: `${recovery.kind}-reason`, text: conciseTaskLabel(reason, 240), tone: run.status === 'failed' ? 'error' : 'warning' }]
    }
    return [{
      id: recovery.kind,
      text: t(`recovery.${recovery.kind}.body`, { count: 100, target: t('status.completed') }),
      tone: recovery.kind === 'limit' || recovery.kind === 'cycle' || recovery.kind === 'discarded' ? 'error' : 'warning',
    }]
  }

  if (run.status === 'waiting_approval') {
    const severe = (output?.findings ?? []).filter(finding => typeof finding !== 'string' && (finding.severity === 'critical' || finding.severity === 'high'))
      .sort((left, right) => (typeof left === 'string' || typeof right === 'string') ? 0 : (left.severity === right.severity ? 0 : left.severity === 'critical' ? -1 : 1))
    if (severe.length) return [
      ...severe.slice(0, 3).map((finding, index) => ({
        id: `finding-${index}`,
        text: typeof finding === 'string' ? finding : finding.message,
        tone: 'error' as const,
      })),
      ...(severe.length > 3 ? [{ id: 'more-findings', text: t('card.attention.more', { count: severe.length - 3 }), tone: 'info' as const }] : []),
    ]
    return [{ id: 'approval', text: t('card.attention.approval', { stage: stageLabel(t, run.currentStage) }), tone: 'info' }]
  }

  if (run.status === 'completed') {
    const gaps = acceptanceGaps(run)
    if (gaps.length) return gaps.map(gap => ({ id: gap, text: acceptanceGapLabel(run, gap, t), tone: 'warning' }))
    const decision = deliveryDecision(run)
    if (decision.attention === 'apply') return [{ id: 'apply', text: t('card.attention.deliveryApply'), tone: 'info' }]
    if (decision.attention === 'verify') return [{ id: 'verify', text: t('card.attention.deliveryVerify'), tone: 'warning' }]
    if (decision.attention === 'recover') {
      const conflict = decision.notice === 'rebaseConflict' || decision.notice === 'fixFailed'
      return [{ id: 'recover', text: t(conflict ? 'card.attention.integrationConflict' : 'card.attention.integrationFailed'), tone: 'error' }]
    }
  }
  return []
}
