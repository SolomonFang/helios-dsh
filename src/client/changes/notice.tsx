import type { RunSnapshot } from '../../domain.js'
import type { DeliveryDecision } from '../../integration-rules.js'
import type { HeliosTranslate } from '../copy.js'
import { Icon } from '../icons.js'
import { theme, tone } from '../theme.js'
import { buttonStyle } from '../ui.js'
import { noticeIcon, noticeTitleKeys, noticeTone, reasonText, type recoveryGuide, shortSourceBranch } from './shared.js'

type Recovery = NonNullable<ReturnType<typeof recoveryGuide>>

/** Abort only reverses recorded writes and unfinished Git operations. It is not
 * discard and it does not rewind source checkout selection or completed rebases. */
export function AbortImpact({ run, recovery, t }: { run: RunSnapshot; recovery: Recovery; t: HeliosTranslate }) {
  const points = run.integration?.resumePoints ?? []
  const sourceRecovery = points.some(point => point.action === 'merge') || (recovery.required && !recovery.rebase)
  const isolated = run.repositoryTargets.filter(target => target.isolated)
  return <span style={{ display: 'grid', gap: 6, overflowWrap: 'anywhere' }}>
    <strong>{t(sourceRecovery ? 'card.integration.abortSource' : recovery.rebase ? 'card.integration.abortWorktree' : 'card.integration.abortAttempt')}</strong>
    <span>{t('card.integration.abortKeep')}</span>
    <span role="list" aria-label={t('card.integration.abortTargets')} tabIndex={0} style={{ display: 'grid', gap: 4, maxHeight: '30dvh', overflowY: 'auto', color: theme.secondary }}>
      {isolated.map(target => {
        const point = points.find(item => item.sourcePath === target.sourcePath && item.action === 'merge')
        return <span role="listitem" key={target.sourcePath}>
          <bdi>{target.sourcePath}</bdi>{point?.branch && <> · <bdi>{shortSourceBranch(point.branch)}</bdi></>}
          <br /><code>{target.path}</code>
        </span>
      })}
    </span>
  </span>
}

export interface IntegrationNoticeProps {
  run: RunSnapshot
  decision: DeliveryDecision
  recovery: Recovery | undefined
  busy: boolean
  onFix: () => void
  onConfirm: (action: 'rebase' | 'merge' | 'abort' | 'revalidate') => void
  t: HeliosTranslate
}

