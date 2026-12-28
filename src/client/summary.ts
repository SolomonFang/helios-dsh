/** Locale-aware run result summary; the host command keeps its plain-text form. */
import type { AcceptanceCriterion, RunSnapshot } from '../domain.js'
import { acceptanceGaps, reviewResult, verificationResult, type AcceptanceGap } from '../verification.js'
import { riskReasonText } from '../risk.js'
import { clarificationValue } from '../clarify.js'
import type { HeliosKey } from './locales/index.js'
import { formatDateTime, formatDuration, getActiveLocale, stageLabel, statusLabel, type HeliosTranslate } from './copy.js'
import { deliveryDisplayStatus } from './run-center-logic.js'

const OUTCOME_KEYS: Record<string, HeliosKey> = {
  completed: 'card.outcome.completed',
  needs_clarification: 'card.outcome.needsClarification',
  approved: 'card.outcome.approved',
  changes_requested: 'card.outcome.changesRequested',
  passed: 'card.outcome.passed',
  failed: 'card.outcome.failed',
  blocked: 'card.outcome.blocked',
  skipped: 'card.outcome.skipped',
}

const SEVERITY_KEYS: Record<string, HeliosKey> = {
  critical: 'card.severity.critical',
  high: 'card.severity.high',
  medium: 'card.severity.medium',
  low: 'card.severity.low',
  info: 'card.severity.info',
}

const CHECK_KEYS: Record<string, HeliosKey> = {
  passed: 'card.check.passed',
  failed: 'card.check.failed',
  warning: 'card.check.warning',
  skipped: 'card.check.skipped',
}

const CRITERION_KEYS: Record<string, HeliosKey> = {
  met: 'card.criterion.met',
  unmet: 'card.criterion.unmet',
  pending: 'card.criterion.pending',
  not_applicable: 'card.criterion.notApplicable',
  deferred: 'card.criterion.deferred',
}

const EVIDENCE_KEYS: Record<string, HeliosKey> = {
  code: 'card.evidence.code',
  review: 'card.evidence.review',
  test: 'card.evidence.test',
}

export function acceptanceGapLabel(run: RunSnapshot, gap: AcceptanceGap, t: HeliosTranslate) {
  if (gap === 'delivery') {
    const status = deliveryDisplayStatus(run)
    if (status !== 'pending') return statusLabel(t, status)
  }
  return t(`summary.gap.${gap}`)
}

function label(t: HeliosTranslate, keys: Record<string, HeliosKey>, value: string): string {
  const key = keys[value]
  return key ? t(key) : value
}

