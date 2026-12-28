import type { RefObject } from 'react'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RunSnapshot, StageExecution } from '../domain.js'
import { stageRecovery, type StageRecovery } from '../stage-recovery.js'
import type { HeliosTranslate } from './copy.js'
import { stageLabel } from './copy.js'
import { Icon } from './icons.js'
import { theme, tone } from './theme.js'
import { MarkdownArtifact } from './markdown.js'
import { clarificationItems } from './run-card-attention.js'
import { ArtifactOpenButton } from './artifact-open.js'

function ReuseFacts({ execution, showRepositories = true, t }: { execution: StageExecution; showRepositories?: boolean; t: HeliosTranslate }) {
  const repositories = execution.repositoryExecutions
  const batches = execution.batches ?? []
  if ((!showRepositories || !repositories.length) && !batches.length) return null
  return <div style={{ display: 'grid', gap: 7 }}>
    {showRepositories && repositories.length ? <>
      <strong>{t('recovery.targets')}</strong>
      <ul style={{ margin: 0, paddingInlineStart: 20, display: 'grid', gap: 5 }}>
        {repositories.map(repository => <li key={repository.sourcePath}>
          <code>{repository.sourcePath}</code>{' · '}<code>{repository.path}</code>
          <div style={{ color: theme.secondary }}>{repository.reusedFromAttempt
            ? t('recovery.reusedShort') : t('recovery.reuseRevision')}</div>
        </li>)}
      </ul>
      <span style={{ color: theme.secondary }}>{t('recovery.reused')}</span>
    </> : null}
    {batches.length ? <>
      <strong>{t('recovery.batches')}</strong>
      <ul style={{ margin: 0, paddingInlineStart: 20, maxHeight: '16em', overflowY: 'auto' }} tabIndex={0}>
        {batches.map(batch => <li key={`${batch.index}:${batch.repository ?? ''}`}>
          <code>#{batch.index}{batch.repository ? ` · ${batch.repository}` : ''}</code>{' · '}{batch.taskIds.join(', ') || '—'}
          {batch.status === 'reused' ? ` · ${t('recovery.reusedShort')}` : ''}
        </li>)}
      </ul>
      <span style={{ color: theme.secondary }}>{t('recovery.reuseConditional')}</span>
    </> : null}
  </div>
}

/** The question and the recovery action live before historical artifacts. The
 * raw diagnostic stays inspectable without turning it into an executable tool. */
