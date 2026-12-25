import { useEffect, useRef } from 'react'
import type { RunSnapshot } from '../domain.js'
import { stageLabel, statusLabel, type HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'
import { runCardAttention } from './run-card-attention.js'
import { ArtifactOpenButton } from './artifact-open.js'
import { ChangeScope, riskReasons } from './delivery-overview.js'

export function CompactRunProgress({ run, currentStatus, t }: {
  run: RunSnapshot
  currentStatus: string
  t: HeliosTranslate
}) {
  const stages = Object.entries(run.workflow.stages)
  const currentIndex = Math.max(0, stages.findIndex(([id]) => id === run.currentStage))
  const listRef = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const list = listRef.current
    const current = list?.querySelector<HTMLElement>('[aria-current="step"]')
    if (!list || !current) return
    const left = current.offsetLeft
    const right = left + current.offsetWidth
    if (left < list.scrollLeft) list.scrollLeft = left
    else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth
  }, [run.currentStage])
  return <section className="helios-compact-progress" data-run-status={run.status} aria-label={t('card.progress.label')}>
    <div className="helios-compact-progress-meta">
      <span>{t('card.progress.current', { stage: stageLabel(t, run.currentStage) })}</span>
      <span>{t('card.progress.position', { current: currentIndex + 1, total: stages.length })}</span>
    </div>
    <ol ref={listRef} tabIndex={0}>
      {stages.map(([id, definition], index) => {
        const state = run.stages[id]
        const current = id === run.currentStage && run.status !== 'completed'
        const disabled = !definition.enabled && !state?.skip
        const done = !current && !disabled && !state?.skip && state?.status === 'completed'
        const status = state?.skip ? t('card.stage.skippedManual')
          : !definition.enabled ? (state?.status === 'completed' ? t('card.stage.skipped') : t('card.stage.willSkip'))
            : current ? currentStatus
              : done ? t('status.completed')
                : state?.visits ? t('card.stage.executions', { visits: state.visits, max: definition.maxVisits }) : t('card.stage.notStarted')
        const dataState = state?.skip || disabled ? 'disabled' : current ? 'current' : done ? 'done' : 'pending'
        const currentFailed = current && (run.status === 'failed' || (run.status === 'paused' && Boolean(run.error)))
        return <li key={id} data-state={dataState} aria-current={current && !disabled ? 'step' : undefined} aria-label={t('card.stage.aria', { stage: stageLabel(t, id), status })}>
          <span className="helios-compact-progress-node">{state?.skip || disabled ? '—' : currentFailed ? '!' : done ? '✓' : index + 1}</span>
          <span>{stageLabel(t, id)}</span>
        </li>
      })}
    </ol>
  </section>
}

export function CompactRunAttention({ run, t }: { run: RunSnapshot; t: HeliosTranslate }) {
  const items = runCardAttention(run, t)
  const execution = run.stages[run.currentStage]?.history.findLast(item => item.output)
  if (!items.length) return null
  const tone = items.some(item => item.tone === 'error') ? 'error' : items.some(item => item.tone === 'warning') ? 'warning' : 'info'
  const surfaceTone = run.status === 'failed' ? 'error' : tone
  return <section className="helios-compact-attention" data-tone={surfaceTone} aria-label={t('card.attention.title')}>
    <span className="helios-compact-attention-icon"><Icon name={surfaceTone === 'info' ? 'file' : 'alert'} size={16} /></span>
    <div className="helios-compact-attention-content">
      <strong>{t('card.attention.title')}</strong>
      <div className="helios-compact-attention-items" aria-live="polite" aria-relevant="additions text">
        {items.length === 1 ? <div className="helios-compact-attention-item" data-tone={items[0]!.tone}>{items[0]!.text}</div> : (
          <ul>{items.map(item => <li key={item.id} data-tone={item.tone}>{item.text}</li>)}</ul>
        )}
      </div>
      {execution?.output ? <div className="helios-compact-document-actions">
        <ArtifactOpenButton run={run} stageId={run.currentStage} attempt={execution.attempt} label={t('card.attention.openNote')} t={t} />
      </div> : null}
    </div>
  </section>
}

/** Decision-relevant facts stay visible without opening the full run record. */
export function CompactRunMeta({ run, t }: { run: RunSnapshot; t: HeliosTranslate }) {
  const hasChanges = Boolean(run.changes?.sets.length)
  if (!hasChanges && !run.risk) return null
  return <div className="helios-compact-footer-meta" aria-label={t('card.overview')}>
    {hasChanges ? <span className="helios-compact-change-scope"><Icon name="file" size={13} /><ChangeScope run={run} t={t} /></span> : null}
    {run.risk ? <span className="helios-compact-risk" data-level={run.risk.level}>
      <Icon name="alert" size={13} />{t('card.risk')} {run.risk.level} · {riskReasons(t, run.risk.reasons)}
    </span> : null}
  </div>
}
