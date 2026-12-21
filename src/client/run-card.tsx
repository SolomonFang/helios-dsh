import { createElement, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { runSnapshotSchema, type Clarification, type RunSnapshot, type RunStageState, type StageExecution, type StageFinding, type WorkflowStage } from '../domain.js'
import { clarificationPayload, clarificationValue } from '../clarify.js'
import { contractSummary } from '../contract.js'
import { endLabel } from '../coverage.js'
import { commandWithRunId } from '../format.js'
import { actionLabel, formatDateTime, formatDuration, getActiveLocale, modeLabel, stageLabel, statusLabel, type HeliosTranslate } from './copy.js'
import type { CardKey } from './locales/card.js'
import { Icon } from './icons.js'
import { DeliveryIntegration } from './integration.js'
import { RUN_RECORD } from '../records.js'
import { acceptanceGaps, testingStageId, verificationPlan, type AcceptanceGap } from '../verification.js'
import { buildLocalizedSummary } from './summary.js'
import { theme, tone } from './theme.js'
import { buttonStyle } from './ui.js'
import { InlineConfirmation } from './confirmation.js'
import { acceptanceGapStage, approvalBasisVisible, defaultArtifactStage, findingChangeFile, followingArtifactStage, runDeliveryMetrics } from './run-card-logic.js'
import { DiffDrawer, type HistoricalDiffReader } from './diff-drawer.js'
import { AfterSidebarOpen, SidebarDiff } from './sidebar-diff.js'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'helios-run': RunSnapshot
  }
}


export const runNodeDefinition: ConversationNodeDefinition<RunSnapshot> = {
  kind: 'helios-run',
  target: 'chat',
  // Match only the record envelope; the full snapshot is validated by start and
  // update. Reading `event.data.id` here must not throw for a malformed record.
  match: (event) => {
    if (event.type !== RUN_RECORD) return null
    const data = event.data as { id?: unknown } | undefined
    return data && typeof data.id === 'string' ? { id: data.id, role: 'start' } : null
  },
  start: (_context, match) => {
    if (match.event.type !== RUN_RECORD) throw new Error('helios-run requires plugin:helios/run')
    const parsed = runSnapshotSchema.safeParse(match.event.data)
    // The conversation layer expects a state value; buildViewNode treats a falsy
    // state as "no card" and a malformed historical record must not throw.
    return (parsed.success ? parsed.data : null) as RunSnapshot
  },
  update: (_context, match) => {
    if (match.event.type !== RUN_RECORD) throw new Error('helios-run requires plugin:helios/run')
    const parsed = runSnapshotSchema.safeParse(match.event.data)
    return (parsed.success ? parsed.data : null) as RunSnapshot
  },
  buildViewNode: (context) => {
    if (!context.state) return null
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
  padding: 20,
  margin: '12px 0',
  display: 'grid',
  gap: 16,
  background: `linear-gradient(145deg, ${tone(theme.business, 3)}, transparent 42%), ${theme.card}`,
  color: theme.primary,
  boxShadow: `0 1px 2px ${tone(theme.primary, 4)}, 0 10px 32px ${tone(theme.primary, 5)}`,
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
  return run.status === 'paused' && Boolean(run.isolationBlockedPaths?.length)
}

function waitingForClarification(run: RunSnapshot): boolean {
  if (run.status !== 'paused' || isolationBlocked(run)) return false
  const output = run.stages[run.currentStage]?.history.findLast(item => item.output)?.output
  return output?.outcome === 'needs_clarification' && run.feedback === output.artifact
}

function statusText(t: HeliosTranslate, run: RunSnapshot): string {
  if (run.integration?.status === 'rebasing' || run.integration?.status === 'merging' || run.integration?.status === 'fixing') return t('card.status.integrating')
  if (run.integration?.status === 'conflict') return t('card.status.integrationConflict')
  if (run.integration?.status === 'failed') return t('card.status.integrationFailed')
  if (run.status === 'completed' && run.deliveryState === 'pending') return statusLabel(t, 'pending')
  if (run.status === 'completed' && run.deliveryState === 'applied') return t('card.status.applied')
  if (run.status === 'completed' && run.deliveryState === 'discarded') return t('card.status.discarded')
  if (isolationBlocked(run)) return t('card.isolation.title')
  if (run.status === 'paused' && run.error) return statusLabel(t, 'pausedError')
  if (waitingForClarification(run)) return t('card.status.needsClarification')
  if (run.status === 'waiting_approval') {
    const output = run.stages[run.currentStage]?.history.findLast(item => item.output)?.output
    return output?.outcome === 'failed' ? t('card.status.confirmRework') : statusLabel(t, 'waiting_approval')
  }
  return statusLabel(t, run.status)
}

function statusTone(run: RunSnapshot): RunSnapshot['status'] {
  if (run.integration?.status === 'rebasing' || run.integration?.status === 'merging' || run.integration?.status === 'fixing') return 'running'
  if (run.integration?.status === 'conflict') return 'waiting_approval'
  if (run.integration?.status === 'failed') return 'failed'
  if (run.status === 'completed' && run.deliveryState === 'pending') return 'waiting_approval'
  if (run.status === 'completed' && run.deliveryState === 'discarded') return 'cancelled'
  if (isolationBlocked(run)) return 'waiting_approval'
  if (run.status === 'paused' && run.error) return 'failed'
  if (waitingForClarification(run)) return 'waiting_approval'
  return run.status
}

function latestRevision(run: RunSnapshot, stageId: string): string | undefined {
  return run.stages[stageId]?.history.findLast(item => item.output)?.revision
}

function buildCommand(action: string, feedback: string): string {
  const trimmed = feedback.trim()
  return trimmed ? `/helios ${action} ${trimmed}` : `/helios ${action}`
}

const RunDuration = memo(function RunDuration({ createdAt, updatedAt, active, t }: { createdAt: string; updatedAt: string; active: boolean; t: HeliosTranslate }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active, updatedAt])
  const durationEnd = active ? now : Date.parse(updatedAt)
  return <span className="helios-meta-item"><Icon name="clock" size={14} />{formatDuration(t, Math.max(0, durationEnd - Date.parse(createdAt)) / 1000)}</span>
})