export function IntegrationNotice({ run, decision, recovery, busy, onFix, onConfirm, t }: IntegrationNoticeProps) {
  const integration = run.integration
  const { notice: kind, actions } = decision
  if (!integration || kind === 'none' || kind === 'succeeded') return null
  const color = noticeTone(kind)
  const title = kind === 'inProgress'
    ? integration.status === 'fixing' ? t('card.integration.progress.fix') : integration.status === 'merging' ? t('card.integration.progress.merge') : t('card.integration.progress.rebase')
    : recovery?.required ? t('card.integration.notice.recoveryRequired') : t(noticeTitleKeys[kind])
  const lastFix = integration.fixAttempts.at(-1)
  const { next, abort } = recovery ?? {}
  const guidance = kind === 'queued' ? t('card.integration.notice.queuedGuide')
    : kind === 'integrated' ? t('card.integration.notice.integratedGuide')
    : recovery?.required ? t(recovery.rebase ? 'card.integration.recoverRebase' : 'card.integration.reason.recoveryRequired')
    : recovery?.conflict ? t('card.integration.conflictGuide')
      : next === 'revalidate' ? reasonText(t, actions.merge)
        : next === 'rebase' ? t('card.integration.retryRebaseGuide')
          : next === 'merge' ? t('card.integration.retryApplyGuide')
            : kind === 'aborted' ? t('card.integration.afterAbort') : undefined
  const retryLabel = next === 'rebase' ? 'card.integration.retryRebase' : next === 'merge' ? 'card.integration.retryMerge'
    : actions.merge.reason === 'reapprovalRequired' ? 'card.integration.revalidate' : 'card.integration.retryChecks'
  const rollback = integration.rollback
  const incomplete = rollback && (!rollback.complete || rollback.errors.length > 0)
  return (
    <div
      className="helios-integration-notice"
      data-kind={kind}
      role={recovery ? 'alert' : 'status'}
      style={{ borderColor: tone(color, 24), background: tone(color, 6), gridTemplateColumns: 'minmax(0, 1fr)', overflowWrap: 'anywhere', lineHeight: 1.6, fontSize: 13 }}
    >
      <div className="helios-icon-label" style={{ color, fontWeight: 650 }}>
        {kind === 'inProgress' ? <span className="helios-spinner" /> : <Icon name={noticeIcon(kind)} size={16} />}
        {title}
      </div>
      {guidance && <div>{guidance}</div>}
      {rollback && (incomplete || rollback.attempted || integration.stage === 'precheck') && (
        <div style={{ color: incomplete ? theme.error : theme.secondary }}>
          {t(incomplete ? 'card.integration.rollbackIncomplete' : rollback.attempted ? 'card.integration.rollbackComplete' : 'card.integration.precheckOnly')}
        </div>
      )}
      {integration.message && <div style={{ fontSize: 12, whiteSpace: 'pre-wrap', maxHeight: '8em', overflow: 'auto' }} tabIndex={0}>{integration.message}</div>}
      {!!integration.conflicts.length && (
        <div className="helios-integration-conflicts">
          <strong>{t('card.integration.conflicts')}</strong>
          <ul style={{ maxHeight: '10em', overflowY: 'auto' }} tabIndex={0}>
            {integration.conflicts.map(conflict => (
              <li key={`${conflict.sourcePath}-${conflict.path}`}><code>{conflict.path}</code>{' '}<span style={{ color: theme.tertiary }}>{conflict.sourcePath}</span></li>
            ))}
          </ul>
        </div>
      )}
      {lastFix && recovery?.conflict && <div className="helios-changes-summary">
        {t('card.integration.fixAttempt', { attempt: integration.fixAttempts.length })}
        {lastFix.error ? ` · ${lastFix.error}` : ''}
      </div>}
      {recovery?.conflict && !actions.fix.enabled && <div>{reasonText(t, actions.fix)}</div>}
      {!!rollback?.errors.length && <details className="helios-details">
        <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('card.integration.rollbackErrors', { count: rollback.errors.length })}</summary>
        <ul className="helios-preflight-warnings" style={{ maxHeight: '25dvh', overflowY: 'auto' }} tabIndex={0}>
          {rollback.errors.map((error, index) => <li key={index}>{error}</li>)}
        </ul>
      </details>}
      {integration.rawOutput && <details className="helios-details">
        <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('card.integration.rawOutput')}</summary>
        <div className="helios-details-body helios-integration-raw"><pre tabIndex={0}>{integration.rawOutput}</pre></div>
      </details>}
      {(next || abort) && <div className="helios-changes-actions">
        {next === 'fix' ? <button type="button" style={buttonStyle('primary', busy || !run.deliveryToken)} disabled={busy || !run.deliveryToken} onClick={onFix}>
          <Icon name="sparkles" size={14} />{t('card.integration.aiFix')}
        </button> : next ? <button type="button" style={buttonStyle('primary', busy || !run.deliveryToken)} disabled={busy || !run.deliveryToken} onClick={() => onConfirm(next)}>
          <Icon name="refresh" size={14} />{t(retryLabel)}
        </button> : null}
        {abort && <button type="button" style={buttonStyle(next ? 'secondary' : 'primary', busy || !run.deliveryToken)} disabled={busy || !run.deliveryToken} onClick={() => onConfirm('abort')}>
          <Icon name={recovery?.required ? 'refresh' : 'x'} size={14} />{t(abort)}
        </button>}
      </div>}
    </div>
  )
}
