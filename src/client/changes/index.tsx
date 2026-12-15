import { useEffect, useId, useState } from 'react'
import type { RunSnapshot } from '../../domain.js'
import {
  abortAvailability,
  changesVisibility,
  discardAvailability,
  fixAvailability,
  hasPendingRevalidation,
  integrationNoticeKind,
  mergeAvailability,
  rebaseAvailability,
  revalidateAvailability,
  type IntegrationBlockReason,
} from '../../integration-rules.js'
import type { HeliosTranslate } from '../copy.js'
import { InlineConfirmation } from '../confirmation.js'
import { Icon } from '../icons.js'
import { theme, tone } from '../theme.js'
import { buttonStyle } from '../ui.js'
import { ChangeGroups } from './change-groups.js'
import { IntegrationNotice } from './notice.js'
import { changeStatus, reasonKeys, reasonText, shortSourceBranch } from './shared.js'

export interface DeliveryIntegrationProps {
  getHistoricalDiff?: ((sourcePath: string, path: string) => Promise<string>) | undefined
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
  const [confirm, setConfirm] = useState<'rebase' | 'merge' | 'discard' | 'revalidate' | null>(null)
  const [branchChoice, setBranchChoice] = useState<Record<string, string>>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [sectionOpen, setSectionOpen] = useState(() => run.deliveryState !== 'applied' && run.deliveryState !== 'discarded')
  const bodyId = useId()

  useEffect(() => {
    setConfirm(null)
    setBranchChoice({})
    setExpanded(new Set())
  }, [run.id])
  useEffect(() => {
    setConfirm(null)
    setBranchChoice({})
  }, [run.integration?.status, run.deliveryState])
  useEffect(() => {
    setSectionOpen(run.deliveryState !== 'applied' && run.deliveryState !== 'discarded')
  }, [run.id, run.deliveryState])

  if (!visibility.visible) return null

  const checkpointed = run.repositoryTargets.some(target => target.checkpointed)
  const rebase = rebaseAvailability(run)
  const merge = mergeAvailability(run)
  const discard = discardAvailability(run)
  const fix = fixAvailability(run)
  const abort = abortAvailability(run)
  const revalidate = revalidateAvailability(run)
  const pendingRevalidation = hasPendingRevalidation(run)
  const notice = integrationNoticeKind(run)
  const status = changeStatus(run, t)
  const integrationStatus = run.integration?.status
  const progress = integrationStatus === 'rebasing' || integrationStatus === 'merging' || integrationStatus === 'fixing'
  const hideActions = visibility.mode === 'preview' || visibility.mode === 'discarded' || run.deliveryState === 'applied'
  const branchChoices = (run.repositoryTargets ?? []).filter(target => target.isolated).map(target => {
    const current = shortSourceBranch(target.sourceBranch)
    const value = branchChoice[target.sourcePath] ?? current
    const branches = target.sourceBranches ?? []
    return { target, value, options: value && !branches.includes(value) ? [value, ...branches] : branches }
  })
  const branchSelection = branchChoices
    .map(({ target, value }) => `${target.sourcePath} → ${value || t('card.integration.rebaseKeepHead')}`)
    .join('; ')
  const reasonTexts = [...new Set([rebase.reason, merge.reason, discard.reason]
    .filter((reason): reason is IntegrationBlockReason => Boolean(reason)))]
    .map(reason => t(reasonKeys[reason]))
  const toggleGroup = (sourcePath: string) => {
    setExpanded(current => {
      const next = new Set(current)
      if (next.has(sourcePath)) next.delete(sourcePath)
      else next.add(sourcePath)
      return next
    })
  }
  const confirmExplain = confirm === 'rebase'
    ? [t('card.integration.rebaseExplain'), branchChoices.length ? branchSelection : ''].filter(Boolean).join(' ')
    : confirm === 'merge' ? t(checkpointed ? 'card.integration.fastForwardExplain' : 'card.integration.mergeExplain')
      : confirm === 'revalidate' ? t('card.integration.revalidateExplain')
        : t('card.integration.discardExplain')
  const confirmConfirm = confirm === 'rebase'
    ? t('card.integration.rebaseConfirm')
    : confirm === 'merge' ? t('card.integration.mergeConfirm')
      : confirm === 'revalidate' ? t('card.integration.revalidateConfirm')
        : t('card.integration.discardConfirm')
  const confirmDialog = confirm === 'rebase'
    ? t('card.integration.rebaseDialog')
    : confirm === 'merge' ? t('card.integration.mergeDialog')
      : confirm === 'revalidate' ? t('card.integration.revalidateDialog')
        : t('card.integration.discardDialog')
  const branchControlsDisabled = busy || progress || run.status !== 'completed' || run.deliveryState !== 'pending'