interface HeaderProps {
  run: RunSnapshot
  active: boolean
  notificationsSupported: boolean
  notificationPermission: NotificationPermission
  notificationBusy: boolean
  onEnableNotifications: () => void
  t: HeliosTranslate
}

const RunCardHeader = memo(function RunCardHeader({ run, active, notificationsSupported, notificationPermission, notificationBusy, onEnableNotifications, t }: HeaderProps) {
  const color = statusColor[statusTone(run)]
  const text = statusText(t, run)
  return (
    <header className="helios-run-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
        <span className="helios-brand">H</span>
        <div style={{ minWidth: 0 }}>
          <div className="helios-run-title" style={{ fontSize: 16, lineHeight: '22px', fontWeight: 650, letterSpacing: '-.01em' }}>{t('card.title')}</div>
          <div style={{ fontSize: 11, lineHeight: '17px', color: theme.tertiary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{run.workflowId} · {modeLabel(t, run.mode ?? 'standard')} · {run.id.slice(0, 8)}</div>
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
      <div className="helios-eyebrow">{t('card.task.title')}</div>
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
        {run.lanes?.lanes.length ? (
          <div>
            <strong>{t('card.preflight.lanes')}</strong>
            <div>{run.lanes.lanes.map(lane => `${lane.id}${lane.owner ? `(${lane.owner})` : ''} ${lane.ends.join('/')}`).join(' · ')}</div>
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
              {decision.feedback ? <div className="helios-decision-feedback">{decision.feedback}</div> : null}
            </li>
          ))}
        </ol>
      </div>
    </details>
  )
})

const DeliverySummary = memo(function DeliverySummary({ run, onLocateGap, t }: { run: RunSnapshot; onLocateGap: (gap: AcceptanceGap) => void; t: HeliosTranslate }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle')
  const summary = useMemo(() => run.status === 'completed' ? buildLocalizedSummary(run, t) : '', [run, t])
  const gaps = acceptanceGaps(run)
  const metrics = runDeliveryMetrics(run)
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
          {gaps.length ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 5 }}>{gaps.map(gap => (
            <button key={gap} type="button" className="helios-link-button" onClick={() => onLocateGap(gap)}>{t(`summary.gap.${gap}` as CardKey)}<Icon name="arrow" size={12} /></button>
          ))}</div> : null}
        </div>
      </div>
      <div className="helios-delivery-meta">
        <span>{t('card.summary.stageRuns', { count: metrics.stageRuns })}</span>
        <span>{t('card.summary.rework', { count: metrics.rework })}</span>
        <span>{t('card.summary.executionTime', { duration: formatDuration(t, metrics.executionSeconds) })}</span>
        <span>{t('card.summary.childCalls', { count: metrics.childCalls })}</span>
        <span>{t('card.summary.reused', { count: metrics.reusedBatches + metrics.reusedRepositories })}</span>
        <span>{t('card.summary.promptChars', { count: metrics.promptChars })}</span>
        <span>{t('card.summary.decisions', { count: run.approvalHistory?.length ?? 0 })}</span>
        <span>{t('card.summary.completedAt', { date: formatDateTime(t, run.updatedAt) })}</span>
      </div>
      <pre tabIndex={0} aria-label={t('card.summary.content')}>{summary}</pre>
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
  getHistoricalDiff?: HistoricalDiffReader | undefined
  summaryExpanded: boolean
  onSummaryToggle: () => void
  onSelectAttempt: (attempt: number) => void
  onBackToCurrent: () => void
  t: HeliosTranslate
}

