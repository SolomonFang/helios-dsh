import { createElement, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'
import { runSnapshotSchema, type Clarification, type RunSnapshot, type RunStageState, type StageFinding } from '../domain.js'
import { clarificationPayload, clarificationValue } from '../clarify.js'
import { contractSummary } from '../contract.js'
import { endLabel } from '../coverage.js'
import { commandWithRunId } from '../format.js'
import { conciseTaskLabel, deliveryDisplayStatus } from './run-center-logic.js'
import { claimRunNotification, runCenterStateKey } from './run-center-logic.js'
import { deliveryDecision } from '../integration-rules.js'
import { actionLabel, formatDateTime, formatDuration, getActiveLocale, modeLabel, stageLabel, statusLabel, type HeliosTranslate } from './copy.js'
import type { CardKey } from './locales/card.js'
import { Icon } from './icons.js'
import { DeliveryIntegration } from './integration.js'
import { ApprovalComparison } from './approval-comparison.js'
import { ApprovalDecision, approvalRoute } from './approval-decision.js'
import { DeliveryOverview, ManualAcceptance, detailAction, riskReasons } from './delivery-overview.js'
import { requiredRiskAcknowledgements } from '../risk.js'
import type { ActivityLoader } from '../activity.js'
import { RunActivity } from './activity.js'
import { runStageKind } from '../stage-kind.js'
import { RUN_RECORD } from '../records.js'
import { acceptanceGaps, verificationPlan, verificationResult, type AcceptanceGap } from '../verification.js'
import { recoveryDraftKey, stageRecovery } from '../stage-recovery.js'
import { StageRecoveryPanel } from './recovery.js'
import { acceptanceGapLabel, buildLocalizedSummary } from './summary.js'
import { theme, tone } from './theme.js'
import { buttonStyle } from './ui.js'
import { InlineConfirmation } from './confirmation.js'
import { acceptanceGapStage, approvalBasisVisible, defaultArtifactStage, findingChangeFile, followingArtifactStage, runDeliveryMetrics, runDetailIntentForAction, type RunDetailIntent, type RunWorkspace } from './run-card-logic.js'
import { DiffDrawer, type HistoricalDiffReader } from './diff-drawer.js'
import { AfterSidebarOpen, SidebarDiff } from './sidebar-diff.js'
import { isAcceptedCommandError } from './command-result.js'
import { MarkdownArtifact } from './markdown.js'
import { CompactRunAttention, CompactRunMeta, CompactRunProgress } from './run-card-compact.js'
import { ArtifactOpenButton } from './artifact-open.js'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'helios-run': RunSnapshot | HeliosRunReference
  }
}

export interface HeliosRunReference {
  runId: string
}

function isRunSnapshot(data: RunSnapshot | HeliosRunReference | null | undefined): data is RunSnapshot {
  return data !== null && data !== undefined && 'stages' in data
}