export function StageRecoveryPanel({ run, onInspectStage, panelRef, initialFocus = false, renderFactorySlot, t }: {
  run: RunSnapshot
  onInspectStage: () => void
  panelRef?: RefObject<HTMLElement | null>
  initialFocus?: boolean
  renderFactorySlot?: RenderFactorySlot | undefined
  t: HeliosTranslate
}) {
  const recovery = stageRecovery(run)
  if (!recovery) return null
  const { kind, latest } = recovery
  const id = run.currentStage
  const direct = run.repositoryTargets.some(target => target.path === target.sourcePath || !target.isolated)
  const blocked = kind === 'limit' || kind === 'cycle' || kind === 'discarded'
  const location = kind === 'discarded' ? undefined : !run.repositoryTargets.length ? t('recovery.location.none') : t(direct ? 'recovery.location.original' : 'recovery.location.isolated')
  const question = kind === 'questions' || kind === 'target'
    ? run.stages[id]!.history.findLast(item => item.output)?.output?.artifact : undefined
  const questionExecution = question ? run.stages[id]!.history.findLast(item => item.output) : undefined
  const questions = question ? clarificationItems(questionExecution?.output?.summary ?? '', run.feedback ?? question) : []
  const error = run.error && kind !== 'baseline' && kind !== 'isolation' ? run.error : undefined
  const errorReason = error?.replace(/\s+/g, ' ').trim()
  const errorSummary = errorReason && errorReason.length > 360 ? `${errorReason.slice(0, 359).trimEnd()}…` : errorReason
  const hasReuseFacts = Boolean(latest && !blocked && (latest.repositoryExecutions.length || latest.batches?.length))
  const hasExecutionContext = Boolean(location && run.repositoryTargets.length) || hasReuseFacts
  return <section ref={panelRef} tabIndex={-1} data-helios-initial-focus={initialFocus || undefined} aria-label={t(`recovery.${kind}.title`)} className="helios-notice" style={{
    display: 'grid', gap: 10, borderColor: tone(blocked ? theme.error : theme.warning, 24),
    background: tone(blocked ? theme.error : theme.warning, 5), overflowWrap: 'anywhere', lineHeight: 1.6,
  }}>
    <strong role={run.status === 'failed' ? 'alert' : 'status'} className="helios-icon-label" style={{ color: blocked ? theme.error : theme.warning }}>
      <Icon name={blocked ? 'alert' : 'refresh'} size={16} />
      {t(`recovery.${kind}.title`)}
    </strong>
    <span>{t(`recovery.${kind}.body`, { count: 100, target: targetLabel(recovery, run, t) })}</span>
    {error ? <div className="helios-recovery-error-summary">
      <strong>{t('recovery.failureReason')}</strong>
      <span>{errorSummary}</span>
      <details className="helios-details">
        <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('recovery.diagnostics')}</summary>
        <div className="helios-details-body" style={{ display: 'grid', gap: 7 }}>
          <span style={{ color: theme.secondary }}>{t('recovery.diagnosticsHint')}</span>
          <pre tabIndex={0} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '18em', overflowY: 'auto', margin: 0 }}>{error}</pre>
        </div>
      </details>
    </div> : null}
    {question ? <div style={{ padding: '10px 12px', borderRadius: theme.radiusMedium, background: theme.input }}>
      <strong>{t('recovery.questionsLabel')}</strong>
      {questions.length ? <ol className="helios-recovery-question-list">
        {questions.map(item => <li key={item}>{item}</li>)}
      </ol> : null}
      {questionExecution ? <ArtifactOpenButton run={run} stageId={id} attempt={questionExecution.attempt} label={t('card.attention.openNote')} t={t} /> : null}
      <details className="helios-details helios-recovery-preview">
        <summary>{t('card.output.previewArtifact')}</summary>
        <MarkdownArtifact text={question} ariaLabel={t('recovery.questionsLabel')} renderFactorySlot={renderFactorySlot} />
      </details>
    </div> : null}
    <span style={{ color: theme.secondary }}>{stageLabel(t, id)}{' · '}{latest ? t('recovery.attempt', { attempt: latest.attempt }) : t('recovery.noAttempt')}</span>
    {location ? <span>{location}</span> : null}
    <button type="button" className="helios-link-button" style={{ justifySelf: 'start' }} onClick={onInspectStage}>{t('recovery.inspectEvidence')}</button>
    {hasExecutionContext ? <details className="helios-details helios-recovery-context">
      <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('recovery.executionContext')}</summary>
      <div className="helios-details-body" style={{ display: 'grid', gap: 9 }}>
        {location && run.repositoryTargets.length ? <ul style={{ margin: 0, paddingInlineStart: 20, maxHeight: '14em', overflowY: 'auto' }} tabIndex={0}>
          {run.repositoryTargets.map(target => <li key={target.sourcePath}><code>{target.sourcePath}</code><br /><span style={{ color: theme.secondary }}>{target.path}</span></li>)}
        </ul> : null}
        <span style={{ color: theme.secondary }}>{t('recovery.preserved')}</span>
        {latest && !blocked ? <ReuseFacts execution={latest} showRepositories={!run.repositoryTargets.length} t={t} /> : null}
        {run.repositoryTargets.length && latest?.repositoryExecutions.length ? <span style={{ color: theme.secondary }}>{t('recovery.reused')}</span> : null}
      </div>
    </details> : <span style={{ color: theme.secondary }}>{t('recovery.preserved')}</span>}
    {recovery.testing && !recovery.skipTarget && kind !== 'discarded' ? <span style={{ color: theme.secondary }}>{t('recovery.skip.unavailable')}</span> : null}
    {recovery.skipTarget ? <span style={{ color: theme.warning }}>{t('recovery.skip.body', { target: targetLabel(recovery, run, t) })}</span> : null}
    {blocked ? <span role="status">{t('recovery.manualNotice')}</span> : null}
  </section>
}

function targetLabel(recovery: StageRecovery, run: RunSnapshot, t: HeliosTranslate): string {
  const target = recovery.skipTarget ?? '@complete'
  return target.startsWith('@') ? target === '@complete' ? t('status.completed') : target : stageLabel(t, target)
}