const OutputSection = memo(function OutputSection({ run, selectedStageId, selectedAttempt, getHistoricalDiff, summaryExpanded, onSummaryToggle, onSelectAttempt, onBackToCurrent, t }: OutputSectionProps) {
  const selectedStage = run.stages[selectedStageId]
  const selectedDefinition = run.workflow.stages[selectedStageId]
  const selectedExecution = selectedAttempt === null
    ? selectedStage?.history.at(-1)
    : selectedStage?.history.find(item => item.attempt === selectedAttempt)
  const output = selectedExecution?.output
  const repositoryExecutions = selectedExecution?.repositoryExecutions ?? []
  const executionSeconds = selectedExecution ? Math.max(0, Date.parse(selectedExecution.endedAt ?? run.updatedAt) - Date.parse(selectedExecution.startedAt)) / 1000 : undefined
  const findings = output?.findings ?? []
  const checks = output?.checks ?? []
  const acceptanceCriteria = output?.acceptanceCriteria ?? []
  const summaryNeedsCollapse = Boolean(output && (output.summary.length > 200 || output.summary.split('\n').length > 3))
  const renderFinding = (finding: StageFinding | string, index: number) => {
    const normalized: StageFinding = typeof finding === 'string' ? { severity: 'info', message: finding } : finding
    return (
      <li className="helios-finding" key={index}>
        <span className="helios-severity" data-severity={normalized.severity}>{severityLabel(t, normalized.severity)}</span>
        <span className="helios-finding-content">
          <span>{normalized.message}</span>
          {normalized.repository ? <code>{normalized.repository}</code> : null}
          <FindingFileLink run={run} finding={normalized} getHistoricalDiff={getHistoricalDiff} t={t} />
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
                  ? Math.max(0, Date.parse(batch.endedAt ?? run.updatedAt) - Date.parse(batch.startedAt)) / 1000
                  : undefined
                return `#${batch.index} ${batch.taskIds.join(',') || '—'} [${batch.status}]${seconds === undefined ? '' : ` ${formatDuration(t, seconds)}`}`
              }).join(' · ')}` : ''}
            </div> : null}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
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
        {output ? (
          <>
            <div style={{ color: theme.secondary, lineHeight: 1.7, overflowWrap: 'anywhere', ...(!summaryExpanded && summaryNeedsCollapse ? { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3, overflow: 'hidden' } : {}) }}>{output.summary}</div>
            {summaryNeedsCollapse ? (
              <button className="helios-link-button" type="button" aria-expanded={summaryExpanded} onClick={onSummaryToggle}>
                {summaryExpanded ? t('card.output.collapse') : t('card.output.expand')}<Icon className="helios-chevron" name="chevron" size={12} style={{ transform: summaryExpanded ? 'rotate(-90deg)' : 'rotate(90deg)' }} />
              </button>
            ) : null}
            {findings.length ? (
              <>
                <ul className="helios-finding-list">
                  {findings.slice(0, 2).map((finding, index) => renderFinding(finding, index))}
                </ul>
                {findings.length > 2 ? (
                  <details className="helios-details" style={{ marginTop: 8 }}>
                    <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('card.output.moreFindings', { count: findings.length - 2 })}</summary>
                    <ul className="helios-finding-list helios-details-body">
                      {findings.slice(2).map((finding, index) => renderFinding(finding, index + 2))}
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
                      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{run.publish.markdown}</pre>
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
              <details className="helios-details helios-evidence" open={selectedStageId === 'testing'}>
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
                      {check.output ? <pre>{check.output}</pre> : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {acceptanceCriteria.length ? (
              <details className="helios-details helios-evidence" open={selectedStageId === 'testing'}>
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
              <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('card.output.fullArtifact')}</summary>
              <div className="helios-details-body">
                <pre tabIndex={0} aria-label={t('card.output.fullArtifactAria', { stage: stageLabel(t, selectedStageId) })} style={{ margin: '8px 0 0', padding: 12, borderRadius: theme.radiusSmall, background: theme.inset, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 360, overflow: 'auto', fontSize: 12, lineHeight: 1.65 }}>{output.artifact}</pre>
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

interface ApprovalNoticeProps {
  run: RunSnapshot
  currentDefinition: WorkflowStage
  currentOutput: StageExecution['output']
  selectedStageId: string
  basisVisible: boolean
  onGoToActions: () => void
  t: HeliosTranslate
}

const ApprovalNotice = memo(function ApprovalNotice({ run, currentDefinition, currentOutput, selectedStageId, basisVisible, onGoToActions, t }: ApprovalNoticeProps) {
  const freshness = useMemo(() => currentDefinition.finalCheck
    ? [...currentDefinition.freshStages, run.currentStage].map(id => ({ id, revision: latestRevision(run, id) }))
    : [], [currentDefinition, run])
  const knownRevisions = freshness.flatMap(item => item.revision ? [item.revision] : [])
  const revisionsDiffer = new Set(knownRevisions).size > 1
  const deferredCriteria = (currentOutput?.acceptanceCriteria ?? []).filter(criterion => criterion.status === 'deferred')
  const openChecklist = (run.qualityChecklist ?? []).filter(item => item.status === 'open')

  return (
    <section className="helios-notice" style={{ display: 'block', borderColor: tone(theme.warning, 25), background: `linear-gradient(120deg, ${tone(theme.warning, 10)}, ${tone(theme.warning, 4)})`, color: theme.secondary }}>
      <div className="helios-icon-label" style={{ color: theme.warning, fontWeight: 650 }}><Icon name="alert" size={16} />{t('card.approval.title')} · {stageLabel(t, run.currentStage)}</div>
      <div style={{ marginTop: 5, paddingLeft: 25 }}>{t('card.approval.basis', { outcome: currentOutput ? outcomeText(t, currentOutput.outcome) : t('card.approval.noOutcome') })}</div>
      {deferredCriteria.length ? <div style={{ marginTop: 3, paddingLeft: 25, color: theme.warning }}>{t('card.approval.deferred', { criteria: deferredCriteria.map(criterion => criterion.id).join(t('card.listSeparator')) })}</div> : null}
      {openChecklist.length ? (
        <details className="helios-details" style={{ marginTop: 6, marginLeft: 25 }}>
          <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('card.checklist.title', { count: openChecklist.length })}</summary>
          <div className="helios-details-body" style={{ marginTop: 5 }}>
            {openChecklist.map(item => (
              <div key={item.id} style={{ marginTop: 3 }}>
                <code>{item.id}</code> {item.question}
                {item.owner === 'host' ? <span style={{ marginLeft: 6, color: theme.warning }}>{t('card.checklist.host')}</span> : null}
              </div>
            ))}
            <div style={{ marginTop: 5 }}>{t('card.checklist.hint')}</div>
          </div>
        </details>
      ) : null}
      {run.tasks.length ? (
        <details className="helios-details" style={{ marginTop: 6, marginLeft: 25 }}>
          <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('card.tasks.title', { count: run.tasks.length })}</summary>
          <div className="helios-details-body" style={{ marginTop: 5 }}>
            {run.tasks.map(task => (
              <div key={task.id} style={{ marginTop: 3 }}>
                <code>{task.id}</code> {task.title}
                {task.acceptance.length ? <span style={{ marginLeft: 6 }}>{task.acceptance.join(t('card.listSeparator'))}</span> : null}
              </div>
            ))}
            <div style={{ marginTop: 5 }}>{t('card.tasks.hint')}</div>
          </div>
        </details>
      ) : null}
      {basisVisible ? <button type="button" className="helios-link-button" style={{ marginLeft: 25 }} onClick={onGoToActions}>{t('card.approval.goToActions')}<Icon name="arrow" size={13} /></button> : null}
      {!basisVisible ? <div style={{ marginTop: 3, paddingLeft: 25 }}>{t(selectedStageId !== run.currentStage ? 'card.approval.otherStage' : 'card.approval.otherAttempt')}</div> : null}
      {currentDefinition.finalCheck ? (
        <details className="helios-details" style={{ marginTop: 6, marginLeft: 25 }}>
          <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('card.approval.consistency')}</summary>
          <div className="helios-details-body" style={{ marginTop: 5 }}>
            {freshness.map(item => <div key={item.id}>{t('card.approval.stageRevision', { stage: stageLabel(t, item.id), revision: item.revision ? item.revision.slice(0, 12) : t('card.approval.noRevision') })}</div>)}
            <div>{revisionsDiffer ? t('card.approval.revisionsDiffer') : t('card.approval.revalidate')}</div>
          </div>
        </details>
      ) : null}
    </section>
  )
})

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
  requiresFeedback: boolean
  approvalBasisVisible: boolean
  onSend: (command: string) => void
  onCancelRequest: () => void
  onCancelConfirm: () => void
  onCancelDismiss: () => void
  t: HeliosTranslate
}

const ActionBar = memo(function ActionBar({ run, busy, feedback, confirmingCancel, approvalLabel, requiresFeedback, approvalBasisVisible, onSend, onCancelRequest, onCancelConfirm, onCancelDismiss, t }: ActionBarProps) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const skipRef = useRef<HTMLButtonElement>(null)
  const [confirmingSkip, setConfirmingSkip] = useState(false)
  const active = ['queued', 'running', 'waiting_approval', 'paused'].includes(run.status)
  const publishing = run.publish?.status === 'publishing'
  const testingId = testingStageId(run)
  const skipAvailable = run.currentStage === testingId
    && (run.status === 'paused' || run.status === 'failed')
    && run.stages[run.currentStage]?.status !== 'waiting_approval'
    && !isolationBlocked(run)

  if (confirmingCancel) {
    return (
      <InlineConfirmation
        label={t('card.cancel.dialog')}
        description={t('card.cancel.explain', { detail: run.deliveryState === 'pending' ? t('card.cancel.keepWorktree') : t('card.cancel.keepChanges') })}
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
  if (confirmingSkip) {
    return (
      <InlineConfirmation
        label={t('card.skip.dialog')}
        description={t('card.skip.explain')}
        confirmLabel={t('card.skip.confirm')}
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
  return (
    <div className="helios-action-bar">
      {run.status === 'waiting_approval' ? <>
        <button type="button" style={buttonStyle('primary', busy || publishing || !approvalBasisVisible)} disabled={busy || publishing || !approvalBasisVisible} title={!approvalBasisVisible ? t('card.action.reviewLatestRequired') : undefined} onClick={() => onSend(buildCommand('approve', feedback))}><Icon name="check" size={15} />{approvalLabel}</button>
        <button type="button" style={buttonStyle('secondary', busy || publishing || !approvalBasisVisible || !feedback.trim())} disabled={busy || publishing || !approvalBasisVisible || !feedback.trim()} title={!approvalBasisVisible ? t('card.action.reviewLatestRequired') : !feedback.trim() ? t('card.action.rejectFeedbackRequired') : undefined} onClick={() => onSend(buildCommand('reject', feedback))}><Icon name="refresh" size={14} />{t('card.action.rejectRework')}</button>
      </> : null}
      {run.status === 'running' ? <button type="button" style={buttonStyle('secondary', busy)} disabled={busy} onClick={() => onSend('/helios pause')}><Icon name="pause" size={14} />{actionLabel(t, 'pause')}</button> : null}
      {run.status === 'paused' && !isolationBlocked(run) ? <button type="button" style={buttonStyle('primary', busy || (requiresFeedback && !feedback.trim()))} disabled={busy || (requiresFeedback && !feedback.trim())} onClick={() => onSend(buildCommand('resume', feedback))}><Icon name="play" size={14} />{run.error ? t('card.action.retryContinue') : requiresFeedback ? t('card.action.submitContinue') : actionLabel(t, 'resume')}</button> : null}
      {run.status === 'failed' ? <>
        <button type="button" style={buttonStyle('primary', busy)} disabled={busy} onClick={() => onSend(buildCommand('retry', feedback))}><Icon name="refresh" size={14} />{t('card.action.retryStage')}</button>
        <span style={{ fontSize: 11, lineHeight: 1.5, color: theme.tertiary }}>{t('card.action.retryStageHint')}</span>
      </> : null}
      {skipAvailable ? <button ref={skipRef} type="button" style={buttonStyle('secondary', busy)} disabled={busy} onClick={() => setConfirmingSkip(true)}><Icon name="arrow" size={14} />{t('card.action.skipTesting')}</button> : null}
      {active ? <button ref={cancelRef} type="button" style={buttonStyle('danger', busy || publishing)} disabled={busy || publishing} onClick={onCancelRequest}><Icon name="x" size={14} />{t('card.action.cancelRun')}</button> : null}
      {busy ? <span role="status" className="helios-icon-label" style={{ fontSize: 12, color: theme.tertiary }}><span className="helios-spinner" />{t('card.action.submitting')}</span> : null}
    </div>
  )
})

export interface RunCommandExecutor {
  (sessionId: string, command: string): Promise<void>
}

export interface RunCardProps extends ChatNodeViewProps<'helios-run'> {
  execute: RunCommandExecutor
  loadFileDiff?: ((sessionId: string, runId: string, sourcePath: string, path: string) => Promise<string>) | undefined
}

function ClarificationPanel({ items, busy, onSubmit, t }: {
  items: Clarification[]
  busy: boolean
  onSubmit: (answers: Record<string, string>) => Promise<void>
  t: HeliosTranslate
}) {
  const initialAnswers = () => Object.fromEntries(items.map(item => [item.id, item.status === 'answered' ? item.answer : item.default]))
  const [answers, setAnswers] = useState<Record<string, string>>(initialAnswers)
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
            onChange={event => setAnswers(current => ({ ...current, [item.id]: event.currentTarget.value }))}
            style={{ minHeight: 38, border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusSmall, padding: '7px 10px', background: theme.input, color: theme.primary, font: 'inherit' }}
          >
            {item.options.map(option => <option key={option} value={option}>{option}{option === item.default ? ` (${t('card.clarify.defaultOption')})` : ''}</option>)}
          </select>
        </label>
      ))}
      {recordedDefaults ? <div role="status" style={{ color: theme.success, fontSize: 12 }}>{t('card.clarify.recorded')}</div> : null}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button type="button" style={buttonStyle('secondary', busy)} disabled={busy} onClick={() => setAnswers(initialAnswers())}>{t('card.clarify.defaults')}</button>
        <button type="button" style={buttonStyle('primary', busy || recordedDefaults)} disabled={busy || recordedDefaults} onClick={() => void onSubmit(answers)}>{changed ? t('card.clarify.rework') : t('card.clarify.confirm')}</button>
      </div>
    </section>
  )
}

export interface HeliosRunCardContentProps {
  run: RunSnapshot
  execute: RunCommandExecutor
  loadFileDiff?: ((sessionId: string, runId: string, sourcePath: string, path: string) => Promise<string>) | undefined
  initialFeedback?: string | undefined
  onFeedbackChange?: ((value: string) => void) | undefined
  t: HeliosTranslate
}

/**
 * Chat-node adapter: the conversation passes the persisted run snapshot through
 * `node.data`; the dialog in the run center reuses {@link HeliosRunCardContent}
 * with an explicitly fetched snapshot instead of fabricating node props.
 */
export function HeliosRunCard({ node, execute, loadFileDiff, t }: RunCardProps & { t: HeliosTranslate }) {
  return createElement(HeliosRunCardContent, { run: node.data, execute, loadFileDiff, t })
}

export function HeliosRunCardContent({ run, execute, loadFileDiff, initialFeedback, onFeedbackChange, t }: HeliosRunCardContentProps) {
  const getHistoricalDiff = useCallback((sourcePath: string, path: string) => {
    if (!loadFileDiff) throw new Error(t('center.error.remoteUnavailable'))
    return loadFileDiff(run.sessionId, run.id, sourcePath, path)
  }, [loadFileDiff, run.sessionId, run.id, t])
  const [feedback, setFeedback] = useState(initialFeedback ?? '')
  const [taskExpanded, setTaskExpanded] = useState(false)
  const [summaryExpanded, setSummaryExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selectedStageId, setSelectedStageId] = useState(() => defaultArtifactStage(run))
  const [selectedAttempt, setSelectedAttempt] = useState<number | null>(null)
  const [selectionPinned, setSelectionPinned] = useState(false)
  const [confirmingCancel, setConfirmingCancel] = useState(false)
  const feedbackId = useId()
  const feedbackRef = useRef<HTMLTextAreaElement>(null)
  const deliveryRef = useRef<HTMLDivElement>(null)
  const outputRef = useRef<HTMLDivElement>(null)
  const notificationsSupported = typeof window !== 'undefined' && 'Notification' in window
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission>(() => notificationsSupported ? Notification.permission : 'denied')
  const [notificationBusy, setNotificationBusy] = useState(false)
  const [notificationHint, setNotificationHint] = useState('')
  const previousNotificationState = useRef({ id: run.id, status: run.status })
  const previousStageId = useRef(run.currentStage)
  const changeFeedback = useCallback((value: string) => {
    setFeedback(value)
    onFeedbackChange?.(value)
  }, [onFeedbackChange])

  const current = run.stages[run.currentStage]
  const currentDefinition = run.workflow.stages[run.currentStage]
  const currentProfile = currentDefinition ? run.agents[currentDefinition.agent] : undefined
  const currentOutput = current?.history.findLast(item => item.output)?.output
  const active = ['queued', 'running', 'waiting_approval', 'paused'].includes(run.status)
  const needsClarification = waitingForClarification(run)
  const isApprovalBasisVisible = approvalBasisVisible(run, selectedStageId, selectedAttempt)
  const currentStatusColor = statusColor[statusTone(run)]
  const modelLabel = currentProfile?.provider && currentProfile.model ? `${currentProfile.provider}/${currentProfile.model}` : t('card.model.inherit')
  const approvalTarget = currentOutput ? currentDefinition?.on[currentOutput.outcome] : undefined
  const approvalLabel = currentOutput?.outcome === 'failed'
    ? t('card.approve.rework')
    : approvalTarget === '@complete' ? t('card.approve.complete') : t('card.approve.continue')

  useEffect(() => {
    previousStageId.current = run.currentStage
    setSelectedStageId(defaultArtifactStage(run))
    setSelectedAttempt(null)
    setSelectionPinned(false)
    setFeedback(initialFeedback ?? '')
    setTaskExpanded(false)
    setSummaryExpanded(false)
    setError('')
    setNotificationHint('')
    setConfirmingCancel(false)
  }, [run.id])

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
    previousNotificationState.current = { id: run.id, status: run.status }
    if (previous.id === run.id && previous.status !== run.status && notificationPermission === 'granted' && document.hidden) {
      const shouldNotify = ['waiting_approval', 'completed', 'failed'].includes(run.status)
        || (run.status === 'paused' && Boolean(run.error))
        || waitingForClarification(run)
      if (shouldNotify) {
        try {
          new Notification(t('card.notify.title', { status: statusText(t, run) }), {
            body: `${stageLabel(t, run.currentStage)} · ${run.task.slice(0, 120)}`,
            tag: `helios-${run.id}`,
          })
        } catch {}
      }
    }
  }, [run, notificationPermission, t])

  const send = useCallback(async (command: string) => {
    setBusy(true)
    setError('')
    try {
      await execute(run.sessionId, commandWithRunId(command, run.id))
      changeFeedback('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
      setConfirmingCancel(false)
    }
  }, [changeFeedback, execute, run.sessionId, run.id])

  const submitClarifications = useCallback(async (answers: Record<string, string>) => {
    const changed = run.clarifications.some(item => answers[item.id] !== item.default)
    setBusy(true)
    setError('')
    try {
      await execute(run.sessionId, commandWithRunId(`/helios clarify ${clarificationPayload(run.clarifications, answers)}`, run.id))
      if (changed) await execute(run.sessionId, commandWithRunId('/helios reject', run.id))
      changeFeedback('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [changeFeedback, execute, run.clarifications, run.id, run.sessionId])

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
  }, [])

  const handleLocateGap = useCallback((gap: AcceptanceGap) => {
    if (gap === 'delivery') {
      deliveryRef.current?.scrollIntoView({ block: 'center' })
      return
    }
    const stageId = acceptanceGapStage(run, gap)
    if (stageId) handleSelectStage(stageId)
    window.requestAnimationFrame(() => outputRef.current?.scrollIntoView({ block: 'start' }))
  }, [handleSelectStage, run])

  const handleBackToCurrent = useCallback(() => {
    setSelectedStageId(run.currentStage)
    setSelectedAttempt(null)
    setSelectionPinned(false)
  }, [run.currentStage])

  const handleSelectAttempt = useCallback((attempt: number) => {
    setSelectedAttempt(attempt)
    setSelectionPinned(true)
  }, [])

  const handleGoToActions = useCallback(() => {
    feedbackRef.current?.scrollIntoView({ block: 'center' })
    feedbackRef.current?.focus({ preventScroll: true })
  }, [])

  const handleCancelRequest = useCallback(() => setConfirmingCancel(true), [])
  const handleCancelDismiss = useCallback(() => setConfirmingCancel(false), [])
  const handleCancelConfirm = useCallback(() => {
    void send('/helios cancel')
  }, [send])

  return (
    <section className="helios-themed helios-card helios-run-card" data-running={run.status === 'running'} style={cardStyle} aria-label={t('card.aria')} aria-busy={busy} tabIndex={-1}>
      <RunCardHeader
        run={run}
        active={active}
        notificationsSupported={notificationsSupported}
        notificationPermission={notificationPermission}
        notificationBusy={notificationBusy}
        onEnableNotifications={() => void enableNotifications()}
        t={t}
      />

      <TaskSection task={run.task} expanded={taskExpanded} onToggle={() => setTaskExpanded(value => !value)} t={t} />

      {run.initiallyDirty ? (
        <div className="helios-notice" style={{ borderColor: tone(theme.warning, 22), background: tone(theme.warning, 7), color: theme.warning }}>
          <Icon name="alert" size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>{t('card.dirtyNotice')}</span>
        </div>
      ) : null}

      <PreflightSection run={run} t={t} />
      <RepositoryTargets run={run} t={t} />

      <div ref={deliveryRef}><DeliveryIntegration run={run} {...(loadFileDiff ? { getHistoricalDiff } : {})} busy={busy} onSend={command => void send(command)} t={t} /></div>

      <div className="helios-meta">
        <span className="helios-meta-item" style={{ color: theme.secondary }}>
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: currentStatusColor }} />
          <span>{t('card.meta.current')} <strong style={{ color: theme.primary, fontWeight: 600 }}>{stageLabel(t, run.currentStage)}</strong> · {current?.visits ? t('card.meta.attempt', { visits: current.visits, max: currentDefinition?.maxVisits ?? 0 }) : t('card.meta.notRun')}</span>
        </span>
        <span className="helios-meta-item" title={modelLabel} style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><Icon name="sparkles" size={13} />{modelLabel}</span>
        <RunDuration createdAt={run.createdAt} updatedAt={run.updatedAt} active={active} t={t} />
      </div>

      <StageStepper run={run} selectedStageId={selectedStageId} needsClarification={needsClarification} onSelect={handleSelectStage} t={t} />
      <MobileStageSelect run={run} selectedStageId={selectedStageId} onSelect={handleSelectStage} t={t} />

      {run.status === 'waiting_approval' && currentDefinition ? (
        <ApprovalNotice run={run} currentDefinition={currentDefinition} currentOutput={currentOutput} selectedStageId={selectedStageId} basisVisible={isApprovalBasisVisible} onGoToActions={handleGoToActions} t={t} />
      ) : null}

      {run.status === 'waiting_approval' && run.clarifications.length ? (
        <ClarificationPanel key={`${run.id}:${run.currentStage}:${current?.visits ?? 0}`} items={run.clarifications} busy={busy} onSubmit={submitClarifications} t={t} />
      ) : null}

      <DeliverySummary run={run} onLocateGap={handleLocateGap} t={t} />

      <div ref={outputRef}>
        <OutputSection
          run={run}
          selectedStageId={selectedStageId}
          selectedAttempt={selectedAttempt}
          getHistoricalDiff={getHistoricalDiff}
          summaryExpanded={summaryExpanded}
          onSummaryToggle={() => setSummaryExpanded(value => !value)}
          onSelectAttempt={handleSelectAttempt}
          onBackToCurrent={handleBackToCurrent}
          t={t}
        />
      </div>

      <ApprovalHistory run={run} t={t} />

      {isolationBlocked(run) && run.isolationBlockedPaths ? (
        <IsolationNotice key={JSON.stringify([run.id, run.isolationBlockId, run.isolationBlockedPaths])} blockId={run.isolationBlockId} paths={run.isolationBlockedPaths} busy={busy} onSend={send} t={t} />
      ) : run.error ? <div role="alert" className="helios-notice" style={{ borderColor: tone(theme.error, 20), background: tone(theme.error, 7), color: theme.error }}><Icon name="alert" size={16} style={{ flexShrink: 0, marginTop: 2 }} /><span>{run.error}</span></div> : null}

      {!isolationBlocked(run) && (run.status === 'waiting_approval' || run.status === 'paused' || run.status === 'failed') ? (
        <div className="helios-feedback">
          <label htmlFor={feedbackId} style={{ fontSize: 12, fontWeight: 600, color: theme.secondary }}>
            {needsClarification ? t('card.feedback.requiredLabel') : run.status === 'failed' ? t('card.feedback.retryLabel') : run.status === 'waiting_approval' ? t('card.feedback.approvalLabel') : t('card.feedback.optionalLabel')}
          </label>
          <textarea
            ref={feedbackRef}
            id={feedbackId}
            value={feedback}
            disabled={busy}
            onChange={event => changeFeedback(event.currentTarget.value)}
            placeholder={needsClarification ? t('card.feedback.requiredPlaceholder') : run.status === 'waiting_approval' ? t('card.feedback.approvalPlaceholder') : run.status === 'failed' ? t('card.feedback.retryPlaceholder') : t('card.feedback.resumePlaceholder')}
            rows={2}
            style={{ width: '100%', resize: 'vertical', border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusMedium, padding: '10px 12px', font: 'inherit', fontSize: 13, lineHeight: 1.55, background: theme.input, color: theme.primary, transition: 'border-color .18s ease, box-shadow .18s ease' }}
          />
        </div>
      ) : null}

      <ActionBar
        run={run}
        busy={busy}
        feedback={feedback}
        confirmingCancel={confirmingCancel}
        approvalLabel={approvalLabel}
        requiresFeedback={needsClarification}
        approvalBasisVisible={isApprovalBasisVisible}
        onSend={command => void send(command)}
        onCancelRequest={handleCancelRequest}
        onCancelConfirm={handleCancelConfirm}
        onCancelDismiss={handleCancelDismiss}
        t={t}
      />
      {error ? <div role="alert" className="helios-notice" style={{ borderColor: tone(theme.error, 20), background: tone(theme.error, 7), color: theme.error }}><Icon name="alert" size={15} />{error}</div> : null}
      {notificationHint ? <div role="status" style={{ color: theme.tertiary, fontSize: 12, lineHeight: 1.5 }}>{notificationHint}</div> : null}
    </section>
  )
}