/** Keep run/model-owned text inline without letting it author the summary skeleton. */
function markdownText(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/([\\`*_[\]{}()#!_>~|])/g, '\\$1')
}

function evidenceText(t: HeliosTranslate, criterion: AcceptanceCriterion): string {
  const parts = criterion.evidence.map(item =>
    `${label(t, EVIDENCE_KEYS, item.kind)}${item.reference ? `:${markdownText(item.reference)}` : ''} ${markdownText(item.detail)}`)
  return parts.join('; ')
}

/** Markdown summary whose labels follow the active locale; run data is never translated. */
export function buildLocalizedSummary(run: RunSnapshot, t: HeliosTranslate): string {
  const actual = verificationResult(run)
  const gaps = acceptanceGaps(run)
  const durationSeconds = (Date.parse(run.workflowCompletedAt ?? '') - Date.parse(run.createdAt)) / 1000
  const revision = Object.values(run.stages)
    .flatMap(stage => stage.history)
    .filter(execution => execution.revision)
    .sort((left, right) => Date.parse(right.endedAt ?? right.startedAt) - Date.parse(left.endedAt ?? left.startedAt))[0]?.revision
  const targets = run.repositoryTargets.length
    ? run.repositoryTargets
      .map(target => [target.sourcePath, target.sourceBranch?.replace(/^refs\/heads\//, '') ?? target.baseBranch, target.deliveryHead, target.isolated ? t('summary.isolatedTarget') : t('summary.workspaceTarget')].filter(Boolean).join(' '))
      .join(', ')
    : t('summary.mainWorkspace')
  const lines: string[] = [
    `# ${t('summary.title')}`,
    '',
    `- ${t('summary.task')}: ${markdownText(run.task)}`,
    ...(run.risk ? [`- ${t('card.risk')}: ${run.risk.level} · ${run.risk.reasons.map(key => riskReasonText(key, getActiveLocale().startsWith('zh') ? 'zh' : 'en')).join(t('card.listSeparator'))}`] : []),
    `- ${t('card.review')}: ${t(`verification.${reviewResult(run)}`)}`,
    `- ${t('summary.workflow')}: ${run.workflowId}`,
    `- ${t('summary.mode')}: ${t(`mode.${run.mode}` as HeliosKey)}`,
    `- ${t('summary.completedAt')}: ${formatDateTime(t, run.workflowCompletedAt)}`,
    `- ${t('verification.testing')}: ${t(`verification.${actual.testing}`)}`,
    `- ${t('verification.finalApproval')}: ${t(`verification.${actual.finalApproval}`)}`,
    `- ${t('summary.acceptance')}: ${gaps.length ? gaps.map(gap => acceptanceGapLabel(run, gap, t)).join(t('card.listSeparator')) : t('summary.acceptanceComplete')}`,
    `- ${t('summary.duration')}: ${formatDuration(t, durationSeconds)}`,
    `- ${t('summary.revision')}: ${revision ?? t('summary.noRecord')}`,
    `- ${t('summary.approvals')}: ${run.approvalHistory.length}`,
    `- ${t('summary.deliveryState')}: ${run.deliveryState ? statusLabel(t, deliveryDisplayStatus(run)) : t('summary.nonIsolated')}`,
    `- ${t('summary.targets')}: ${markdownText(targets)}`,
    ...(run.clarifications.length ? [`- ${t('summary.clarifications')}: ${markdownText(run.clarifications.map(item => `${item.question} → ${clarificationValue(item)}`).join(t('card.listSeparator')))}`] : []),
    '',
    `## ${t('summary.stages')}`,
  ]
  for (const [stageId, definition] of Object.entries(run.workflow.stages)) {
    const state = run.stages[stageId]
    const execution = state?.history.findLast(item => item.output)
    lines.push('', `### ${stageLabel(t, stageId)}`)
    if (state?.skip) {
      lines.push(`- ${t('summary.skipped')}${state.skip.reason ? `: ${markdownText(state.skip.reason)}` : ''}`)
      continue
    }
    if (!definition.enabled) {
      lines.push(`- ${t('summary.skipped')}`)
      continue
    }
    lines.push(`- ${t('summary.executions', { count: state?.visits ?? 0 })}`)
    if (!execution?.output) {
      lines.push(`- ${t('summary.noArtifact')}`)
      continue
    }
    const output = execution.output
    lines.push(
      `- ${t('summary.outcome')}: ${label(t, OUTCOME_KEYS, output.outcome)}`,
      `- ${t('summary.stageSummary')}: ${markdownText(output.summary)}`,
    )
    if (execution.revision) lines.push(`- ${t('summary.codeVersion')}: ${execution.revision}`)
    for (const repository of execution.repositoryExecutions) {
      if (repository.revision) lines.push(`- ${t('summary.repositoryVersion')}: ${markdownText(repository.sourcePath)} ${repository.revision}`)
    }
    if (output.findings.length) {
      lines.push(`- ${t('summary.findings')}:`, ...output.findings.map(finding =>
        `  - ${label(t, SEVERITY_KEYS, finding.severity)} ${markdownText(finding.message)}${finding.file ? ` (${markdownText(finding.file)}${finding.line ? `:${finding.line}` : ''})` : ''}`))
    }
    if (output.checks.length) {
      lines.push(`- ${t('summary.checks')}:`, ...output.checks.map(check =>
        `  - ${markdownText(check.name)} [${label(t, CHECK_KEYS, check.status)}]${check.command ? ` · ${markdownText(check.command)}` : ''}`))
    }
    if (output.acceptanceCriteria.length) {
      lines.push(`- ${t('summary.criteria')}:`, ...output.acceptanceCriteria.map(criterion => {
        const evidence = evidenceText(t, criterion)
        return `  - ${markdownText(criterion.id)} [${label(t, CRITERION_KEYS, criterion.status)}] ${markdownText(criterion.text)}${evidence ? `\n    ${t('summary.evidence')}: ${evidence}` : ''}`
      }))
    }
  }
  if (run.approvalHistory.length) {
    lines.push('', `## ${t('summary.approvalDecisions')}`)
    for (const decision of run.approvalHistory) {
      const action = decision.action === 'approved' ? t('summary.approved')
        : decision.action === 'rejected' ? t('summary.rejected')
          : t('summary.skipped')
      lines.push(
        '',
        `### ${stageLabel(t, decision.stage)} · ${action}`,
        `- ${t('summary.time')}: ${formatDateTime(t, decision.decidedAt)}`,
        `- ${t('summary.attempt')}: ${decision.attempt}`,
        `- ${t('summary.destination')}: ${markdownText(decision.outcome)} → ${markdownText(decision.target)}`,
        ...(decision.feedback ? [`- ${t('summary.feedback')}: ${markdownText(decision.feedback)}`] : []),
      )
    }
  }
  if (run.preflight?.warnings.length) {
    lines.push('', `## ${t('summary.startupWarnings')}`, ...run.preflight.warnings.map(warning => `- ${markdownText(warning)}`))
  }
  return lines.join('\n')
}
