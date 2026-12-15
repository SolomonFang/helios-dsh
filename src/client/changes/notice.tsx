import type { RunSnapshot } from '../../domain.js'
import type { Availability, IntegrationNoticeKind } from '../../integration-rules.js'
import type { HeliosTranslate } from '../copy.js'
import { Icon } from '../icons.js'
import { theme, tone } from '../theme.js'
import { buttonStyle } from '../ui.js'
import { noticeIcon, noticeTitleKeys, noticeTone, reasonText } from './shared.js'

export interface IntegrationNoticeProps {
  run: RunSnapshot
  kind: Exclude<IntegrationNoticeKind, 'none'>
  fix: Availability
  abort: Availability
  rebase: Availability
  merge: Availability
  busy: boolean
  onSend: (command: string) => void
  t: HeliosTranslate
}

export function IntegrationNotice({ run, kind, fix, abort, rebase, merge, busy, onSend, t }: IntegrationNoticeProps) {
  const integration = run.integration
  // A completed integration is represented by the header status chip; a
  // full-width success panel only repeats the run status.
  if (!integration || kind === 'succeeded') return null
  const color = noticeTone(kind)
  const title = kind === 'inProgress'
    ? integration.status === 'fixing' ? t('card.integration.progress.fix') : integration.status === 'merging' ? t('card.integration.progress.merge') : t('card.integration.progress.rebase')
    : t(noticeTitleKeys[kind])
  const lastFix = integration.fixAttempts.at(-1)
  return (
    <div
      className="helios-integration-notice"
      data-kind={kind}
      role={kind === 'inProgress' || kind === 'aborted' ? 'status' : 'alert'}
      style={{ borderColor: tone(color, 24), background: tone(color, 6) }}
    >
      <div className="helios-icon-label" style={{ color, fontWeight: 650 }}>
        {kind === 'inProgress' ? <span className="helios-spinner" /> : <Icon name={noticeIcon(kind)} size={16} />}
        {title}
      </div>
      {integration.message ? <div style={{ fontSize: 12, lineHeight: 1.65, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{integration.message}</div> : null}
      {integration.conflicts.length ? (
        <div className="helios-integration-conflicts">
          <strong>{t('card.integration.conflicts')}</strong>
          <ul>
            {integration.conflicts.map(conflict => (
              <li key={`${conflict.sourcePath}-${conflict.path}`}><code>{conflict.path}</code>{' '}<span style={{ color: theme.tertiary }}>{conflict.sourcePath}</span></li>
            ))}
          </ul>
        </div>
      ) : null}
      {integration.fixAttempts.length ? (
        <div className="helios-changes-summary">
          {t('card.integration.fixAttempt', { attempt: integration.fixAttempts.length })}
          {lastFix?.error ? ` · ${lastFix.error}` : ''}
        </div>
      ) : null}
      {integration.rollback?.attempted ? (
        <div className="helios-changes-summary">
          {integration.rollback.complete ? t('card.integration.rollbackComplete') : t('card.integration.rollbackIncomplete')}
          {integration.rollback.errors.length ? (
            <ul className="helios-preflight-warnings">
              {integration.rollback.errors.map((error, index) => <li key={`${index}-${error}`}>{error}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
      {integration.rawOutput ? (
        <details className="helios-details">
          <summary><Icon className="helios-chevron" name="chevron" size={12} />{t('card.integration.rawOutput')}</summary>
          <div className="helios-details-body helios-integration-raw">
            <pre tabIndex={0}>{integration.rawOutput}</pre>
          </div>
        </details>
      ) : null}
      {kind === 'rebaseConflict' || kind === 'fixFailed' ? (
        <div className="helios-changes-actions">
          <button
            type="button"
            style={buttonStyle('primary', busy || !fix.enabled)}
            disabled={busy || !fix.enabled}
            title={reasonText(t, fix)}
            onClick={() => onSend('/helios fix')}
          ><Icon name="sparkles" size={14} />{t('card.integration.aiFix')}</button>
          <button
            type="button"
            style={buttonStyle('secondary', busy || !abort.enabled)}
            disabled={busy || !abort.enabled}
            title={reasonText(t, abort)}
            onClick={() => onSend('/helios abort')}
          ><Icon name="x" size={14} />{t('card.integration.cancelEdit')}</button>
          {!fix.enabled && fix.reason ? <span className="helios-changes-summary">{reasonText(t, fix)}</span> : null}
        </div>
      ) : null}
      {kind === 'rebaseFailed' ? (
        <>
          <div className="helios-changes-summary">{t('card.integration.rebaseNoAiFix')}</div>
          <div className="helios-changes-actions">
            <button
              type="button"
              style={buttonStyle('primary', busy || !rebase.enabled)}
              disabled={busy || !rebase.enabled}
              title={reasonText(t, rebase)}
              onClick={() => onSend('/helios rebase')}
            ><Icon name="refresh" size={14} />{t('card.integration.retryRebase')}</button>
            <button
              type="button"
              style={buttonStyle('secondary', busy || !abort.enabled)}
              disabled={busy || !abort.enabled}
              title={reasonText(t, abort)}
              onClick={() => onSend('/helios abort')}
            ><Icon name="x" size={14} />{t('card.integration.cancelEdit')}</button>
            {abort.reason ? <span className="helios-changes-summary">{reasonText(t, abort)}</span> : null}
          </div>
        </>
      ) : null}
      {kind === 'mergeFailed' ? (
        <>
          <div className="helios-changes-summary">{t('card.integration.mergeNoAiFix')}</div>
          <div className="helios-changes-actions">
            <button
              type="button"
              style={buttonStyle('primary', busy || !merge.enabled)}
              disabled={busy || !merge.enabled}
              title={reasonText(t, merge)}
              onClick={() => onSend('/helios merge')}
            ><Icon name="refresh" size={14} />{t('card.integration.retryMerge')}</button>
            <button
              type="button"
              style={buttonStyle('secondary', busy || !abort.enabled)}
              disabled={busy || !abort.enabled}
              title={reasonText(t, abort)}
              onClick={() => onSend('/helios abort')}
            ><Icon name="x" size={14} />{t('card.integration.cancelEdit')}</button>
            {abort.reason ? <span className="helios-changes-summary">{reasonText(t, abort)}</span> : null}
          </div>
        </>
      ) : null}
    </div>
  )
}