  return (
    <section className="helios-changes" aria-label={t('card.changes.aria')} aria-busy={busy || progress}>
      <div className="helios-changes-head">
        <button
          type="button"
          className="helios-changes-toggle"
          aria-expanded={sectionOpen}
          aria-controls={bodyId}
          onClick={() => setSectionOpen(open => !open)}
        >
          <span className="helios-changes-icon" aria-hidden="true"><Icon name="file" size={15} /></span>
          <span className="helios-changes-heading">
            <span className="helios-changes-title">{t('card.changes.title')}</span>
            {run.changes ? (
              <span className="helios-changes-summary">
                {t('card.changes.summary', { files: run.changes.totalFiles, additions: run.changes.totalAdditions, deletions: run.changes.totalDeletions })}
                {run.changes.preview ? ` · ${t('card.changes.preview')}` : ''}
              </span>
            ) : null}
          </span>
          {status ? (
            <span
              className="helios-changes-status"
              style={{ color: status.color, borderColor: tone(status.color, 24), background: tone(status.color, 8) }}
            >{status.label}</span>
          ) : null}
          <Icon
            className="helios-changes-chevron"
            name="chevron"
            size={13}
            style={{ transform: sectionOpen ? 'rotate(90deg)' : 'none' }}
          />
        </button>
        {!hideActions ? (
          <div className="helios-changes-actions">
            {pendingRevalidation ? <button
              type="button"
              style={buttonStyle('primary', busy || !revalidate.enabled)}
              disabled={busy || !revalidate.enabled}
              title={reasonText(t, revalidate)}
              onClick={() => setConfirm('revalidate')}
            ><Icon name="check" size={14} />{t('card.integration.revalidate')}</button> : null}
            <button
              type="button"
              style={buttonStyle(pendingRevalidation ? 'secondary' : 'primary', busy || !merge.enabled)}
              disabled={busy || !merge.enabled}
              title={reasonText(t, merge)}
              onClick={() => setConfirm('merge')}
            ><Icon name="check" size={14} />{t(checkpointed ? 'card.integration.fastForward' : 'card.integration.merge')}</button>
            <button
              type="button"
              style={buttonStyle('secondary', busy || !rebase.enabled)}
              disabled={busy || !rebase.enabled}
              title={reasonText(t, rebase) ?? t('card.integration.rebaseHint')}
              onClick={() => setConfirm('rebase')}
            ><Icon name="refresh" size={14} />{t('card.integration.rebase')}</button>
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

      {notice !== 'none' ? (
        <IntegrationNotice run={run} kind={notice} fix={fix} abort={abort} rebase={rebase} merge={merge} busy={busy} onSend={onSend} t={t} />
      ) : null}

      {confirm ? (
        <InlineConfirmation
          label={confirmDialog}
          description={confirmExplain}
          confirmLabel={confirmConfirm}
          dismissLabel={t('card.cancel.dismiss')}
          kind={confirm === 'discard' ? 'danger' : confirm === 'merge' || confirm === 'revalidate' ? 'primary' : 'secondary'}
          busy={busy}
          onConfirm={() => {
            const action = confirm
            setConfirm(null)
            if (!action) return
            if (action === 'rebase') {
              const tokens = branchChoices.map(({ value }) => value || '-')
              onSend(`/helios rebase${tokens.length ? ` ${tokens.join(' ')}` : ''}`)
            } else {
              onSend(`/helios ${action}`)
            }
          }}
          onDismiss={() => setConfirm(null)}
        />
      ) : null}

      <div id={bodyId} className="helios-changes-body" hidden={!sectionOpen}>
        {sectionOpen ? (
          <>
          {!hideActions && branchChoices.length ? (
            <div className="helios-rebase-branches">
              {branchChoices.map(({ target, value, options }) => (
                <label key={target.sourcePath} className="helios-rebase-branch">
                  <span>{t('card.integration.rebaseTarget')}{branchChoices.length > 1 ? ` · ${target.sourcePath}` : ''}</span>
                  <select
                    aria-label={t('card.integration.rebaseTarget')}
                    value={value}
                    disabled={branchControlsDisabled}
                    onChange={event => {
                      const next = event.currentTarget.value
                      setBranchChoice(current => ({ ...current, [target.sourcePath]: next }))
                    }}
                  >
                    {value === '' ? <option value="">{t('card.integration.rebaseKeepHead')}</option> : null}
                    {options.map(branch => <option key={branch} value={branch}>{branch}</option>)}
                  </select>
                </label>
              ))}
              <button type="button" className="helios-link-button" disabled={busy || progress} onClick={() => onSend('/helios branches')}>
                {t('card.integration.refreshBranches')}
              </button>
            </div>
          ) : null}

          {!hideActions && checkpointed ? <div className="helios-changes-summary">{t('card.integration.newBaseline')}</div> : null}
          {!hideActions && reasonTexts.length ? (
            <div className="helios-changes-summary" role="status">{reasonTexts.join(' ')}</div>
          ) : null}

          {visibility.mode === 'discarded'
            ? <div className="helios-changes-empty" role="status">{t('card.changes.emptyDiscarded')}</div>
            : <ChangeGroups key={run.id} getHistoricalDiff={getHistoricalDiff} run={run} expanded={expanded} onToggle={toggleGroup} t={t} />}

          {visibility.mode === 'preview' ? <div className="helios-changes-summary" role="status">{t('card.changes.preview')}</div> : null}
          </>
        ) : null}
      </div>
    </section>
  )
}
