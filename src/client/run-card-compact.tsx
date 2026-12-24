import { useEffect, useRef } from 'react'
import type { RunSnapshot } from '../domain.js'
import { stageLabel, statusLabel, type HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'
import { runCardAttention } from './run-card-attention.js'
import { ArtifactOpenButton } from './artifact-open.js'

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
              : done ? t('status.completed') : t('card.stage.notStarted')
        const dataState = state?.skip || disabled ? 'disabled' : current ? 'current' : done ? 'done' : 'pending'
        return <li key={id} data-state={dataState} aria-current={current && !disabled ? 'step' : undefined} aria-label={t('card.stage.aria', { stage: stageLabel(t, id), status })}>
          <span className="helios-compact-progress-node">{state?.skip || disabled ? '—' : done ? '✓' : index + 1}</span>
          <span>{stageLabel(t, id)}</span>
        </li>
      })}
    </ol>
  </section>
}

export function CompactRunAttention({ run, onPreview, t }: { run: RunSnapshot; onPreview: () => void; t: HeliosTranslate }) {
  const items = runCardAttention(run, t)
  const execution = run.stages[run.currentStage]?.history.findLast(item => item.output)
  if (!items.length) return null
  const tone = items.some(item => item.tone === 'error') ? 'error' : items.some(item => item.tone === 'warning') ? 'warning' : 'info'
  return <section className="helios-compact-attention" data-tone={tone} aria-label={t('card.attention.title')}>
    <strong><Icon name={tone === 'info' ? 'file' : 'alert'} size={14} />{t('card.attention.title')}</strong>
    <ul aria-live="polite" aria-relevant="additions text">
      {items.map(item => <li key={item.id} data-tone={item.tone}>{item.text}</li>)}
    </ul>
    {execution?.output ? <div className="helios-compact-document-actions">
      <ArtifactOpenButton run={run} stageId={run.currentStage} attempt={execution.attempt} label={t('card.attention.openNote')} t={t} />
      <button type="button" className="helios-link-button" onClick={onPreview}>{t('card.attention.previewNote')}</button>
    </div> : null}
  </section>
}
