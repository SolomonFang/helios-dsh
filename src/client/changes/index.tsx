import { useEffect, useId, useState } from 'react'
import type { RunSnapshot } from '../../domain.js'
import {
  changesVisibility,
  deliveryDecision,
  type IntegrationBlockReason,
} from '../../integration-rules.js'
import type { HeliosTranslate } from '../copy.js'
import { InlineConfirmation } from '../confirmation.js'
import { ChangeScope } from '../delivery-overview.js'
import { Icon } from '../icons.js'
import { theme, tone } from '../theme.js'
import { buttonStyle } from '../ui.js'
import { ApplyDecision, deliveryBasis } from './apply-decision.js'
import { ChangeGroups } from './change-groups.js'
import { AbortImpact, IntegrationNotice } from './notice.js'
import { changeStatus, reasonKeys, reasonText, recoveryGuide, shortSourceBranch } from './shared.js'

export interface DeliveryIntegrationProps {
  getHistoricalDiff?: ((sourcePath: string, path: string) => Promise<string>) | undefined
  run: RunSnapshot
  busy: boolean
  onSend: (command: string) => void
  t: HeliosTranslate
}

type ConfirmationAction = 'rebase' | 'merge' | 'discard' | 'revalidate' | 'abort'

/**
 * Changed-file list plus the rebase/merge/discard entry points. Every write is
 * still executed by the host through a `/helios` command; this block only
 * decides what may be offered and renders the structured state.
 */