function runReferenceFromResult(event: { data?: unknown }): HeliosRunReference | null {
  const message = (event.data as { message?: { isError?: unknown; content?: unknown } } | undefined)?.message
  if (!message || message.isError || !Array.isArray(message.content)) return null
  const text = message.content.find(block => (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string')
  if (!text) return null
  try {
    const payload = JSON.parse((text as { text: string }).text) as { id?: unknown; workflow?: unknown; currentStage?: unknown; status?: unknown }
    return typeof payload.id === 'string' && payload.id && typeof payload.workflow === 'string'
      && typeof payload.currentStage === 'string' && typeof payload.status === 'string' ? { runId: payload.id } : null
  } catch {
    return null
  }
}

function runReferenceFromCommand(event: { data?: unknown }): HeliosRunReference | null {
  const data = event.data as { kind?: unknown; text?: unknown } | undefined
  if (data?.kind !== 'success' || typeof data.text !== 'string') return null
  const id = /^Started Helios run\.\s*\nRun:\s*([0-9a-f-]{36})\b/m.exec(data.text)?.[1]
  return id ? { runId: id } : null
}

export const runNodeDefinition: ConversationNodeDefinition<RunSnapshot | HeliosRunReference | null> = {
  kind: 'helios-run',
  target: 'chat',
  match: (event) => {
    if (event.type === RUN_RECORD) {
      const data = event.data as { id?: unknown } | undefined
      return data && typeof data.id === 'string' ? { id: data.id, role: 'start' } : null
    }
    if (event.type === 'tool/result') {
      const reference = runReferenceFromResult(event)
      return reference ? { id: reference.runId, role: 'start' } : null
    }
    if (event.type === 'command/done') {
      const reference = runReferenceFromCommand(event)
      return reference ? { id: reference.runId, role: 'start' } : null
    }
    return null
  },
  start: (_context, match) => {
    if (match.event.type === RUN_RECORD) {
      const parsed = runSnapshotSchema.safeParse(match.event.data)
      return parsed.success ? parsed.data : null
    }
    if (match.event.type === 'tool/result') return runReferenceFromResult(match.event)
    if (match.event.type === 'command/done') return runReferenceFromCommand(match.event)
    return { runId: '' }
  },
  update: (context, match) => {
    if (match.event.type === RUN_RECORD) {
      const parsed = runSnapshotSchema.safeParse(match.event.data)
      return parsed.success ? parsed.data : null
    }
    if (match.event.type === 'tool/result') {
      const reference = runReferenceFromResult(match.event)
      return reference && !isRunSnapshot(context.state) ? reference : context.state
    }
    if (match.event.type === 'command/done') {
      const reference = runReferenceFromCommand(match.event)
      return reference && !isRunSnapshot(context.state) ? reference : context.state
    }
    return context.state
  },
  buildViewNode: (context) => {
    if (!context.state || (!isRunSnapshot(context.state) && !context.state.runId)) return null
    return {
      key: context.key,
      kind: 'helios-run',
      id: context.id,
      target: 'chat',
      anchorSeq: context.start?.event.seq ?? 0,
      location: context.start?.location ?? { kind: 'unresolved' },
      visibility: 'visible',
      groupTree: 'turn',
      data: context.state,
    }
  },
}

const statusColor: Record<RunSnapshot['status'], string> = {
  queued: theme.tertiary,
  running: theme.business,
  waiting_approval: theme.warning,
  paused: theme.tertiary,
  completed: theme.success,
  cancelled: theme.tertiary,
  failed: theme.error,
}

const severityKeys: Record<StageFinding['severity'], CardKey> = {
  critical: 'card.severity.critical',
  high: 'card.severity.high',
  medium: 'card.severity.medium',
  low: 'card.severity.low',
  info: 'card.severity.info',
}
const severityRank: Record<StageFinding['severity'], number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }

const checkStatusKeys = {
  passed: 'card.check.passed',
  failed: 'card.check.failed',
  warning: 'card.check.warning',
  skipped: 'card.check.skipped',
} as const

const criterionStatusKeys = {
  pending: 'card.criterion.pending',
  met: 'card.criterion.met',
  unmet: 'card.criterion.unmet',
  not_applicable: 'card.criterion.notApplicable',
  deferred: 'card.criterion.deferred',
} as const

const evidenceKindKeys = {
  code: 'card.evidence.code',
  review: 'card.evidence.review',
  test: 'card.evidence.test',
} as const

const decisionActionKeys = {
  approved: 'card.approvalHistory.approved',
  rejected: 'card.approvalHistory.rejected',
  skipped: 'card.approvalHistory.skipped',
} as const

const outcomeKeys: Record<string, CardKey> = {
  completed: 'card.outcome.completed',
  needs_clarification: 'card.outcome.needsClarification',
  approved: 'card.outcome.approved',
  changes_requested: 'card.outcome.changesRequested',
  passed: 'card.outcome.passed',
  failed: 'card.outcome.failed',
  blocked: 'card.outcome.blocked',
  running: 'card.outcome.running',
}

const targetKeys: Record<string, CardKey> = {
  '@complete': 'card.target.complete',
  '@pause': 'card.target.pause',
  '@fail': 'card.target.fail',
}

const cardStyle: CSSProperties = {
  border: `1px solid ${theme.border}`,
  borderRadius: theme.radiusXLarge,
  padding: 22,
  margin: '14px 0',
  display: 'grid',
  gap: 18,
  background: `linear-gradient(160deg, ${tone(theme.business, 4)}, transparent 36%), ${theme.card}`,
  color: theme.primary,
  boxShadow: `0 1px 2px ${tone(theme.primary, 3)}, 0 12px 32px ${tone(theme.primary, 6)}`,
}

function severityLabel(t: HeliosTranslate, severity: StageFinding['severity']): string {
  return t(severityKeys[severity])
}

/** Known outcomes translate; custom outcome ids stay verbatim. */
function outcomeText(t: HeliosTranslate, outcome: string): string {
  const key = outcomeKeys[outcome]
  return key ? t(key) : outcome
}

/** Fixed targets translate; stage ids fall back to the shared stage labels. */
function targetText(t: HeliosTranslate, target: string): string {
  const key = targetKeys[target]
  return key ? t(key) : stageLabel(t, target)
}

function isolationBlocked(run: RunSnapshot): boolean {
  return run.status === 'paused' && Boolean(run.isolationBlockedPaths?.length || run.baselineBlock)
}

function waitingForClarification(run: RunSnapshot): boolean {
  if (run.status !== 'paused' || isolationBlocked(run)) return false
  return stageRecovery(run)?.kind === 'questions'
}

function statusText(t: HeliosTranslate, run: RunSnapshot): string {
  if (run.status === 'completed') return statusLabel(t, deliveryDisplayStatus(run))
  if (isolationBlocked(run)) return t(run.baselineBlock ? 'card.baseline.title' : 'card.isolation.title')
  if (run.status === 'paused' && run.error) return statusLabel(t, 'pausedError')
  if (waitingForClarification(run)) return t('card.status.needsClarification')
  if (run.status === 'waiting_approval') {
    const output = run.stages[run.currentStage]?.history.findLast(item => item.output)?.output
    return output?.outcome === 'failed' ? t('card.status.confirmRework') : statusLabel(t, 'waiting_approval')
  }
  return statusLabel(t, run.status)
}

function statusTone(run: RunSnapshot): RunSnapshot['status'] {
  if (run.status === 'completed' && run.deliveryState === 'pending') {
    const status = deliveryDisplayStatus(run)
    return status === 'integrating' ? 'running' : status === 'integrationFailed' ? 'failed' : 'waiting_approval'
  }
  if (run.status === 'completed' && run.deliveryState === 'discarded') return 'cancelled'
  if (isolationBlocked(run)) return 'waiting_approval'
  if (run.status === 'paused' && run.error) return 'failed'
  if (waitingForClarification(run)) return 'waiting_approval'
  return run.status
}

function buildCommand(action: string, feedback: string): string {
  const trimmed = feedback.trim()
  return trimmed ? `/helios ${action} ${trimmed}` : `/helios ${action}`
}

const RunDuration = memo(function RunDuration({ createdAt, t }: { createdAt: string; t: HeliosTranslate }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return <span className="helios-meta-item"><Icon name="clock" size={14} />{formatDuration(t, (now - Date.parse(createdAt)) / 1000)}</span>
})

interface HeaderProps {
  run: RunSnapshot
  compact: boolean
  active: boolean
  notificationsSupported: boolean
  notificationPermission: NotificationPermission
  notificationBusy: boolean
  onEnableNotifications: () => void
  t: HeliosTranslate
}

const RunCardHeader = memo(function RunCardHeader({ run, compact, active, notificationsSupported, notificationPermission, notificationBusy, onEnableNotifications, t }: HeaderProps) {
  const color = statusColor[statusTone(run)]
  const text = statusText(t, run)
  const title = run.identity?.title?.trim() ? conciseTaskLabel(run.identity.title, 120) : compact ? conciseTaskLabel(run.task, 120) : t('card.title')
  const subtitle = compact
    ? `${t('card.title')} · ${run.role ? t(('card.role.' + run.role) as CardKey) : modeLabel(t, run.mode ?? 'standard')}`
    : `${run.workflowId} · ${modeLabel(t, run.mode ?? 'standard')} · ${run.id.slice(0, 8)}`
  return (
    <header className="helios-run-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <div className="helios-run-heading" style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
        <span className="helios-brand">H</span>
        <div style={{ minWidth: 0 }}>
          <div className="helios-run-title" title={compact ? run.task : undefined} style={{ fontSize: 16, lineHeight: '22px', fontWeight: 650, letterSpacing: '-.01em' }}>{title}</div>
          <div className="helios-run-subtitle" style={{ fontSize: 11, lineHeight: '17px', color: theme.tertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{subtitle}</div>
        </div>
      </div>
      <div className="helios-run-header-actions" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {notificationsSupported && notificationPermission === 'default' && active ? (
          <button
            type="button"
            aria-label={t('card.header.notifyEnable')}
            title={t('card.header.notifyScope')}
            style={{ ...buttonStyle('secondary', notificationBusy), minHeight: 32, padding: '5px 9px', fontSize: 12 }}
            disabled={notificationBusy}
            onClick={onEnableNotifications}
          ><Icon name="bell" size={14} />{notificationBusy ? t('card.header.notifyBusy') : t('card.header.notifyAction')}</button>
        ) : null}
        <span
          key={`${run.id}-${run.status}-${text}`}
          className="helios-status-badge"
          data-live={run.status === 'running'}
          role="status"
          aria-live="polite"
          style={{ borderColor: tone(color, 24), background: tone(color, 9), color }}
        ><span className="helios-status-dot" />{text}</span>
      </div>
    </header>
  )
})

interface TaskSectionProps {
  task: string
  expanded: boolean
  onToggle: () => void
  t: HeliosTranslate
}

const TaskSection = memo(function TaskSection({ task, expanded, onToggle, t }: TaskSectionProps) {
  const needsCollapse = task.length > 120 || task.split('\n').length > 2
  return (
    <div className="helios-task">
      <div className="helios-task-heading"><Icon name="file" size={13} /><div className="helios-eyebrow">{t('card.task.title')}</div></div>
      <div key={expanded ? 'expanded' : 'collapsed'} className="helios-expand-content" style={{ marginTop: 2, fontSize: 13, lineHeight: 1.7, color: theme.secondary, overflowWrap: 'anywhere', ...(!expanded && needsCollapse ? { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden' } : {}) }}>{task}</div>
      {needsCollapse ? (
        <button className="helios-link-button" type="button" aria-expanded={expanded} onClick={onToggle}>
          {expanded ? t('card.task.collapse') : t('card.task.expand')}<Icon className="helios-chevron" name="chevron" size={12} style={{ transform: expanded ? 'rotate(-90deg)' : 'rotate(90deg)' }} />
        </button>
      ) : null}
    </div>
  )
})

const PreflightSection = memo(function PreflightSection({ run, t }: { run: RunSnapshot; t: HeliosTranslate }) {
  const preflight = run.preflight
  if (!preflight) return null
  const plan = verificationPlan(run)
  const enabledStages = preflight.stages.filter(stage => stage.enabled)
  const skippedStages = preflight.stages.filter(stage => !stage.enabled)
  return (
    <details className="helios-details helios-preflight">
      <summary>
        <Icon name="check" size={14} />{t('card.preflight.title')}
        {preflight.warnings.length ? ` · ${t('card.preflight.warnings', { count: preflight.warnings.length })}` : ` · ${t('card.preflight.passed')}`}
        {' · '}{t('verification.testing')}: {t(`verification.plan.${plan.testing}`)}
        {' · '}{t('verification.finalApproval')}: {t(`verification.plan.${plan.finalApproval}`)}
      </summary>
      <div className="helios-details-body helios-preflight-body">
        <div><strong>{t('card.preflight.workspace')}</strong><div className="helios-path">{preflight.workspace}</div></div>
        {run.role ? <div><strong>{t('card.preflight.role')}</strong><div>{t(('card.role.' + run.role) as CardKey)}</div></div> : null}
        {run.baseBranch ? <div><strong>{t('card.preflight.branch')}</strong><div className="helios-path">{run.baseBranch}</div></div> : null}
        {run.spec ? (
          <div>
            <strong>{t('card.preflight.spec')}</strong>
            <div>{t('card.preflight.specSummary', { sources: run.spec.sources.length, blank: run.spec.blankSections.length, findings: run.spec.findings.length })}</div>
            {run.spec.blankSections.length ? <div className="helios-path">{run.spec.blankSections.join(t('card.listSeparator'))}</div> : null}
          </div>
        ) : null}
        {run.identity ? (
          <div>
            <strong>{t('card.preflight.identity')}</strong>
            <div>
              {run.identity.requirementId}{' · '}{run.identity.iterationId}
              {run.identity.platform ? ` · ${run.identity.platform}` : ''}
              {run.identity.baselineBranch ? ` · ${t('card.preflight.baseline', { branch: run.identity.baselineBranch })}` : ''}
              {run.identity.card ? ` · ${t('card.preflight.card')}` : ''}
            </div>
          </div>
        ) : null}
        <div><strong>{t('card.preflight.stages')}</strong><div>{enabledStages.map(stage => stageLabel(t, stage.id)).join(' → ') || t('card.preflight.noStages')}</div></div>
        {skippedStages.length ? <div><strong>{t('card.preflight.skipped')}</strong><div>{skippedStages.map(stage => stageLabel(t, stage.id)).join(t('card.listSeparator'))}</div></div> : null}
        <div className="helios-preflight-meta">
          <span>{t('card.preflight.repositories', { count: preflight.repositoryCount })}{preflight.repositoryScanComplete ? '' : t('card.preflight.scanIncomplete')}</span>
          <span>{preflight.hasGitBaseline ? t('card.preflight.gitBaseline', { revision: run.baseRevision?.slice(0, 12) ?? t('card.preflight.recorded') }) : t('card.preflight.noBaseline')}</span>
          <span>{formatDateTime(t, preflight.checkedAt)}</span>
        </div>
        {preflight.warnings.length ? (
          <ul className="helios-preflight-warnings">
            {preflight.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}
          </ul>
        ) : null}
      </div>
    </details>
  )
})

const RepositoryTargets = memo(function RepositoryTargets({ run, t }: { run: RunSnapshot; t: HeliosTranslate }) {
  const targets = run.repositoryTargets ?? []
  if (!targets.length) return null
  const isolatedCount = targets.filter(target => target.isolated).length
  return (
    <details className="helios-details helios-preflight">
      <summary><Icon name="file" size={14} />{t('card.repository.title')} · {t('card.repository.worktrees', { isolated: isolatedCount, total: targets.length })}</summary>
      <div className="helios-details-body helios-repository-list">
        {targets.map(target => (
          <div key={target.sourcePath} className="helios-repository-item">
            <div className="helios-repository-heading">
              <strong>{target.sourcePath}</strong>
              <span>{target.isolated ? t('card.repository.isolated') : t('card.repository.original')}</span>
            </div>
            {target.checkpointed && target.deliveryBranch && target.deliveryHead ? <div className="helios-path">{t('card.repository.branchCommit', { branch: target.deliveryBranch, commit: target.deliveryHead.slice(0, 12) })}</div> : null}
            {target.baseBranch ? <div className="helios-path">{t('card.repository.baseBranch', { branch: target.baseBranch })}</div> : null}
            {target.sourceBranch && target.sourceBranch !== `refs/heads/${target.baseBranch}` ? <div className="helios-path">{t('card.repository.sourceBranch', { branch: target.sourceBranch.replace(/^refs\/heads\//, '') })}</div> : null}
            {target.isolated ? <div className="helios-path">{t('card.repository.executionDir', { path: target.path })}</div> : null}
            {target.baseRevision ? <div className="helios-repository-meta">{t('card.repository.baseRevision', { revision: target.baseRevision.slice(0, 12) })}</div> : null}
            {target.setup ? <div className="helios-repository-meta">{t('card.repository.setup', {
              copied: target.setup.copied.length,
              init: target.setup.init ? t(`card.repository.init.${target.setup.init.status}`) : t('card.repository.init.none'),
              warnings: target.setup.warnings.length,
            })}</div> : null}
            {target.bootstrap ? <div className="helios-repository-meta">
              {t('card.repository.bootstrap', {
                digest: target.bootstrap.profileDigest.slice(0, 12),
                status: t(target.bootstrap.status === 'failed' ? 'card.repository.bootstrapStatus.failed' : 'card.repository.bootstrapStatus.passed'),
              })}
              {target.bootstrap.initPlan?.envKeys.length ? ` · ${t('card.repository.bootstrapEnvKeys', { keys: target.bootstrap.initPlan.envKeys.join(', ') })}` : ''}
            </div> : null}
            {target.warning ? <div className="helios-repository-warning">{target.warning}</div> : null}
          </div>
        ))}
      </div>
    </details>
  )
})

const ApprovalHistory = memo(function ApprovalHistory({ run, t }: { run: RunSnapshot; t: HeliosTranslate }) {
  const history = run.approvalHistory ?? []
  if (!history.length) return null
  return (
    <details className="helios-details helios-approval-history">
      <summary><Icon name="check" size={14} />{t('card.approvalHistory.title')} · {history.length}</summary>
      <div className="helios-details-body">
        <ol className="helios-decision-list">
          {history.map((decision, index) => (
            <li key={`${decision.decidedAt}-${decision.stage}-${index}`} className="helios-decision-item">
              <div className="helios-decision-heading">
                <strong>{stageLabel(t, decision.stage)} · {t(decisionActionKeys[decision.action])}</strong>
                <span>{t('card.approvalHistory.attempt', { attempt: decision.attempt })} · {outcomeText(t, decision.outcome)} → {targetText(t, decision.target)}</span>
              </div>
              <div className="helios-decision-meta">
                {formatDateTime(t, decision.decidedAt)}{decision.revision ? ` · ${t('card.approvalHistory.revision', { revision: decision.revision.slice(0, 12) })}` : ''}
              </div>
              {decision.riskAcknowledgements?.length ? <div>{t('activity.riskConfirmed')}: {riskReasons(t, decision.riskAcknowledgements)}</div> : null}
              {decision.deferredCriteria?.length ? <div>{t('activity.deferredConfirmed')}: {decision.deferredCriteria.join(t('card.listSeparator'))}</div> : null}
              {decision.scopeChanges?.length ? <div>{t('activity.scopeConfirmed')}: {decision.scopeChanges.map(item => item.path).join(t('card.listSeparator'))}</div> : null}
              {decision.feedback ? <div className="helios-decision-feedback">{decision.feedback}</div> : null}
            </li>
          ))}
        </ol>
      </div>
    </details>
  )
})

const DeliverySummary = memo(function DeliverySummary({ run, onLocateGap, renderFactorySlot, t }: { run: RunSnapshot; onLocateGap: (gap: AcceptanceGap) => void; renderFactorySlot?: RenderFactorySlot | undefined; t: HeliosTranslate }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle')
  const summary = useMemo(() => run.status === 'completed' ? buildLocalizedSummary(run, t) : '', [run, t])
  const gaps = acceptanceGaps(run)
  const result = verificationResult(run)
  const metrics = runDeliveryMetrics(run)
  const summaryDetails = useRef<HTMLDetailsElement>(null)
  useEffect(() => setCopyState('idle'), [run.id])
  useEffect(() => {
    if (copyState !== 'copied') return
    const timer = window.setTimeout(() => setCopyState('idle'), 2_000)
    return () => window.clearTimeout(timer)
  }, [copyState])
  if (run.status !== 'completed') return null
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(summary)
      setCopyState('copied')
    } catch {
      if (summaryDetails.current) summaryDetails.current.open = true
      setCopyState('error')
    }
  }
  return (
    <section className="helios-delivery-summary" aria-label={t('card.summary.aria')}>
      <div className="helios-delivery-heading">
        <div>
          <div className="helios-eyebrow">{t('card.summary.eyebrow')}</div>
          <h3>{t('card.summary.title')}</h3>
        </div>
        <button type="button" style={{ ...buttonStyle('secondary'), minHeight: 32, padding: '5px 10px', fontSize: 12 }} onClick={() => void copy()}>
          <Icon name={copyState === 'copied' ? 'check' : 'file'} size={14} />{copyState === 'copied' ? t('card.summary.copied') : t('card.summary.copy')}
        </button>
      </div>
      <div className="helios-notice" role="status" style={{ display: 'flex', alignItems: 'flex-start', gap: 8, borderColor: tone(gaps.length ? theme.warning : theme.success, 20), background: tone(gaps.length ? theme.warning : theme.success, 7), color: gaps.length ? theme.warning : theme.success }}>
        <Icon name={gaps.length ? 'alert' : 'check'} size={15} style={{ flexShrink: 0, marginTop: 2 }} />
        <div>
          <strong>{t(gaps.length ? 'card.summary.acceptancePending' : 'card.summary.acceptanceComplete')}</strong>
          <div>{t('verification.testing')}: {t(`verification.${result.testing}`)} · {t('verification.finalApproval')}: {t(`verification.${result.finalApproval}`)}</div>
          {gaps.length ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 5 }}>{gaps.map(gap => (
            <button key={gap} type="button" className="helios-link-button" onClick={() => onLocateGap(gap)}>{acceptanceGapLabel(run, gap, t)}<Icon name="arrow" size={12} /></button>
          ))}</div> : null}
        </div>
      </div>
      <details key={run.id} ref={summaryDetails}>
        <summary>{t('card.summary.details')}</summary>
        <div className="helios-delivery-meta">
          <span>{t('card.summary.stageRuns', { count: metrics.stageRuns })}</span>
          <span>{t('card.summary.rework', { count: metrics.rework })}</span>
          <span>{t('card.summary.executionTime', { duration: formatDuration(t, metrics.executionSeconds ?? Number.NaN) })}</span>
          <span>{t('card.summary.childCalls', { count: metrics.childCalls })}</span>
          <span>{t('card.summary.reused', { count: metrics.reusedBatches + metrics.reusedRepositories })}</span>
          <span>{t('card.summary.promptChars', { count: metrics.promptChars })}</span>
          <span>{t('card.summary.decisions', { count: run.approvalHistory?.length ?? 0 })}</span>
          <span>{t('card.summary.completedAt', { date: formatDateTime(t, run.workflowCompletedAt) })}</span>
        </div>
        <MarkdownArtifact text={summary} ariaLabel={t('card.summary.content')} renderFactorySlot={renderFactorySlot} />
      </details>
      {copyState === 'error' ? (
        <details open className="helios-summary-source">
          <summary>{t('card.summary.source')}</summary>
          <pre tabIndex={0} aria-label={t('card.summary.sourceAria')}>{summary}</pre>
        </details>
      ) : null}
      {copyState === 'error' ? <div role="alert" className="helios-copy-error">{t('card.summary.copyFailed')}</div> : null}
    </section>
  )
})

interface StageStepperProps {
  run: RunSnapshot
  selectedStageId: string
  needsClarification: boolean
  onSelect: (stageId: string) => void
  t: HeliosTranslate
}

const StageStepper = memo(function StageStepper({ run, selectedStageId, needsClarification, onSelect, t }: StageStepperProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const stageIds = Object.keys(run.workflow.stages)

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const currentIndex = stageIds.indexOf(selectedStageId)
    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? stageIds.length - 1
        : event.key === 'ArrowLeft' ? (currentIndex + stageIds.length - 1) % stageIds.length
          : (currentIndex + 1) % stageIds.length
    const nextId = stageIds[nextIndex]
    if (nextId) {
      onSelect(nextId)
      listRef.current?.querySelectorAll<HTMLButtonElement>('.helios-stage')[nextIndex]?.focus()
    }
  }

  return (
    <div ref={listRef} className="helios-stage-list" role="group" aria-label={t('card.stage.listLabel')} onKeyDown={handleKeyDown}>
      {Object.entries(run.workflow.stages).map(([id, definition], index) => {
        const state = run.stages[id]
        const activeStage = id === run.currentStage
        const skipped = Boolean(state?.skip)
        const done = state?.status === 'completed' && (state.visits > 0 || skipped)
        const disabled = !definition.enabled
        const selected = id === selectedStageId
        const latestExecution = state?.history.at(-1)
        const executionFailed = activeStage && !isolationBlocked(run) && (run.status === 'failed' || (run.status === 'paused' && Boolean(run.error)))
        const highlighted = activeStage && (run.status === 'running' || run.status === 'waiting_approval' || needsClarification)
        const stageStatus = skipped
          ? t('card.stage.skippedManual')
          : disabled
            ? (state?.status === 'completed' ? t('card.stage.skipped') : t('card.stage.willSkip'))
            : executionFailed ? (run.status === 'failed' ? statusLabel(t, 'failed') : statusLabel(t, 'pausedError'))
              : activeStage && needsClarification ? t('card.stage.needsClarification')
                : state?.status === 'waiting_approval' ? statusLabel(t, 'waiting_approval')
                  : latestExecution?.status === 'running' && run.status === 'running' ? statusLabel(t, 'running')
                    : state?.visits ? t('card.stage.executions', { visits: state.visits, max: definition.maxVisits }) : t('card.stage.notStarted')
        const stageColor = skipped ? theme.tertiary : executionFailed ? theme.error : highlighted && run.status === 'waiting_approval' ? theme.warning : highlighted ? theme.business : done ? theme.success : disabled ? theme.tertiary : theme.borderStrong
        return (
          <button
            key={id}
            className="helios-stage"
            type="button"
            data-selected={selected}
            data-live={highlighted && run.status === 'running'}
            aria-pressed={selected}
            aria-current={activeStage ? 'step' : undefined}
            aria-label={t('card.stage.aria', { stage: stageLabel(t, id), status: stageStatus })}
            onClick={() => onSelect(id)}
            style={{ '--helios-connector': done && !skipped ? tone(theme.success, 45) : theme.border, opacity: disabled ? 0.55 : 1 } as CSSProperties}
          >
            <span className="helios-stage-node-wrap">
              <span key={`${id}-${stageStatus}`} className="helios-stage-node" style={{ color: stageColor, background: highlighted || (done && !skipped) || executionFailed ? tone(stageColor, 10) : theme.card }}>{skipped ? '—' : executionFailed ? '!' : done ? '✓' : disabled ? '—' : index + 1}</span>
            </span>
            <span className="helios-stage-label" style={{ fontWeight: activeStage || selected ? 650 : 500 }}>{stageLabel(t, id)}</span>
            <span className="helios-stage-status" style={{ color: executionFailed || highlighted ? stageColor : theme.tertiary }}>{stageStatus}</span>
          </button>
        )
      })}
    </div>
  )
})

const MobileStageSelect = memo(function MobileStageSelect({ run, selectedStageId, onSelect, t }: Pick<StageStepperProps, 'run' | 'selectedStageId' | 'onSelect' | 't'>) {
  return (
    <div className="helios-mobile-stage">
      <div className="helios-mobile-stage-current">
        <span>{t('card.mobile.currentStage')}</span>
        <strong>{stageLabel(t, run.currentStage)} · {statusText(t, run)}</strong>
      </div>
      <label>
        <span>{t('card.mobile.viewStageArtifact')}</span>
        <select aria-label={t('card.mobile.selectStage')} value={selectedStageId} onChange={event => onSelect(event.currentTarget.value)}>
          {Object.entries(run.workflow.stages).map(([id, definition]) => {
            const state = run.stages[id]
            const status = state?.skip ? t('card.stage.skippedManual')
              : !definition.enabled ? t('card.stage.skipped')
                : id === run.currentStage ? statusText(t, run) : state?.visits ? t('card.stage.visited', { count: state.visits }) : t('card.stage.notStarted')
            return <option key={id} value={id}>{stageLabel(t, id)} · {status}</option>
          })}
        </select>
      </label>
    </div>
  )
})

function FindingFileLink({ run, finding, getHistoricalDiff, t }: {
  run: RunSnapshot
  finding: StageFinding
  getHistoricalDiff?: HistoricalDiffReader | undefined
  t: HeliosTranslate
}) {
  const openSidebar = useContext(SidebarDiff)
  const afterOpen = useContext(AfterSidebarOpen)
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)
  if (!finding.file) return null
  const match = findingChangeFile(run, finding)
  const label = `${finding.file}${finding.line ? `:${finding.line}` : ''}`
  if (!match) return <code>{label}</code>
  const { sourcePath, file } = match
  return <>
    <button
      type="button"
      className="helios-finding-file"
      title={t('card.output.viewDiff', { path: label })}
      onClick={event => {
        if (openSidebar(run, sourcePath, file)) afterOpen()
        else setTrigger(event.currentTarget)
      }}
    >{label}</button>
    {trigger ? <DiffDrawer
      file={file}
      sourcePath={sourcePath}
      trigger={trigger}
      getHistoricalDiff={getHistoricalDiff}
      onClose={() => setTrigger(null)}
      t={t}
    /> : null}
  </>
}

interface OutputSectionProps {
  run: RunSnapshot
  selectedStageId: string
  selectedAttempt: number | null
  showSummary?: boolean
  getHistoricalDiff?: HistoricalDiffReader | undefined
  summaryExpanded: boolean
  onSummaryToggle: () => void
  onSelectAttempt: (attempt: number) => void
  onBackToCurrent: () => void
  renderFactorySlot?: RenderFactorySlot | undefined
  t: HeliosTranslate
}

const OutputSection = memo(function OutputSection({ run, selectedStageId, selectedAttempt, showSummary = true, getHistoricalDiff, summaryExpanded, onSummaryToggle, onSelectAttempt, onBackToCurrent, renderFactorySlot, t }: OutputSectionProps) {
  const selectedStage = run.stages[selectedStageId]
  const selectedDefinition = run.workflow.stages[selectedStageId]
  const selectedExecution = selectedAttempt === null
    ? selectedStage?.history.at(-1)
    : selectedStage?.history.find(item => item.attempt === selectedAttempt)
  const output = selectedExecution?.output
  const repositoryExecutions = selectedExecution?.repositoryExecutions ?? []
  const executionSeconds = selectedExecution ? (Date.parse(selectedExecution.endedAt ?? '') - Date.parse(selectedExecution.startedAt)) / 1000 : undefined
  const findings = output?.findings ?? []
  const orderedFindings = findings.map((finding, index) => ({ finding, index }))
    .sort((left, right) => {
      const leftSeverity = typeof left.finding === 'string' ? 'info' : left.finding.severity
      const rightSeverity = typeof right.finding === 'string' ? 'info' : right.finding.severity
      return severityRank[leftSeverity] - severityRank[rightSeverity] || left.index - right.index
    })
  const visibleFindings = orderedFindings.slice(0, 2)
  const hiddenFindings = orderedFindings.slice(2)
  const hiddenBlocking = hiddenFindings.filter(({ finding }) => typeof finding !== 'string' && (finding.severity === 'critical' || finding.severity === 'high')).length
  const checks = output?.checks ?? []
  const acceptanceCriteria = output?.acceptanceCriteria ?? []
  const summaryNeedsCollapse = Boolean(output && (output.summary.length > 200 || output.summary.split('\n').length > 3))
  const renderFinding = (finding: StageFinding | string, index: number) => {
    const normalized: StageFinding = typeof finding === 'string' ? { severity: 'info', message: finding } : finding
    return (
      <li className="helios-finding" key={index} data-severity={normalized.severity}>
        <span className="helios-severity" data-severity={normalized.severity}>{severityLabel(t, normalized.severity)}</span>
        <span className="helios-finding-content">
          <span>{normalized.message}</span>
          {normalized.repository ? <code>{normalized.repository}</code> : null}
          <FindingFileLink run={run} finding={normalized} getHistoricalDiff={getHistoricalDiff} t={t} />
          {normalized.code ? (
            <pre className="helios-finding-code" tabIndex={0} aria-label={t('card.output.findingCode')}><code>{normalized.code}</code></pre>
          ) : null}
        </span>
          </li>
    )
  }

  return (
    <section className="helios-output" aria-label={t('card.output.aria', { stage: stageLabel(t, selectedStageId) })}>
      <div className="helios-output-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
          <span style={{ display: 'grid', placeItems: 'center', width: 28, height: 28, flexShrink: 0, borderRadius: theme.radiusSmall, background: tone(theme.business, 9), color: theme.business }}><Icon name="file" size={15} /></span>
          <div>
            <div style={{ fontSize: 13, fontWeight: 650, lineHeight: '19px' }}>{t('card.output.title', { stage: stageLabel(t, selectedStageId) })}</div>
            {selectedDefinition ? <div style={{ marginTop: 1, fontSize: 11, lineHeight: '16px', color: theme.tertiary }}>
              {t('card.output.agent', { agent: selectedDefinition.agent })}
              {executionSeconds !== undefined ? ` · ${t('card.output.duration', { duration: formatDuration(t, executionSeconds) })}` : ''}
              {(selectedStage?.visits ?? 0) > 1 ? ` · ${t('card.output.rework', { count: (selectedStage?.visits ?? 1) - 1 })}` : ''}
              {selectedExecution?.batches?.length ? ` · ${t('card.output.batches', { count: selectedExecution.batches.length })} ${selectedExecution.batches.map(batch => {
                const seconds = batch.startedAt
                  ? (Date.parse(batch.endedAt ?? '') - Date.parse(batch.startedAt)) / 1000
                  : undefined
                return `#${batch.index} ${batch.taskIds.join(',') || '—'} [${batch.status}]${seconds === undefined ? '' : ` ${formatDuration(t, seconds)}`}`
              }).join(' · ')}` : ''}
            </div> : null}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          {output && selectedExecution ? <ArtifactOpenButton run={run} stageId={selectedStageId} attempt={selectedExecution.attempt} t={t} /> : null}
          {selectedStageId !== run.currentStage || selectedAttempt !== null ? (
            <button
              type="button"
              style={{ ...buttonStyle('secondary'), minHeight: 30, padding: '4px 9px', fontSize: 11 }}
              onClick={onBackToCurrent}
            >{t(selectedStageId !== run.currentStage ? 'card.output.backToCurrent' : 'card.output.backToLatest')}</button>
          ) : null}
          {selectedStage && selectedStage.history.length > 1 ? (
            <select
              aria-label={t('card.output.selectAttempt')}
              value={selectedExecution?.attempt ?? selectedStage.history.at(-1)?.attempt ?? ''}
              onChange={event => onSelectAttempt(Number(event.currentTarget.value))}
              style={{ minHeight: 32, border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusSmall, padding: '4px 8px', background: theme.input, color: theme.primary, font: 'inherit', fontSize: 11 }}
            >
              {selectedStage.history.map(item => (
                <option key={item.attempt} value={item.attempt}>{t('card.output.attempt', { attempt: item.attempt })} · {outcomeText(t, item.output?.outcome ?? item.status)}</option>
              ))}
            </select>
          ) : null}
        </div>
      </div>

      <div key={`${selectedStageId}-${selectedExecution?.attempt ?? 'empty'}`} className="helios-output-body" style={{ fontSize: 13 }}>
        {runStageKind(run, selectedStageId) === 'testing' && output && (selectedExecution !== selectedStage?.history.at(-1) || ['skipped', 'stale', 'inconclusive'].includes(verificationResult(run).testing))
          ? <strong style={{ color: theme.warning }}>{t('card.historyOnly')}</strong> : null}
        {output ? (
          <>
            {showSummary ? <div className="helios-stage-summary" style={{ color: theme.secondary, lineHeight: 1.7, overflowWrap: 'anywhere', ...(!summaryExpanded && summaryNeedsCollapse ? { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3, overflow: 'hidden' } : {}) }}>{output.summary}</div> : null}
            {showSummary && summaryNeedsCollapse ? (
              <button className="helios-link-button" type="button" aria-expanded={summaryExpanded} onClick={onSummaryToggle}>
                {summaryExpanded ? t('card.output.collapse') : t('card.output.expand')}<Icon className="helios-chevron" name="chevron" size={12} style={{ transform: summaryExpanded ? 'rotate(-90deg)' : 'rotate(90deg)' }} />
              </button>
            ) : null}
            {findings.length ? (
              <>
                <ul className="helios-finding-list">
                  {visibleFindings.map(({ finding, index }) => renderFinding(finding, index))}
                </ul>
                {findings.length > 2 ? (
                  <details className="helios-details" style={{ marginTop: 8 }}>
                    <summary><Icon className="helios-chevron" name="chevron" size={12} />{t(hiddenBlocking ? 'card.output.moreFindingsWithSeverity' : 'card.output.moreFindings', { count: findings.length - 2, critical: hiddenBlocking })}</summary>
                    <ul className="helios-finding-list helios-details-body">
                      {hiddenFindings.map(({ finding, index }) => renderFinding(finding, index))}
                    </ul>
                  </details>
                ) : null}
              </>
            ) : null}
            {output.contract ? (
              <details className="helios-details helios-evidence">
                <summary><Icon name="file" size={13} />{t('card.output.contract.title')} · {contractSummary(output.contract)}</summary>
                <div className="helios-details-body">
                  {output.contract.undefinedCells.length ? (
                    <ul className="helios-finding-list">
                      {output.contract.undefinedCells.slice(0, 20).map((cell, index) => (
                        <li className="helios-finding" key={`${index}-${cell}`}><span className="helios-severity" data-severity="medium">{t('card.output.contract.undefined')}</span><span className="helios-finding-content"><span>{cell}</span></span></li>
                      ))}
                    </ul>
                  ) : null}
                  {run.clarifications.length && run.status !== 'waiting_approval' ? (
                    <div style={{ marginTop: 8 }}>
                      <strong>{t('card.output.contract.assumptions')}</strong>
                      <ul className="helios-finding-list">
                        {run.clarifications.map(item => (
                          <li className="helios-finding" key={item.id}><span className="helios-finding-content"><span>{item.question}</span><code>{clarificationValue(item)}</code></span></li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              </details>
            ) : null}
            {run.publish ? (
              <details className="helios-details helios-evidence">
                <summary><Icon name="file" size={13} />{t('card.output.publish.title')} · {t(`card.output.publish.${run.publish.status}`)}</summary>
                <div className="helios-details-body">
                  <div><strong>{t('card.output.publish.target')}</strong><div className="helios-path">{run.publish.target || '-'}</div></div>
                  <div>{t('card.output.publish.meta', { endpoints: run.publish.endpoints, before: run.publish.revisionBefore || '-', after: run.publish.revisionAfter || '-' })}</div>
                  {run.publish.reason ? <div>{run.publish.reason}</div> : null}
                  {run.publish.replaced ? <div>{t('card.output.publish.replaced')}</div> : null}
                  {run.publish.rollback ? <div role={run.publish.rollback.status === 'failed' ? 'alert' : 'status'} style={{ color: run.publish.rollback.status === 'failed' ? theme.error : theme.success }}>{t(`card.output.publish.rollback.${run.publish.rollback.status}`)}{run.publish.rollback.reason ? ` · ${run.publish.rollback.reason}` : ''}</div> : null}
                  {run.contractFreeze ? <div>{t('card.output.publish.frozen', { hash: run.contractFreeze.hash.slice(0, 8) })}</div> : null}
                  {run.publish.markdown ? (
                    <details className="helios-details">
                      <summary>{t('card.output.publish.preview')}</summary>
                      <MarkdownArtifact text={run.publish.markdown} ariaLabel={t('card.output.publish.preview')} renderFactorySlot={renderFactorySlot} />
                    </details>
                  ) : null}
                </div>
              </details>
            ) : null}
            {output.coverage ? (
              <details className="helios-details helios-evidence">
                <summary>
                  <Icon name="file" size={13} />{t('card.output.coverage.title')}
                  {' · '}{t('card.output.coverage.summary', { total: output.coverage.cells.length, change: output.coverage.cells.filter(cell => cell.decision === 'change').length })}
                </summary>
                <div className="helios-details-body">
                  <ul className="helios-check-list">
                    {output.coverage.cells.map((cell, index) => (
                      <li key={`${index}-${cell.end}`} className="helios-check-item" data-status={cell.decision === 'change' ? 'passed' : 'skipped'}>
                        <div className="helios-check-heading"><strong>{endLabel(cell.end, getActiveLocale().startsWith('zh') ? 'zh' : 'en')}</strong><span>{t(`card.output.coverage.${cell.decision}`)}</span></div>
                        <div>{cell.reason}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            ) : null}
            {checks.length ? (
              <details className="helios-details helios-evidence" data-validation-checks tabIndex={-1} open={run.risk?.level === 'L4' && run.status === 'waiting_approval' && approvalBasisVisible(run, selectedStageId, selectedAttempt)}>
                <summary><Icon name="check" size={13} />{t('card.output.checks.title')} · {t('card.output.checks.summary', { passed: checks.filter(check => check.status === 'passed').length, total: checks.length })}</summary>
                <ul className="helios-check-list helios-details-body">
                  {checks.map((check, index) => (
                    <li key={`${index}-${check.name}`} className="helios-check-item" data-status={check.status}>
                      <div className="helios-check-heading">
                        <strong>{check.name}</strong>
                        <span>{t(checkStatusKeys[check.status])}</span>
                      </div>
                      {check.repository ? <code>{check.repository}</code> : null}
                      {check.command ? <code>{check.command}</code> : null}
                      {check.verification && <code>{check.verification.tool} · {check.verification.callId}</code>}
                      {check.output ? <pre tabIndex={0} aria-label={`${check.name}: ${t('card.output.checks.output')}`}>{check.output}</pre> : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {acceptanceCriteria.length ? (
              <details className="helios-details helios-evidence" open={runStageKind(run, selectedStageId) === 'testing'}>
                <summary><Icon name="check" size={13} />{t('card.output.criteria.title')} · {t('card.output.criteria.summary', { met: acceptanceCriteria.filter(criterion => criterion.status === 'met').length, applicable: acceptanceCriteria.filter(criterion => criterion.status !== 'not_applicable').length })}</summary>
                <div className="helios-criteria-list helios-details-body">
                  {acceptanceCriteria.map(criterion => (
                    <div key={criterion.id} className="helios-criterion" data-status={criterion.status}>
                      <div className="helios-criterion-heading"><code>{criterion.id}</code><strong>{criterion.text}</strong><span>{t(criterionStatusKeys[criterion.status])}</span></div>
                      {criterion.evidence.length ? <ul>{criterion.evidence.map((item, index) => <li key={`${index}-${item.kind}`}><span>{t(evidenceKindKeys[item.kind])}</span>{item.reference ? <code>{item.reference}</code> : null}{item.repository ? <code>{item.repository}</code> : null}{item.detail}</li>)}</ul> : null}
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
            <details className="helios-details" style={{ marginTop: 10, paddingTop: 9, borderTop: `1px solid ${theme.border}` }}>
              <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('card.output.previewArtifact')}</summary>
              <div className="helios-details-body">
                <MarkdownArtifact text={output.artifact} ariaLabel={t('card.output.fullArtifactAria', { stage: stageLabel(t, selectedStageId) })} renderFactorySlot={renderFactorySlot} />
              </div>
            </details>
          </>
        ) : (
          <div role="status" style={{ display: 'flex', alignItems: 'flex-start', gap: 9, padding: '4px 0', color: theme.tertiary, lineHeight: 1.65 }}>
            <Icon className={selectedExecution?.status === 'running' ? 'helios-generating' : undefined} name={selectedExecution?.status === 'running' ? 'sparkles' : 'file'} size={16} style={{ flexShrink: 0, marginTop: 3 }} />
            <span>{selectedExecution?.error && selectedExecution.error !== run.error ? selectedExecution.error : selectedExecution?.status === 'running'
              ? t('card.output.empty.running')
              : selectedExecution?.status === 'failed' ? t('card.output.empty.failed')
                : selectedDefinition && !selectedDefinition.enabled ? t('card.output.empty.skipped') : t('card.output.empty.pending')}</span>
          </div>
        )}
        {repositoryExecutions.length ? (
          <details className="helios-details helios-evidence helios-repository-executions" open={selectedExecution?.status === 'running' || repositoryExecutions.some(repository => repository.status === 'failed')}>
            <summary><Icon name="workflow" size={13} />{t('card.output.repositories.title')} · {t('card.output.repositories.summary', { completed: repositoryExecutions.filter(repository => repository.status === 'completed').length, total: repositoryExecutions.length })}</summary>
            <ul className="helios-repository-execution-list helios-details-body">
              {repositoryExecutions.map(repository => (
                <li key={repository.sourcePath} className="helios-repository-execution" data-status={repository.status}>
                  <div className="helios-repository-execution-heading">
                    <strong>{repository.sourcePath}</strong>
                    <span>{statusLabel(t, repository.status)}</span>
                  </div>
                  {repository.output?.summary ? <div className="helios-repository-execution-summary">{repository.output.summary}</div> : null}
                  {repository.error ? <div className="helios-repository-execution-error" role="alert">{repository.error}</div> : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {selectedDefinition ? (
          <details className="helios-details" style={{ marginTop: 8 }}>
            <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('card.output.flow')}</summary>
            <div className="helios-details-body" style={{ marginTop: 6, padding: '9px 11px', borderRadius: theme.radiusSmall, background: theme.inset, color: theme.tertiary, lineHeight: 1.7 }}>
              {Object.entries(selectedDefinition.on).map(([outcome, target]) => <div key={outcome}>{outcomeText(t, outcome)} <span style={{ margin: '0 4px', color: theme.borderStrong }}>→</span> {targetText(t, target)}</div>)}
              {selectedDefinition.approval ? <div>{t('card.flow.approval', { outcomes: selectedDefinition.approvalOn?.map(outcome => outcomeText(t, outcome)).join(t('card.listSeparator')) ?? t('card.flow.allOutcomes') })}</div> : null}
              {selectedDefinition.rejectTo ? <div>{t('card.flow.reject', { stage: stageLabel(t, selectedDefinition.rejectTo) })}</div> : null}
            </div>
          </details>
        ) : null}
      </div>
    </section>
  )
})

function BaselineNotice({ block, busy, onSend, t }: {
  block: NonNullable<RunSnapshot['baselineBlock']>
  busy: boolean
  onSend: (command: string) => void
  t: HeliosTranslate
}) {
  const [selection, setSelection] = useState('')
  const choice = block.choices[Number(selection) - 1]
  return <section className="helios-notice" style={{ display: 'grid', gap: 8 }} aria-label={t('card.baseline.title')}>
    <strong className="helios-path">{block.sourcePath}</strong>
    <span>{t(block.reason === 'changed' ? 'card.baseline.changed' : 'card.baseline.missing', { branch: block.requested })}</span>
    <select aria-label={t('card.baseline.select')} disabled={busy} value={selection} onChange={event => setSelection(event.currentTarget.value)} style={{ minWidth: 0, width: '100%', color: theme.primary, background: theme.input }}>
      <option value="">{t('card.baseline.select')}</option>
      {block.choices.map(({ branch, head }, index) => <option key={branch} value={index + 1}>{branch} @ {head.slice(0, 12)}</option>)}
    </select>
    {choice ? <code style={{ overflowWrap: 'anywhere' }}>{choice.branch} @ {choice.head}</code> : null}
    <div className="helios-action-bar">
      <button type="button" disabled={busy || !choice} style={buttonStyle('primary', busy || !choice)} onClick={() => onSend(`/helios resume --baseline ${block.id} ${selection}`)}>{t('card.baseline.confirm')}</button>
      <button type="button" disabled={busy} style={buttonStyle('secondary', busy)} onClick={() => onSend(`/helios resume --refresh-baseline ${block.id}`)}>{t('card.baseline.refresh')}</button>
    </div>
  </section>
}

function IsolationNotice({ paths, blockId, busy, onSend, t }: {
  paths: string[]
  blockId: string | undefined
  busy: boolean
  onSend: (command: string) => void
  t: HeliosTranslate
}) {
  const [confirming, setConfirming] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <section className="helios-notice" style={{ display: 'block' }} aria-label={t('card.isolation.title')}>
      <strong className="helios-icon-label"><Icon name="alert" size={16} />{t('card.isolation.title')}</strong>
      <p>{t('card.isolation.hint')}</p>
      <ul>{paths.map(path => <li className="helios-path" key={path}>{path}</li>)}</ul>
      {confirming && blockId ? <InlineConfirmation
        label={t('card.isolation.allow')} description={t('card.isolation.risk')}
        confirmLabel={t('card.isolation.confirm')} dismissLabel={t('card.isolation.dismiss')}
        kind="danger" busy={busy} returnFocusRef={trigger}
        onConfirm={() => { setConfirming(false); onSend(`/helios resume --allow-original ${blockId}`) }}
        onDismiss={() => setConfirming(false)}
      /> : <div className="helios-action-bar">
        <button type="button" style={buttonStyle('primary', busy)} disabled={busy} onClick={() => onSend('/helios resume')}>{t('card.isolation.retry')}</button>
        <button type="button" ref={trigger} style={buttonStyle('secondary', busy || !blockId)} disabled={busy || !blockId} onClick={() => setConfirming(true)}>{t('card.isolation.allow')}</button>
      </div>}
    </section>
  )
}

interface ActionBarProps {
  run: RunSnapshot
  busy: boolean
  feedback: string
  confirmingCancel: boolean
  approvalLabel: string
  approvalReady: boolean
  approvalBlocked: boolean
  canReject: boolean
  riskChecks: string[]
  checkedRisks: string[]
  onCheckedRisks: (values: string[]) => void
  onReviewLatest: () => void
  requiresFeedback: boolean
  onSend: (command: string) => void
  onCancelRequest: () => void
  onCancelConfirm: () => void
  onCancelDismiss: () => void
  t: HeliosTranslate
}

function riskCheckLabel(t: HeliosTranslate, reason: string) {
  switch (reason) {
    case 'access': case 'sensitive': case 'migration': case 'money': return t(`card.riskConfirm.${reason}`)
    default: return t('card.riskConfirm.other')
  }
}

const ActionBar = memo(function ActionBar({ run, busy, feedback, confirmingCancel, approvalLabel, approvalReady, approvalBlocked, canReject, riskChecks, checkedRisks, onCheckedRisks, onReviewLatest, requiresFeedback, onSend, onCancelRequest, onCancelConfirm, onCancelDismiss, t }: ActionBarProps) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const skipRef = useRef<HTMLButtonElement>(null)
  const checklist = useRef<HTMLFieldSetElement>(null)
  const progressId = useId()
  const [confirmingSkip, setConfirmingSkip] = useState(false)
  const active = ['queued', 'running', 'waiting_approval', 'paused'].includes(run.status)
  const publishing = run.publish?.status === 'publishing'
  const missingRisk = riskChecks.some(key => !checkedRisks.includes(key))
  const approveDisabled = busy || publishing || missingRisk || approvalBlocked
  const riskOption = riskChecks.length ? ` --ack-risk ${riskChecks.join(',')}` : ''
  const recovery = stageRecovery(run)
  const testingStopped = recovery?.testing ?? false
  const skipAvailable = Boolean(recovery?.skipTarget)

  if (confirmingCancel) {
    return (
      <InlineConfirmation
        label={t('card.cancel.dialog')}
        description={t('card.cancel.explain', { detail: run.deliveryState === 'pending' ? t('recovery.cancel.keepWorktree') : t('card.cancel.keepChanges') })}
        confirmLabel={t('card.cancel.confirm')}
        dismissLabel={t('card.cancel.dismiss')}
        kind="danger"
        busy={busy}
        confirmIcon={<Icon name="x" size={14} />}
        returnFocusRef={cancelRef}
        onConfirm={onCancelConfirm}
        onDismiss={onCancelDismiss}
      />
    )
  }
  if (confirmingSkip && skipAvailable) {
    return (
      <InlineConfirmation
        label={t('card.skip.dialog')}
        description={t('recovery.skip.confirmExplain', { target: targetText(t, recovery?.skipTarget ?? '@complete') })}
        confirmLabel={t('recovery.skip.confirm')}
        dismissLabel={t('card.skip.dismiss')}
        kind="danger"
        busy={busy}
        returnFocusRef={skipRef}
        onConfirm={() => { setConfirmingSkip(false); onSend(buildCommand('skip', feedback)) }}
        onDismiss={() => setConfirmingSkip(false)}
      />
    )
  }
  if (!active && run.status !== 'failed' && !busy) return null
  return <>
    {testingStopped && !skipAvailable && <div style={{ color: theme.warning, fontSize: 12 }}>{t(!recovery?.command ? 'recovery.skip.noRecovery' : run.risk?.level === 'L4' && ['error', 'retry'].includes(recovery.kind) ? 'card.riskConfirm.noSkip' : 'recovery.skip.unavailable')}</div>}
    {riskChecks.length > 0 && <fieldset ref={checklist} disabled={busy || publishing} style={{ minWidth: 0, margin: 0, padding: '8px 12px', border: `1px solid ${tone(theme.warning, 40)}`, borderRadius: theme.radiusMedium, fontSize: 13, lineHeight: 1.6, overflowWrap: 'anywhere' }}>
      <legend style={{ color: theme.warning, fontWeight: 600 }}>{t('card.riskConfirm.title')}</legend>
      <div style={{ color: theme.secondary }}>{t(verificationResult(run).testing === 'passed' ? 'card.riskConfirm.hint' : 'card.riskConfirm.noPass')}</div>
      {riskChecks.map(key => <label key={key} style={{ display: 'flex', alignItems: 'baseline', gap: 8, paddingBlock: 6, cursor: 'pointer' }}>
        <input type="checkbox" checked={checkedRisks.includes(key)} style={{ accentColor: theme.business, flexShrink: 0 }} onChange={event => {
          const selected = event.currentTarget.checked
          onCheckedRisks(selected ? [...checkedRisks, key] : checkedRisks.filter(item => item !== key))
        }} />
        <span><strong>{riskReasons(t, [key])}</strong> <code>[risk:{key}]</code><br />{riskCheckLabel(t, key)}</span>
      </label>)}
      <div id={progressId} role="status" style={{ color: missingRisk ? theme.secondary : theme.success }}>{t('card.riskConfirm.progress', { count: checkedRisks.length, total: riskChecks.length })}</div>
    </fieldset>}
    <div className="helios-action-bar">
      {run.status === 'waiting_approval' && !run.approvalToken ? <span role="status">{t('card.approval.noToken')}</span> : null}
      {run.status === 'waiting_approval' && run.approvalToken ? <>
        <strong>{t('card.approval.version', { stage: stageLabel(t, run.currentStage), attempt: run.stages[run.currentStage]?.history.at(-1)?.attempt ?? '—' })}</strong>
        {approvalReady ? <>
          {missingRisk && <button type="button" className="helios-link-button" disabled={busy || publishing} onClick={() => checklist.current?.querySelector<HTMLInputElement>('input:not(:checked)')?.focus()}>{t('card.riskConfirm.goto')}</button>}
          <button type="button" style={buttonStyle('primary', approveDisabled)} disabled={approveDisabled} aria-describedby={riskChecks.length ? progressId : undefined} onClick={() => onSend(buildCommand(`approve${riskOption} --confirm ${run.approvalToken}`, feedback))}><Icon name="check" size={15} />{approvalLabel}</button>
          {canReject && <button type="button" style={buttonStyle('secondary', busy || publishing || !feedback.trim())} disabled={busy || publishing || !feedback.trim()} title={!feedback.trim() ? t('card.action.rejectFeedbackRequired') : undefined} onClick={() => onSend(buildCommand(`reject --confirm ${run.approvalToken}`, feedback))}><Icon name="refresh" size={14} />{t('card.action.rejectRework')}</button>}
        </> : <button type="button" style={buttonStyle('primary', busy)} disabled={busy} onClick={onReviewLatest}>{t('card.output.backToLatest')}</button>}
      </> : null}
      {run.status === 'running' ? <button type="button" style={buttonStyle('secondary', busy)} disabled={busy} onClick={() => onSend('/helios pause')}><Icon name="pause" size={14} />{actionLabel(t, 'pause')}</button> : null}
      {recovery?.command === 'resume' ? <button type="button" style={buttonStyle('primary', busy || (requiresFeedback && !feedback.trim()))} disabled={busy || (requiresFeedback && !feedback.trim())} onClick={() => onSend(buildCommand('resume', feedback))}><Icon name="play" size={14} />{recovery.kind === 'approval' ? t('recovery.approval.action') : requiresFeedback ? t('recovery.action.submit') : recovery.kind === 'error' ? t('card.action.retryContinue') : t('recovery.action.resume')}</button> : null}
      {recovery?.command === 'retry' ? <>
        <button type="button" style={buttonStyle('primary', busy)} disabled={busy} onClick={() => onSend(buildCommand('retry', feedback))}><Icon name="refresh" size={14} />{t('card.action.retryStage')}</button>
        <span style={{ fontSize: 11, lineHeight: 1.5, color: theme.tertiary }}>{t('card.action.retryStageHint')}</span>
      </> : null}
      {skipAvailable ? <button ref={skipRef} type="button" style={buttonStyle('secondary', busy)} disabled={busy} onClick={() => setConfirmingSkip(true)}><Icon name="arrow" size={14} />{t('card.action.skipTesting')}</button> : null}
      {active ? <button ref={cancelRef} type="button" style={buttonStyle('danger', busy || publishing)} disabled={busy || publishing} onClick={onCancelRequest}><Icon name="x" size={14} />{t('card.action.cancelRun')}</button> : null}
      {busy ? <span role="status" className="helios-icon-label" style={{ fontSize: 12, color: theme.tertiary }}><span className="helios-spinner" />{t('card.action.submitting')}</span> : null}
    </div>
  </>
})

export interface RunCommandExecutor {
  (sessionId: string, command: string): Promise<void>
}

export interface RunCardProps extends Omit<ChatNodeViewProps<'helios-run'>, 't'> {
  execute: RunCommandExecutor
  loadFileDiff?: ((sessionId: string, runId: string, sourcePath: string, path: string) => Promise<string>) | undefined
  inspect?: ((sessionId: string, runId: string) => Promise<RunSnapshot>) | undefined
  sessionId?: string | undefined
  t: HeliosTranslate
}

function ClarificationPanel({ items, answers, setAnswers, busy, onSubmit, t }: {
  answers: Record<string, string>
  setAnswers: (answers: Record<string, string>) => void
  items: Clarification[]
  busy: boolean
  onSubmit: (answers: Record<string, string>) => Promise<void>
  t: HeliosTranslate
}) {
  const changed = items.some(item => answers[item.id] !== item.default)
  const recordedDefaults = !changed && items.every(item => item.status === 'answered' && item.answer === item.default)
  return (
    <section className="helios-details helios-preflight" aria-label={t('card.clarify.title')} style={{ display: 'grid', gap: 12 }}>
      <div>
        <strong>{t('card.clarify.title')}</strong>
        <p style={{ margin: '4px 0 0', color: theme.secondary, fontSize: 12, lineHeight: 1.6 }}>{t('card.clarify.description')}</p>
      </div>
      {items.map(item => (
        <label key={item.id} style={{ display: 'grid', gap: 5, fontSize: 12, color: theme.secondary }}>
          <span>{item.id} · {item.question}</span>
          <select
            value={answers[item.id] ?? item.default}
            disabled={busy}
            onChange={event => setAnswers({ ...answers, [item.id]: event.currentTarget.value })}
            style={{ minHeight: 38, border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusSmall, padding: '7px 10px', background: theme.input, color: theme.primary, font: 'inherit' }}
          >
            {item.options.map(option => <option key={option} value={option}>{option}{option === item.default ? ` (${t('card.clarify.defaultOption')})` : ''}</option>)}
          </select>
        </label>
      ))}
      {recordedDefaults ? <div role="status" style={{ color: theme.success, fontSize: 12 }}>{t('card.clarify.recorded')}</div> : null}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button type="button" style={buttonStyle('secondary', busy)} disabled={busy} onClick={() => setAnswers(Object.fromEntries(items.map(item => [item.id, item.default])))}>{t('card.clarify.defaults')}</button>
        <button type="button" style={buttonStyle('primary', busy || recordedDefaults)} disabled={busy || recordedDefaults} onClick={() => void onSubmit(answers)}>{changed ? t('card.clarify.rework') : t('card.clarify.confirm')}</button>
      </div>
    </section>
  )
}

export interface HeliosRunCardContentProps {
  compact?: boolean
  loadActivity?: ActivityLoader | undefined
  run: RunSnapshot
  execute: RunCommandExecutor
  loadFileDiff?: ((sessionId: string, runId: string, sourcePath: string, path: string) => Promise<string>) | undefined
  initialFeedback?: string | undefined
  initialIntent?: RunDetailIntent | undefined
  onFeedbackChange?: ((value: string) => void) | undefined
  onRefresh?: (() => Promise<void>) | undefined
  refreshPending?: boolean | undefined
  renderFactorySlot?: RenderFactorySlot | undefined
  t: HeliosTranslate
}

/**
 * Chat-node adapter: the conversation passes the persisted run snapshot through
 * `node.data`; the dialog in the run center reuses {@link HeliosRunCardContent}
 * with an explicitly fetched snapshot instead of fabricating node props.
 */
export function HeliosRunCard({ node, execute, loadFileDiff, renderFactorySlot, t, inspect, sessionId }: RunCardProps) {
  const snapshot = isRunSnapshot(node.data) ? node.data : undefined
  const reference: HeliosRunReference | undefined = snapshot ? undefined : node.data as HeliosRunReference
  const runId = snapshot?.id ?? reference?.runId ?? ''
  const [remoteRun, setRemoteRun] = useState<RunSnapshot | undefined>(snapshot)
  const [loadError, setLoadError] = useState('')
  const refreshGeneration = useRef(0)
  const requestedSessionId = sessionId ?? snapshot?.sessionId ?? ''
  const refresh = useCallback(async () => {
    if (!inspect || !runId) return
    const generation = ++refreshGeneration.current
    try {
      const next = await inspect(requestedSessionId, runId)
      if (generation !== refreshGeneration.current) return
      setRemoteRun(current => current?.updatedAt === next.updatedAt && current.writeVersion === next.writeVersion ? current : next)
      setLoadError('')
    } catch (error) {
      if (generation === refreshGeneration.current) setLoadError(t('center.error.detail', { message: error instanceof Error ? error.message : String(error) }))
      throw error
    }
  }, [inspect, requestedSessionId, runId, t])

  useEffect(() => {
    if (!runId) return
    let alive = true
    let timer: number | undefined
    setRemoteRun(snapshot)
    setLoadError('')
    if (!inspect) {
      if (!snapshot) setLoadError(t('center.error.remoteUnavailable'))
      return
    }
    const poll = async () => {
      try { await refresh() } catch { /* Keep the previous snapshot visible with its stale warning. */ }
      if (alive) timer = window.setTimeout(() => void poll(), 5000)
    }
    void poll()
    return () => {
      alive = false
      refreshGeneration.current += 1
      window.clearTimeout(timer)
    }
  }, [inspect, refresh, runId, snapshot, t])

  const run = remoteRun ?? snapshot
  if (run) return <>
    {loadError ? <div className="helios-notice" role="alert" style={{ borderColor: tone(theme.error, 20), background: tone(theme.error, 7), color: theme.error }}>{loadError}</div> : null}
    {createElement(HeliosRunCardContent, {
      run, execute, loadFileDiff, renderFactorySlot, t, compact: true,
      // Background polling must not disable a focused editor. Command readbacks
      // are locked by the content's own awaitingRefresh state instead.
      onRefresh: refresh, refreshPending: Boolean(loadError),
    })}
  </>
  return <section className="helios-themed helios-card helios-run-card" style={{ ...cardStyle, background: theme.card }} role={loadError ? 'alert' : 'status'} aria-busy={!loadError}>
    {loadError || t('center.loading')}
  </section>
}

function stageForWorkspace(run: RunSnapshot, workspace: RunWorkspace, selected: string): string {
  const kinds: string[] = workspace === 'code' ? ['development'] : workspace === 'acceptance' ? ['review', 'testing'] : workspace === 'plan' ? ['requirements', 'design'] : []
  if (!kinds.length || kinds.includes(runStageKind(run, selected) ?? '')) return selected
  const candidates = Object.keys(run.workflow.stages).filter(id => kinds.includes(runStageKind(run, id) ?? ''))
  return candidates.findLast(id => run.stages[id]?.history.some(item => item.output)) ?? candidates.at(-1) ?? selected
}

export function HeliosRunCardContent({ run, execute, loadFileDiff, loadActivity, initialFeedback, initialIntent, onFeedbackChange, onRefresh, refreshPending = false, compact = false, renderFactorySlot, t }: HeliosRunCardContentProps) {
  const [expanded, setExpanded] = useState(false)
  const [logOpen, setLogOpen] = useState(initialIntent === 'log')
  const showDetails = !compact || expanded
  const requestedWorkspace = initialIntent ?? runDetailIntentForAction(detailAction(run))
  const initialWorkspace: RunWorkspace = requestedWorkspace === 'recovery' ? 'decision' : requestedWorkspace
  const [workspace, setWorkspace] = useState<RunWorkspace>(initialWorkspace)
  const logRef = useRef<HTMLDetailsElement>(null)
  const overviewRef = useRef<HTMLDivElement>(null)
  const recoveryRef = useRef<HTMLElement>(null)
  const detailId = useId()
  const getHistoricalDiff = useCallback((sourcePath: string, path: string) => {
    if (!loadFileDiff) throw new Error(t('center.error.remoteUnavailable'))
    return loadFileDiff(run.sessionId, run.id, sourcePath, path)
  }, [loadFileDiff, run.sessionId, run.id, t])
  const draftKey = JSON.stringify([run.id, run.approvalToken ?? recoveryDraftKey(run)])
  const [localFeedback, setFeedback] = useState({ key: draftKey, value: initialFeedback ?? '' })
  // The center owns its drafts. A chat card only retains its last edited version.
  const feedback = onFeedbackChange ? initialFeedback ?? '' : localFeedback.key === draftKey ? localFeedback.value : ''
  const [reviewedToken, setReviewedToken] = useState(run.approvalToken)
  const [taskExpanded, setTaskExpanded] = useState(false)
  const [summaryExpanded, setSummaryExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [awaitingRefresh, setAwaitingRefresh] = useState(false)
  const actionBusy = busy || awaitingRefresh || refreshPending
  const [error, setError] = useState('')
  const [selectedStageId, setSelectedStageId] = useState(() => stageForWorkspace(run, initialWorkspace, defaultArtifactStage(run)))
  const [selectedAttempt, setSelectedAttempt] = useState<number | null>(null)
  const [selectionPinned, setSelectionPinned] = useState(false)
  const [confirmingCancel, setConfirmingCancel] = useState(false)
  const feedbackId = useId()
  const deliveryRef = useRef<HTMLDivElement>(null)
  const outputRef = useRef<HTMLDivElement>(null)
  const decisionFocus = useRef(false)
  const clarificationFocus = useRef(false)
  const notificationsSupported = typeof window !== 'undefined' && 'Notification' in window
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(() => notificationsSupported ? Notification.permission : 'denied')
  const [notificationBusy, setNotificationBusy] = useState(false)
  const [notificationHint, setNotificationHint] = useState('')
  const previousNotificationState = useRef({ id: run.id, state: runCenterStateKey(run) })
  const previousStageId = useRef(run.currentStage)
  const changeFeedback = useCallback((value: string) => {
    setFeedback({ key: draftKey, value })
    onFeedbackChange?.(value)
  }, [draftKey, onFeedbackChange])

  const current = run.stages[run.currentStage]
  const currentDefinition = run.workflow.stages[run.currentStage]
  const currentProfile = currentDefinition ? run.agents[currentDefinition.agent] : undefined
  const active = ['queued', 'running', 'waiting_approval', 'paused'].includes(run.status)
  const needsClarification = waitingForClarification(run)
  const recovery = stageRecovery(run)
  const previousExpanded = useRef(expanded)
  useEffect(() => {
    const opened = expanded && !previousExpanded.current
    previousExpanded.current = expanded
    if (!opened || !recovery) return
    const target = recovery.feedback ? document.getElementById(feedbackId) : recoveryRef.current
    target?.focus()
  }, [expanded, recovery?.kind, recovery?.feedback, feedbackId])
  const isApprovalBasisVisible = approvalBasisVisible(run, selectedStageId, selectedAttempt)
  const versionChanged = Boolean(run.approvalToken && reviewedToken && reviewedToken !== run.approvalToken)
  const approvalReady = Boolean(run.approvalToken && isApprovalBasisVisible && !versionChanged)
  const riskChecks = approvalReady ? requiredRiskAcknowledgements(run) : []
  const riskDraftKey = JSON.stringify([run.id, run.approvalToken, run.risk?.level, run.risk?.reasons ?? []])
  const [riskDraft, setRiskDraft] = useState<{ key: string; values: string[] }>({ key: '', values: [] })
  useEffect(() => {
    setRiskDraft(current => current.key === riskDraftKey ? current : { key: riskDraftKey, values: [] })
  }, [riskDraftKey])
  const checkedRisks = riskDraft.key === riskDraftKey ? riskDraft.values : []
  const currentStatusColor = statusColor[statusTone(run)]
  const modelLabel = currentProfile?.provider && currentProfile.model ? `${currentProfile.provider}/${currentProfile.model}` : t('card.model.inherit')
  const waiting = run.status === 'waiting_approval'
  const deliveryFirst = run.status === 'completed' && ['recover', 'verify'].includes(deliveryDecision(run).attention ?? '')
  const route = approvalRoute(run)
  const [draft, setDraft] = useState<{ token: string; answers: Record<string, string> }>()
  const answers = draft?.token === run.approvalToken ? draft?.answers : undefined
  const changedAnswers = run.clarifications.some(item => item.status === 'answered' && item.answer !== item.default)
  const unsaved = run.clarifications.some(item => answers?.[item.id] !== undefined && answers[item.id] !== item.default)

  useEffect(() => {
    previousStageId.current = run.currentStage
    setWorkspace(initialWorkspace)
    setSelectedStageId(stageForWorkspace(run, initialWorkspace, defaultArtifactStage(run)))
    setSelectedAttempt(null)
    setSelectionPinned(false)
    setFeedback({ key: draftKey, value: initialFeedback ?? '' })
    setDraft(undefined)
    setReviewedToken(run.approvalToken)
    setTaskExpanded(false)
    setExpanded(false)
    setLogOpen(initialWorkspace === 'log')
    setSummaryExpanded(false)
    setError('')
    setNotificationHint('')
    setConfirmingCancel(false)
  }, [run.id])

  useEffect(() => {
    if (!reviewedToken && run.approvalToken) setReviewedToken(run.approvalToken)
  }, [reviewedToken, run.approvalToken])

  useEffect(() => {
    const stageChanged = previousStageId.current !== run.currentStage
    previousStageId.current = run.currentStage
    if (selectionPinned) return
    setSelectedStageId(selected => followingArtifactStage(run, selected, stageChanged))
    setSelectedAttempt(null)
  }, [run.id, run.currentStage, run.status, selectionPinned])

  useEffect(() => {
    setSummaryExpanded(false)
  }, [run.id, selectedStageId, selectedAttempt])

  useEffect(() => {
    const previous = previousNotificationState.current
    previousNotificationState.current = { id: run.id, state: runCenterStateKey(run) }
    if (claimRunNotification(run, previous.id === run.id ? previous.state : undefined, notificationPermission, document.hidden, waitingForClarification(run) || Boolean(run.baselineBlock))) {
      try {
        new Notification(t('card.notify.title', { status: statusText(t, run) }), {
          body: stageLabel(t, run.currentStage),
          tag: `helios-${run.id}`,
        })
      } catch {}
    }
  }, [run, notificationPermission, t])

  const send = useCallback(async (command: string) => {
    if (awaitingRefresh || refreshPending) {
      setAwaitingRefresh(true)
      setError(t('center.error.acceptedRefresh'))
      return
    }
    setBusy(true)
    setError('')
    try {
      await execute(run.sessionId, commandWithRunId(command, run.id))
      if (onRefresh) {
        setAwaitingRefresh(true)
        await onRefresh()
      }
      changeFeedback('')
      setAwaitingRefresh(false)
    } catch (cause) {
      if (isAcceptedCommandError(cause)) setAwaitingRefresh(true)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
      setConfirmingCancel(false)
    }
  }, [awaitingRefresh, changeFeedback, execute, onRefresh, refreshPending, run.sessionId, run.id, t])

  useEffect(() => {
    if (!refreshPending) setAwaitingRefresh(false)
  }, [refreshPending, run.id, run.updatedAt])

  const submitClarifications = useCallback(async (answers: Record<string, string>) => {
    if (!approvalReady || actionBusy) return
    const changed = run.clarifications.some(item => answers[item.id] !== item.default)
    setBusy(true)
    setError('')
    try {
      await execute(run.sessionId, commandWithRunId(`/helios clarify --confirm ${run.approvalToken}${changed ? ' --rework' : ''} ${clarificationPayload(run.clarifications, answers)}`, run.id))
      await onRefresh?.()
      clarificationFocus.current = changed
      setDraft(undefined)
      changeFeedback('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [actionBusy, approvalReady, changeFeedback, execute, onRefresh, run.approvalToken, run.clarifications, run.id, run.sessionId])

  const enableNotifications = useCallback(async () => {
    if (!notificationsSupported || notificationBusy) return
    setNotificationBusy(true)
    setNotificationHint('')
    try {
      const permission = await Notification.requestPermission()
      setNotificationPermission(permission)
      if (permission === 'denied') setNotificationHint(t('card.notify.denied'))
      if (permission === 'default') setNotificationHint(t('card.notify.pending'))
    } catch {
      setNotificationHint(t('card.notify.failed'))
    } finally {
      setNotificationBusy(false)
    }
  }, [notificationsSupported, notificationBusy, t])

  const handleSelectStage = useCallback((stageId: string) => {
    setSelectedStageId(stageId)
    setSelectedAttempt(null)
    setSelectionPinned(true)
    setInspectRequest({ id: stageId })
  }, [])

  const handleWorkspace = useCallback((next: RunWorkspace) => {
    setWorkspace(next)
    setLogOpen(next === 'log')
    setConfirmingCancel(false)
    if (next !== 'decision' && next !== 'log') handleSelectStage(stageForWorkspace(run, next, selectedStageId))
    window.requestAnimationFrame(() => {
      const target = next === 'decision' ? overviewRef.current : next === 'code' ? deliveryRef.current : next === 'log' ? logRef.current : undefined
      target?.focus({ preventScroll: true })
    })
  }, [handleSelectStage, run, selectedStageId])

  const handleLocateGap = useCallback((gap: AcceptanceGap) => {
    setWorkspace(gap === 'delivery' ? 'code' : 'acceptance')
    if (gap === 'delivery') {
      if (waiting) {
        const stageId = Object.keys(run.workflow.stages).find(id => runStageKind(run, id) === 'development')
        if (stageId) handleSelectStage(stageId)
      }
      deliveryRef.current?.scrollIntoView({ block: 'center' })
      deliveryRef.current?.focus({ preventScroll: true })
      return
    }
    const stageId = acceptanceGapStage(run, gap)
    if (stageId) handleSelectStage(stageId)
    window.requestAnimationFrame(() => {
      outputRef.current?.scrollIntoView({ block: 'start' })
      outputRef.current?.focus({ preventScroll: true })
    })
  }, [handleSelectStage, run])

  useLayoutEffect(() => {
    if (clarificationFocus.current) {
      clarificationFocus.current = false
      overviewRef.current?.focus()
      return
    }
    if (!decisionFocus.current) return
    decisionFocus.current = false
    overviewRef.current?.focus()
  })

  const handleBackToCurrent = useCallback(() => {
    setWorkspace('decision')
    setLogOpen(false)
    setSelectedStageId(run.currentStage)
    setSelectedAttempt(null)
    setSelectionPinned(false)
    setReviewedToken(run.approvalToken)
    if (waiting) decisionFocus.current = true
    else setInspectRequest({ id: run.currentStage })
  }, [run.currentStage, run.approvalToken, waiting])

  const handleSelectAttempt = useCallback((attempt: number) => {
    setSelectedAttempt(attempt)
    setSelectionPinned(true)
    setRiskDraft({ key: riskDraftKey, values: [] })
  }, [riskDraftKey])

  const handleCancelRequest = useCallback(() => setConfirmingCancel(true), [])
  const handleCancelDismiss = useCallback(() => setConfirmingCancel(false), [])
  const handleCancelConfirm = useCallback(() => {
    void send('/helios cancel')
  }, [send])

  const [inspectRequest, setInspectRequest] = useState<{ id: string }>()
  const inspectStage = (id: string) => {
    const kind = runStageKind(run, id)
    setWorkspace(kind === 'development' ? 'code' : kind === 'review' || kind === 'testing' ? 'acceptance' : 'plan')
    setLogOpen(false)
    handleSelectStage(id)
  }
  useLayoutEffect(() => {
    if (!inspectRequest) return
    const output = outputRef.current
    const checks = output?.querySelector<HTMLDetailsElement>('details[data-validation-checks]')
    if (checks && runStageKind(run, inspectRequest.id) === 'testing') {
      checks.open = true
      checks.focus()
    } else output?.focus()
  }, [inspectRequest])
  const actions = <>
    {recovery?.feedback || (waiting && run.approvalToken) ? (
      <div className="helios-feedback">
        <label htmlFor={feedbackId} style={{ fontSize: 12, fontWeight: 600, color: theme.secondary }}>
          {recovery?.kind === 'target' ? t('recovery.target.feedback') : needsClarification ? t('card.feedback.requiredLabel') : run.status === 'failed' ? t('card.feedback.retryLabel') : run.status === 'waiting_approval' ? t('card.feedback.approvalLabel') : t('card.feedback.optionalLabel')}
        </label>
        <textarea
          id={feedbackId}
          value={feedback}
          disabled={actionBusy}
          onChange={event => changeFeedback(event.currentTarget.value)}
          placeholder={recovery?.kind === 'target' ? t('recovery.target.placeholder') : needsClarification ? t('card.feedback.requiredPlaceholder') : run.status === 'waiting_approval' ? t('card.feedback.approvalPlaceholder') : run.status === 'failed' ? t('card.feedback.retryPlaceholder') : t('card.feedback.resumePlaceholder')}
          rows={2}
          style={{ width: '100%', resize: 'vertical', border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusMedium, padding: '10px 12px', font: 'inherit', fontSize: 13, lineHeight: 1.55, background: theme.input, color: theme.primary, transition: 'border-color .18s ease, box-shadow .18s ease' }}
        />
      </div>
    ) : null}

    {versionChanged ? <div role="status">{t('card.approval.reviewAgain')}</div> : null}
    <ActionBar
      key={JSON.stringify([run.id, run.status, run.currentStage, current?.status, current?.history.at(-1)?.attempt, recovery?.kind, recovery?.skipTarget, run.deliveryState, run.approvalToken, run.risk?.level, riskChecks])}
      riskChecks={riskChecks}
      checkedRisks={checkedRisks}
      onCheckedRisks={values => setRiskDraft({ key: riskDraftKey, values })}
      run={run}
      busy={actionBusy}
      feedback={feedback}
      confirmingCancel={confirmingCancel}
      approvalLabel={t(route.label)}
      approvalBlocked={changedAnswers || unsaved || !route.target}
      canReject={Boolean(route.reject)}
      approvalReady={approvalReady}
      onReviewLatest={handleBackToCurrent}
      requiresFeedback={recovery?.feedback === 'required'}
      onSend={command => void send(command)}
      onCancelRequest={handleCancelRequest}
      onCancelConfirm={handleCancelConfirm}
      onCancelDismiss={handleCancelDismiss}
      t={t}
    />
    {error ? <div role={actionBusy ? 'status' : 'alert'} className="helios-notice" style={{ borderColor: tone(actionBusy ? theme.warning : theme.error, 20), background: tone(actionBusy ? theme.warning : theme.error, 7), color: actionBusy ? theme.warning : theme.error }}><Icon name="alert" size={15} />{error}</div> : null}
  </>

  return (
    <section className="helios-themed helios-card helios-run-card" data-running={run.status === 'running'} data-compact={compact || undefined} data-expanded={showDetails || undefined} style={compact ? { ...cardStyle, borderRadius: theme.radiusLarge, padding: 20, gap: 16, background: theme.card, boxShadow: `0 1px 2px ${tone(theme.primary, 4)}` } : cardStyle} aria-label={t('card.aria')} aria-busy={busy} tabIndex={-1}>
      <RunCardHeader
        run={run}
        compact={compact}
        active={active}
        notificationsSupported={notificationsSupported}
        notificationPermission={notificationPermission}
        notificationBusy={notificationBusy}
        onEnableNotifications={() => void enableNotifications()}
        t={t}
      />

      {run.initiallyDirty && (!compact || showDetails) ? (
        <div className="helios-notice" style={{ borderColor: tone(theme.warning, 22), background: tone(theme.warning, 7), color: theme.warning }}>
          <Icon name="alert" size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{t('card.dirtyNotice')}</span>
        </div>
      ) : null}

      {compact && !showDetails ? <>
        <CompactRunProgress run={run} currentStatus={statusText(t, run)} t={t} />
        <CompactRunAttention run={run} t={t} />
      </> : null}
      {compact ? <div className="helios-compact-footer">
        {!showDetails ? <CompactRunMeta run={run} t={t} /> : null}
        <button className="helios-compact-detail-action" type="button" aria-expanded={expanded} aria-controls={detailId} style={buttonStyle(expanded ? 'secondary' : 'primary')} onClick={() => setExpanded(value => !value)}>
          {t(expanded ? 'card.hideDetails' : detailAction(run))}<Icon className="helios-chevron" name="chevron" size={13} style={{ transform: expanded ? 'rotate(-90deg)' : 'rotate(90deg)' }} />
        </button>
      </div> : null}
      {showDetails ? <div className="helios-run-details" id={detailId} data-workspace={workspace}>
        <nav className="helios-run-workspace" aria-label={t('card.overview')}>
          {(['decision', 'plan', 'code', 'acceptance', 'log'] as const).map(id => <button
            key={id}
            type="button"
            aria-pressed={workspace === id}
            onClick={() => handleWorkspace(id)}
          >{id === 'decision' ? t(waiting ? 'card.workspace.decision' : 'card.overview') : id === 'plan' ? t('card.plan') : id === 'code' ? t('card.code') : id === 'acceptance' ? t('card.acceptance') : t('card.log')}</button>)}
        </nav>

        {workspace === 'decision' ? <div className="helios-decision-workspace" ref={overviewRef} tabIndex={-1} data-helios-initial-focus={initialIntent === 'decision' || !initialIntent ? true : undefined}>
          <DeliveryOverview run={run} compact={false} t={t} />
          {recovery && <StageRecoveryPanel panelRef={recoveryRef} initialFocus={initialIntent === 'recovery'} run={run} t={t} renderFactorySlot={renderFactorySlot} onInspectStage={() => inspectStage(run.currentStage)} />}
          {run.status === 'paused' && run.baselineBlock ? (
            <BaselineNotice key={run.baselineBlock.id} block={run.baselineBlock} busy={actionBusy} onSend={send} t={t} />
          ) : isolationBlocked(run) && run.isolationBlockedPaths ? (
            <IsolationNotice key={JSON.stringify([run.id, run.isolationBlockId, run.isolationBlockedPaths])} blockId={run.isolationBlockId} paths={run.isolationBlockedPaths} busy={actionBusy} onSend={send} t={t} />
          ) : run.error && !recovery && run.status !== 'cancelled' ? <div role="alert" className="helios-notice" style={{ borderColor: tone(theme.error, 20), background: tone(theme.error, 7), color: theme.error }}><Icon name="alert" size={16} style={{ flexShrink: 0, marginTop: 2 }} /><span>{run.error}</span></div> : null}
          {waiting && !isApprovalBasisVisible ? <div role="status">{t(selectedStageId !== run.currentStage ? 'card.approval.otherStage' : 'card.approval.otherAttempt')}</div> : null}
          {waiting && isApprovalBasisVisible ? <div className="helios-run-approval">
            <ApprovalDecision run={run} route={route} t={t} targetText={id => targetText(t, id)}
              outcome={route.output ? outcomeText(t, route.output.outcome) : t('card.approval.noOutcome')}
              inspect={inspectStage}>
              <ApprovalComparison run={run} selectedStageId={selectedStageId} selectedAttempt={selectedAttempt} onBackToCurrent={handleBackToCurrent} t={t} />
            </ApprovalDecision>
          </div> : null}
          {approvalReady && run.clarifications.length > 0 && <ClarificationPanel items={run.clarifications} busy={actionBusy || run.publish?.status === 'publishing'}
            answers={answers ?? Object.fromEntries(run.clarifications.map(item => [item.id, item.status === 'answered' ? item.answer : item.default]))}
            setAnswers={value => setDraft({ token: run.approvalToken!, answers: value })} onSubmit={submitClarifications} t={t} />}
          {(changedAnswers || unsaved) && <div role="status" style={{ color: theme.warning }}>{t(changedAnswers ? 'decision.changedAnswers' : 'decision.unsaved')}</div>}
          {actions}
          {!waiting && !deliveryFirst ? <DeliverySummary run={run} onLocateGap={handleLocateGap} renderFactorySlot={renderFactorySlot} t={t} /> : null}
          {!waiting && deliveryFirst ? <>
            <div ref={deliveryRef} tabIndex={-1} data-helios-initial-focus={initialIntent === 'recovery' ? true : undefined}>
              <DeliveryIntegration run={run} {...(loadFileDiff ? { getHistoricalDiff } : {})} busy={actionBusy} onSend={command => void send(command)} t={t} />
            </div>
            <DeliverySummary run={run} onLocateGap={handleLocateGap} renderFactorySlot={renderFactorySlot} t={t} />
          </> : null}
        </div> : null}

        {workspace === 'plan' ? <>
          <TaskSection task={run.task} expanded={taskExpanded} onToggle={() => setTaskExpanded(value => !value)} t={t} />
          <StageStepper run={run} selectedStageId={selectedStageId} needsClarification={needsClarification} onSelect={inspectStage} t={t} />
          <MobileStageSelect run={run} selectedStageId={selectedStageId} onSelect={inspectStage} t={t} />
          <div ref={outputRef} tabIndex={-1} data-helios-initial-focus={initialIntent === 'plan' ? true : undefined}>
            <OutputSection run={run} selectedStageId={selectedStageId} selectedAttempt={selectedAttempt} showSummary
              getHistoricalDiff={getHistoricalDiff} summaryExpanded={summaryExpanded} onSummaryToggle={() => setSummaryExpanded(value => !value)}
              onSelectAttempt={handleSelectAttempt} onBackToCurrent={handleBackToCurrent} renderFactorySlot={renderFactorySlot} t={t} />
          </div>
        </> : null}

        {workspace === 'code' ? <>
          <StageStepper run={run} selectedStageId={selectedStageId} needsClarification={needsClarification} onSelect={inspectStage} t={t} />
          <MobileStageSelect run={run} selectedStageId={selectedStageId} onSelect={inspectStage} t={t} />
          <div ref={deliveryRef} tabIndex={-1} data-helios-initial-focus={initialIntent === 'code' ? true : undefined}>
            <ManualAcceptance run={run} t={t} />
            <RepositoryTargets run={run} t={t} />
            <DeliveryIntegration run={run} {...(loadFileDiff ? { getHistoricalDiff } : {})} busy={actionBusy} onSend={command => void send(command)} t={t} />
          </div>
          {runStageKind(run, selectedStageId) === 'development' ? <div ref={outputRef} tabIndex={-1}>
            <OutputSection run={run} selectedStageId={selectedStageId} selectedAttempt={selectedAttempt} showSummary
              getHistoricalDiff={getHistoricalDiff} summaryExpanded={summaryExpanded} onSummaryToggle={() => setSummaryExpanded(value => !value)}
              onSelectAttempt={handleSelectAttempt} onBackToCurrent={handleBackToCurrent} renderFactorySlot={renderFactorySlot} t={t} />
          </div> : null}
        </> : null}

        {workspace === 'acceptance' ? <>
          <StageStepper run={run} selectedStageId={selectedStageId} needsClarification={needsClarification} onSelect={inspectStage} t={t} />
          <MobileStageSelect run={run} selectedStageId={selectedStageId} onSelect={inspectStage} t={t} />
          <div ref={outputRef} tabIndex={-1} data-helios-initial-focus={initialIntent === 'acceptance' ? true : undefined}>
            <ManualAcceptance run={run} t={t} />
            <OutputSection run={run} selectedStageId={selectedStageId} selectedAttempt={selectedAttempt} showSummary
              getHistoricalDiff={getHistoricalDiff} summaryExpanded={summaryExpanded} onSummaryToggle={() => setSummaryExpanded(value => !value)}
              onSelectAttempt={handleSelectAttempt} onBackToCurrent={handleBackToCurrent} renderFactorySlot={renderFactorySlot} t={t} />
          </div>
        </> : null}

        {workspace === 'log' ? <details ref={logRef} className="helios-details" tabIndex={-1} data-helios-initial-focus={initialIntent === 'log' ? true : undefined} open={logOpen} onToggle={event => setLogOpen(event.currentTarget.open)}>
          <summary>{t('card.log')}</summary>
          <div className="helios-meta">
            <span style={{ color: currentStatusColor }}>{stageLabel(t, run.currentStage)} · {current?.visits ? t('card.meta.attempt', { visits: current.visits, max: currentDefinition?.maxVisits ?? 0 }) : t('card.meta.notRun')}</span>
            <span style={{ overflowWrap: 'anywhere' }}>{modelLabel}</span>
            {active && logOpen ? <RunDuration createdAt={run.createdAt} t={t} /> : null}
          </div>
          {loadActivity && logOpen ? <RunActivity key={run.id} runId={run.id} updatedAt={run.updatedAt} load={loadActivity} t={t} /> : null}
          {run.error ? <details className="helios-details helios-preflight">
            <summary>{t('center.detail.diagnostics')}</summary>
            <pre className="helios-run-diagnostic" tabIndex={0}>{run.error}</pre>
          </details> : null}
          <PreflightSection run={run} t={t} />
          {!loadActivity ? <ApprovalHistory run={run} t={t} /> : null}
        </details> : null}
      </div> : null}
      {notificationHint ? <div role="status" style={{ color: theme.tertiary, fontSize: 12, lineHeight: 1.5 }}>{notificationHint}</div> : null}
    </section>
  )
}
