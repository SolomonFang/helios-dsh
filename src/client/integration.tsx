import { useContext, useEffect, useState } from 'react'
import type { ChangeFile, RunSnapshot } from '../domain.js'
import {
  abortAvailability,
  changesVisibility,
  discardAvailability,
  fixAvailability,
  integrationNoticeKind,
  mergeAvailability,
  rebaseAvailability,
  type Availability,
  type IntegrationBlockReason,
  type IntegrationNoticeKind,
} from '../integration-rules.js'
import type { HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'
import type { CardKey } from './locales/card.js'
import { buttonStyle } from './ui.js'
import { theme, tone } from './theme.js'
import { InlineConfirmation } from './confirmation.js'
import { DiffDrawer, type HistoricalDiffReader } from './diff-drawer.js'

import { SidebarDiff, AfterSidebarOpen } from './sidebar-diff.js'

const GROUP_LIMIT = 8

const reasonKeys: Record<IntegrationBlockReason, CardKey> = {
  runNotCompleted: 'card.integration.reason.runNotCompleted',
  deliveryApplied: 'card.integration.reason.deliveryApplied',
  deliveryDiscarded: 'card.integration.reason.deliveryDiscarded',
  deliveryNotPending: 'card.integration.reason.deliveryNotPending',
  noIsolation: 'card.integration.reason.noIsolation',
  operationInProgress: 'card.integration.reason.operationInProgress',
  recoveryRequired: 'card.integration.reason.recoveryRequired',
  resolveConflictFirst: 'card.integration.reason.resolveConflictFirst',
  reapprovalRequired: 'card.integration.reason.reapprovalRequired',
  noActiveOperation: 'card.integration.reason.noActiveOperation',
  fixLimitReached: 'card.integration.reason.fixLimitReached',
}

const changeTypeKeys: Record<ChangeFile['changeType'], CardKey> = {
  added: 'card.changes.type.added',
  modified: 'card.changes.type.modified',
  deleted: 'card.changes.type.deleted',
  renamed: 'card.changes.type.renamed',
}

const noticeTitleKeys: Record<Exclude<IntegrationNoticeKind, 'none' | 'inProgress'>, CardKey> = {
  rebaseConflict: 'card.integration.notice.rebaseConflict',
  rebaseFailed: 'card.integration.notice.rebaseFailed',
  mergeFailed: 'card.integration.notice.mergeFailed',
  fixFailed: 'card.integration.notice.fixFailed',
  succeeded: 'card.integration.notice.succeeded',
  aborted: 'card.integration.notice.aborted',
}

function reasonText(t: HeliosTranslate, availability: Availability): string | undefined {
  return availability.reason ? t(reasonKeys[availability.reason]) : undefined
}

function noticeTone(kind: IntegrationNoticeKind): string {
  if (kind === 'mergeFailed' || kind === 'rebaseFailed' || kind === 'fixFailed') return theme.error
  if (kind === 'succeeded') return theme.success
  if (kind === 'inProgress') return theme.business
  return theme.warning
}

function noticeIcon(kind: IntegrationNoticeKind): 'check' | 'alert' | 'sparkles' | 'refresh' {
  if (kind === 'succeeded') return 'check'
  if (kind === 'inProgress') return 'sparkles'
  if (kind === 'aborted') return 'refresh'
  return 'alert'
}

interface ChangeGroupsProps {
  getHistoricalDiff?: HistoricalDiffReader | undefined
  run: RunSnapshot
  expanded: ReadonlySet<string>
  onToggle: (sourcePath: string) => void
  t: HeliosTranslate
}

function ChangeGroups({ run, expanded, onToggle, getHistoricalDiff, t }: ChangeGroupsProps) {
  const openSidebar = useContext(SidebarDiff)
  const afterOpen = useContext(AfterSidebarOpen)
  const [selected, select] = useState<{ sourcePath: string; path: string; trigger: HTMLButtonElement } | null>(null)
  const changes = run.changes
  const file = selected && changes?.sets.find(set => set.sourcePath === selected.sourcePath)?.files.find(item => item.path === selected.path)
  if (!changes || !changes.sets.length) {
    return <div className="helios-changes-empty" role="status">{t('card.changes.empty')}</div>
  }
  return (
    <div className="helios-change-groups">
      {changes.sets.map(set => {
        const open = expanded.has(set.sourcePath)
        const files = open ? set.files : set.files.slice(0, GROUP_LIMIT)
        return (
          <div className="helios-change-group" key={set.sourcePath}>
            <div className="helios-change-group-head">
              <div style={{ minWidth: 0 }}>
                <strong>{set.sourcePath}</strong>
                {set.isolated ? <div className="helios-path">{t('card.changes.worktree', { path: set.path })}</div> : null}
                <div className="helios-changes-summary">
                  {t('card.changes.summary', { files: set.fileCount, additions: set.additions, deletions: set.deletions })}
                  {' · '}
                  {t('card.changes.base', { base: set.base === 'HEAD' ? 'HEAD' : set.base.slice(0, 12) })}
                </div>
                {!set.isolated ? <div className="helios-changes-summary">{t('card.changes.nonIsolated')}</div> : null}
              </div>
            </div>
            {set.error ? <div role="alert" className="helios-repository-warning">{t('card.changes.error', { message: set.error })}</div> : null}
            {set.files.length ? (
              <>
                <ul className="helios-change-list">
                  {files.map(file => (
                    <li key={file.path}>
                      <button type="button" className="helios-change-item" aria-haspopup="dialog"
                        title={t('card.diff.title', { path: file.path })}
                        onClick={event => {
                           if (openSidebar(run, set.sourcePath, file)) afterOpen()
                           else select({ sourcePath: set.sourcePath, path: file.path, trigger: event.currentTarget })
                         }}>
                        <span className="helios-change-path">{file.fromPath ? <><del>{file.fromPath}</del> → {file.path}</> : file.path}</span>
                        <span className="helios-change-badge" data-type={file.changeType}>{t(changeTypeKeys[file.changeType])}</span>
                        <span className="helios-diff-stat">
                          {file.binary
                            ? t('card.changes.binary')
                            : <><span data-kind="add">{t('card.changes.additions', { count: file.additions ?? 0 })}</span>{' '}<span data-kind="del">{t('card.changes.deletions', { count: file.deletions ?? 0 })}</span></>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {set.files.length > GROUP_LIMIT ? (
                  <button className="helios-link-button" type="button" aria-expanded={open} onClick={() => onToggle(set.sourcePath)}>
                    {open ? t('card.changes.less') : t('card.changes.more', { count: set.files.length })}
                  </button>
                ) : null}
              </>
            ) : set.error ? null : <div className="helios-changes-empty">{t('card.changes.emptyRepository')}</div>}
            {set.truncated ? <div className="helios-changes-summary">{t('card.changes.truncated')}</div> : null}
            {set.warnings.length ? (
              <ul className="helios-preflight-warnings">
                {set.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}
              </ul>
            ) : null}
          </div>
        )
      })}
      {selected && file && <DiffDrawer file={file} sourcePath={selected.sourcePath} trigger={selected.trigger} getHistoricalDiff={getHistoricalDiff} onClose={() => select(null)} t={t} />}
      {changes.warnings.length ? (
        <ul className="helios-preflight-warnings">
          {changes.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}
        </ul>
      ) : null}
    </div>
  )
}

interface IntegrationNoticeProps {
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

function IntegrationNotice({ run, kind, fix, abort, rebase, merge, busy, onSend, t }: IntegrationNoticeProps) {
  const integration = run.integration
  if (!integration) return null
  const color = noticeTone(kind)
  const title = kind === 'inProgress'
    ? integration.status === 'fixing' ? t('card.integration.progress.fix') : integration.status === 'merging' ? t('card.integration.progress.merge') : t('card.integration.progress.rebase')
    : t(noticeTitleKeys[kind])
  const lastFix = integration.fixAttempts.at(-1)
  return (
    <div
      className="helios-integration-notice"
      data-kind={kind}
      role={kind === 'inProgress' ? 'status' : 'alert'}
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

export interface DeliveryIntegrationProps {
  getHistoricalDiff?: HistoricalDiffReader | undefined
  run: RunSnapshot
  busy: boolean
  onSend: (command: string) => void
  t: HeliosTranslate
}

/**
 * Changed-file list plus the rebase/merge/discard entry points. Every write is
 * still executed by the host through a `/helios` command; this block only
 * decides what may be offered and renders the structured state.
 */
export function DeliveryIntegration({ run, busy, onSend, getHistoricalDiff, t }: DeliveryIntegrationProps) {
  const visibility = changesVisibility(run)
  const [confirm, setConfirm] = useState<'rebase' | 'merge' | 'discard' | null>(null)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    setConfirm(null)
    setExpanded(new Set())
  }, [run.id])
  useEffect(() => {
    setConfirm(null)
  }, [run.integration?.status, run.deliveryState])

  if (!visibility.visible) return null

  const checkpointed = run.repositoryTargets.some(target => target.checkpointed)
  const rebase = rebaseAvailability(run)
  const merge = mergeAvailability(run)
  const discard = discardAvailability(run)
  const fix = fixAvailability(run)
  const abort = abortAvailability(run)
  const notice = integrationNoticeKind(run)
  const status = run.integration?.status
  const progress = status === 'rebasing' || status === 'merging' || status === 'fixing'
  const hideActions = visibility.mode === 'preview' || visibility.mode === 'discarded' || run.deliveryState === 'applied'
  const reasons = [...new Set([rebase.reason, merge.reason, discard.reason].filter((reason): reason is IntegrationBlockReason => Boolean(reason)))]
  const toggleGroup = (sourcePath: string) => {
    setExpanded(current => {
      const next = new Set(current)
      if (next.has(sourcePath)) next.delete(sourcePath)
      else next.add(sourcePath)
      return next
    })
  }
  const confirmExplain = confirm === 'rebase'
    ? t('card.integration.rebaseExplain')
    : confirm === 'merge' ? t(checkpointed ? 'card.integration.fastForwardExplain' : 'card.integration.mergeExplain') : t('card.integration.discardExplain')
  const confirmConfirm = confirm === 'rebase'
    ? t('card.integration.rebaseConfirm')
    : confirm === 'merge' ? t('card.integration.mergeConfirm') : t('card.integration.discardConfirm')
  const confirmDialog = confirm === 'rebase'
    ? t('card.integration.rebaseDialog')
    : confirm === 'merge' ? t('card.integration.mergeDialog') : t('card.integration.discardDialog')

  return (
    <section className="helios-changes" aria-label={t('card.changes.aria')} aria-busy={busy || progress}>
      <div className="helios-changes-header">
        <div className="helios-changes-title">
          <span style={{ display: 'grid', placeItems: 'center', width: 28, height: 28, flexShrink: 0, borderRadius: theme.radiusSmall, background: tone(theme.business, 9), color: theme.business }}><Icon name="file" size={15} /></span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 650, lineHeight: '19px' }}>{t('card.changes.title')}</div>
            {run.changes ? (
              <div className="helios-changes-summary">
                {t('card.changes.summary', { files: run.changes.totalFiles, additions: run.changes.totalAdditions, deletions: run.changes.totalDeletions })}
                {run.changes.preview ? ` · ${t('card.changes.preview')}` : ''}
              </div>
            ) : null}
          </div>
        </div>
        {!hideActions ? (
          <div className="helios-changes-actions">
            <button
              type="button"
              style={buttonStyle('primary', busy || !merge.enabled)}
              disabled={busy || !merge.enabled}
              title={reasonText(t, merge)}
              onClick={() => setConfirm('merge')}
            ><Icon name="check" size={14} />{t(checkpointed ? 'card.integration.fastForward' : 'card.integration.merge')}</button>
            {!checkpointed && <button
              type="button"
              style={buttonStyle('secondary', busy || !rebase.enabled)}
              disabled={busy || !rebase.enabled}
              title={reasonText(t, rebase) ?? t('card.integration.rebaseHint')}
              onClick={() => setConfirm('rebase')}
            ><Icon name="refresh" size={14} />{t('card.integration.rebase')}</button>}
            <button
              type="button"
              style={buttonStyle('danger', busy || !discard.enabled)}
              disabled={busy || !discard.enabled}
              title={reasonText(t, discard)}
              onClick={() => setConfirm('discard')}
            ><Icon name="x" size={14} />{t('card.integration.discard')}</button>
          </div>
        ) : null}
      </div>

      {!hideActions && checkpointed && <div className="helios-changes-summary">{t('card.integration.newBaseline')}</div>}
      {!hideActions && reasons.length ? (
        <div className="helios-changes-summary" role="status">{reasons.map(reason => t(reasonKeys[reason])).join(' ')}</div>
      ) : null}

      {confirm ? (
        <InlineConfirmation
          label={confirmDialog}
          description={confirmExplain}
          confirmLabel={confirmConfirm}
          dismissLabel={t('card.cancel.dismiss')}
          kind={confirm === 'discard' ? 'danger' : confirm === 'merge' ? 'primary' : 'secondary'}
          busy={busy}
          onConfirm={() => {
            const action = confirm
            setConfirm(null)
            if (action) onSend(`/helios ${action}`)
          }}
          onDismiss={() => setConfirm(null)}
        />
      ) : null}

      {visibility.mode === 'discarded'
        ? <div className="helios-changes-empty" role="status">{t('card.changes.emptyDiscarded')}</div>
        : <ChangeGroups key={run.id} getHistoricalDiff={getHistoricalDiff} run={run} expanded={expanded} onToggle={toggleGroup} t={t} />}

      {visibility.mode === 'preview' ? <div className="helios-changes-summary" role="status">{t('card.changes.preview')}</div> : null}

      {notice !== 'none' ? (
        <IntegrationNotice run={run} kind={notice} fix={fix} abort={abort} rebase={rebase} merge={merge} busy={busy} onSend={onSend} t={t} />
      ) : null}
    </section>
  )
}