export function DeliveryIntegration({ run, busy, onSend, getHistoricalDiff, t }: DeliveryIntegrationProps) {
  const visibility = changesVisibility(run)
  const decision = deliveryDecision(run)
  const [pending, setPending] = useState<{ action: ConfirmationAction; basis: string } | 'expired' | null>(null)
  const setConfirm = (action: ConfirmationAction | null) => setPending(action ? { action, basis: deliveryBasis(run, decision) } : null)
  // Suppress immediately on render, then invalidate permanently even if a
  // later poll restores the earlier gate or target.
  const expired = pending && pending !== 'expired' && pending.basis !== deliveryBasis(run, decision)
  const confirm = pending && pending !== 'expired' && !expired ? pending.action : null
  const [branchChoice, setBranchChoice] = useState<Record<string, string>>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [sectionOpen, setSectionOpen] = useState(() => run.deliveryState !== 'applied' && run.deliveryState !== 'discarded')
  const bodyId = useId()

  useEffect(() => {
    if (expired) setPending('expired')
  }, [expired])
  useEffect(() => {
    setPending(null)
    setBranchChoice({})
    setExpanded(new Set())
  }, [run.id])
  useEffect(() => {
    setBranchChoice({})
  }, [run.integration?.status, run.deliveryState])
  useEffect(() => {
    setSectionOpen(run.deliveryState !== 'applied' && run.deliveryState !== 'discarded')
  }, [run.id, run.deliveryState])

  if (!visibility.visible) return null

  const checkpointed = run.repositoryTargets.some(target => target.checkpointed)
  const { actions, notice } = decision
  const { rebase, merge, discard, revalidate } = actions
  const replayPending = merge.reason === 'reapprovalRequired'
  const pendingRevalidation = revalidate.enabled
  const status = changeStatus(run, decision, t)
  const progress = notice === 'inProgress'
  const recovery = recoveryGuide(decision)
  const canWrite = Boolean(run.deliveryToken)
  const sendConfirmed = (action: string, suffix = '') => {
    if (!run.deliveryToken) { setPending('expired'); return }
    onSend(`/helios ${action}${suffix} --confirm ${run.deliveryToken}`)
  }
  const ordinary = !progress && !recovery && run.deliveryState === 'pending'
  const showApply = ordinary && run.status === 'completed'
  const showRebase = rebase.enabled && (recovery ? recovery.next === 'rebase' : showApply && !pendingRevalidation)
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
  const confirmExplain = confirm === 'abort' && recovery ? <AbortImpact run={run} recovery={recovery} t={t} />
    : confirm === 'rebase'
    ? [t('card.integration.rebaseExplain'), branchChoices.length ? branchSelection : ''].filter(Boolean).join(' ')
    : confirm === 'merge' ? <ApplyDecision run={run} t={t} />
      : confirm === 'revalidate' ? t(replayPending ? 'card.integration.revalidateExplain' : 'card.integration.retryChecksExplain')
        : t('card.integration.discardExplain')
  const confirmConfirm = confirm === 'abort' ? t('card.integration.abortConfirm') : confirm === 'rebase'
    ? t('card.integration.rebaseConfirm')
    : confirm === 'merge' ? t('card.integration.mergeConfirm')
      : confirm === 'revalidate' ? t(replayPending ? 'card.integration.revalidateConfirm' : 'card.integration.retryChecksConfirm')
        : t('card.integration.discardConfirm')
  const confirmDialog = confirm === 'abort' && recovery?.abort ? t(recovery.abort) : confirm === 'rebase'
    ? t('card.integration.rebaseDialog')
    : confirm === 'merge' ? t('card.integration.mergeDialog')
      : confirm === 'revalidate' ? t(replayPending ? 'card.integration.revalidateDialog' : 'card.integration.retryChecks')
        : t('card.integration.discardDialog')
  const branchControlsDisabled = busy || !rebase.enabled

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
                <ChangeScope run={run} t={t} />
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
        {showApply || (ordinary && discard.enabled) ? (
          <div className="helios-changes-actions">
            {pendingRevalidation ? <button
              type="button"
              style={buttonStyle('primary', busy || !revalidate.enabled)}
              disabled={busy || !revalidate.enabled || !canWrite}
              title={reasonText(t, revalidate)}
              onClick={() => setConfirm('revalidate')}
            ><Icon name="check" size={14} />{t(replayPending ? 'card.integration.revalidate' : 'card.integration.retryChecks')}</button> : null}
            {showApply ? <button
              type="button"
              style={buttonStyle(decision.attention === 'apply' ? 'primary' : 'secondary', busy || !merge.enabled)}
              disabled={busy || !merge.enabled || !canWrite}
              title={reasonText(t, merge)}
              onClick={() => setConfirm('merge')}
            ><Icon name="check" size={14} />{t(checkpointed ? 'card.integration.fastForward' : 'card.integration.merge')}</button> : null}
            {showRebase ? <button
              type="button"
              style={buttonStyle('secondary', busy || !rebase.enabled)}
              disabled={busy || !rebase.enabled || !canWrite}
              title={reasonText(t, rebase) ?? t('card.integration.rebaseHint')}
              onClick={() => setConfirm('rebase')}
            ><Icon name="refresh" size={14} />{t('card.integration.rebase')}</button> : null}
            {discard.enabled && <button
              type="button"
              style={buttonStyle('danger', busy || !discard.enabled)}
              disabled={busy || !discard.enabled || !canWrite}
              title={reasonText(t, discard)}
              onClick={() => setConfirm('discard')}
            ><Icon name="x" size={14} />{t('card.integration.discard')}</button>}
          </div>
        ) : null}
      </div>

      <IntegrationNotice run={run} decision={decision} recovery={recovery} busy={busy || !!confirm}
        onFix={() => sendConfirmed('fix')} onConfirm={setConfirm} t={t} />

      {showApply && reasonTexts.length > 0 && (
        <div role="status" style={{ fontSize: 13, lineHeight: 1.6, color: theme.warning }}>{reasonTexts.join(' ')}</div>
      )}

      {pending === 'expired' && run.deliveryState === 'pending' && !progress && (
        <div role="status" className="helios-changes-summary" style={{ color: theme.warning }}>{t('apply.expired')}</div>
      )}
      {!canWrite && run.deliveryState === 'pending' && !progress && <div role="status" className="helios-changes-summary" style={{ color: theme.warning }}>{t('recovery.delivery.currentRequired')}</div>}
      {confirm && actions[confirm].enabled ? (
        <InlineConfirmation
          key={confirm}
          label={confirmDialog}
          description={confirmExplain}
          confirmLabel={confirmConfirm}
          dismissLabel={t('card.cancel.dismiss')}
          kind={confirm === 'discard' || confirm === 'abort' ? 'danger' : confirm === 'merge' || confirm === 'revalidate' ? 'primary' : 'secondary'}
          busy={busy}
          confirmDisabled={!canWrite}
          onConfirm={() => {
            const action = confirm
            setConfirm(null)
            if (!action) return
            if (action === 'rebase') {
              const tokens = branchChoices.map(({ value }) => value || '-')
              sendConfirmed('rebase', tokens.length ? ` ${tokens.join(' ')}` : '')
            } else {
              sendConfirmed(action)
            }
          }}
          onDismiss={() => setConfirm(null)}
        />
      ) : null}

      <div id={bodyId} className="helios-changes-body" hidden={!sectionOpen}>
        {sectionOpen ? (
          <>
          {showRebase && branchChoices.length ? (
            <div className="helios-rebase-branches">
              {branchChoices.map(({ target, value, options }) => (
                <label key={target.sourcePath} className="helios-rebase-branch">
                  <span>{t('apply.rebaseTarget')}{branchChoices.length > 1 ? ` · ${target.sourcePath}` : ''}</span>
                  <select
                    value={value}
                    disabled={branchControlsDisabled}
                    onChange={event => {
                      const next = event.currentTarget.value
                      if (confirm === 'rebase' || confirm === 'merge') setPending('expired')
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

          {showApply && showRebase && checkpointed ? <div className="helios-changes-summary">{t('card.integration.newBaseline')}</div> : null}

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
