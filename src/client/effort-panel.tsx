import { useEffect, useRef, useState } from 'react'
import { effortCategories, maxEffortSeconds, type EffortCategory, type EffortQuery, type EffortReport, type PilotEffort } from '../effort.js'
import { InlineConfirmation } from './confirmation.js'
import { formatDateTime, formatDuration, type HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'
import { theme } from './theme.js'
import { buttonStyle } from './ui.js'

export type EffortLoader = (sessionId: string, query: EffortQuery) => Promise<EffortReport>
type Entry = EffortReport['entries'][number]
type Editor = { action: 'add' | 'confirm' | 'cancel' } | { action: 'edit' | 'remove'; entry: Entry }
interface Props {
  sessionId: string
  runId: string
  updatedAt: string
  load: EffortLoader
  t: HeliosTranslate
}

const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 10px' } as const
const input = { font: 'inherit', paddingInline: 6, minHeight: 34, border: `1px solid ${theme.borderStrong}`,
  borderRadius: theme.radiusSmall, color: theme.primary, background: theme.input, maxWidth: '100%' }

function duration(t: HeliosTranslate, seconds: number) {
  if (seconds > 0 && seconds < 1) return `< ${formatDuration(t, 1)}`
  const total = Math.round(seconds)
  const value = formatDuration(t, total)
  return total >= 3600 && total % 60 ? `${value} ${formatDuration(t, total % 60)}` : value
}

function Categories({ byCategory, t }: { byCategory: EffortReport['byCategory']; t: HeliosTranslate }) {
  const categories = effortCategories.filter(category => byCategory[category] > 0)
  if (!categories.length) return null
  return <div style={row}>{categories.map(category => <span key={category}>
    {t(`effort.category.${category}`)} · {duration(t, byCategory[category])}
  </span>)}</div>
}

export function PilotEffortDetails({ effort, samples, verifiedApplied, t }: {
  effort: PilotEffort; samples: number; verifiedApplied: number; t: HeliosTranslate
}) {
  const { seconds, recordedSamples, confirmedSamples, activeTimers, secondsPerVerifiedApply } = effort
  const unit = verifiedApplied > 0 && confirmedSamples === samples && secondsPerVerifiedApply !== null
    ? duration(t, secondsPerVerifiedApply) : '—'
  return <details style={{ fontVariantNumeric: 'tabular-nums' }}>
    <summary style={{ cursor: 'pointer' }}>
      <strong style={{ color: theme.primary }}>{t('effort.title')}</strong> · {recordedSamples ? duration(t, seconds) : '—'}
      {' · '}{t('effort.pilot.coverage', { recorded: recordedSamples, confirmed: confirmedSamples, samples, active: activeTimers })}
    </summary>
    <div style={{ paddingInlineStart: 14 }}>
      <Categories byCategory={effort.byCategory} t={t} />
      <strong style={{ color: theme.primary }}>{t('effort.pilot.unit', { time: unit })}</strong>
      <div>{t('effort.pilot.scope')}</div>
    </div>
  </details>
}

function CategorySelect({ value, change, t }: { value: EffortCategory; change: (value: EffortCategory) => void; t: HeliosTranslate }) {
  return <select style={input} aria-label={t('effort.category')} value={value} onChange={event => change(event.currentTarget.value as EffortCategory)}>
    {effortCategories.map(category => <option key={category} value={category}>{t(`effort.category.${category}`)}</option>)}
  </select>
}

function EntryEditor({ entry, initial, t, save, back }: {
  entry: Entry | undefined; initial: EffortCategory; t: HeliosTranslate; save: (category: EffortCategory, seconds: number) => void; back: () => void
}) {
  const [category, setCategory] = useState(entry?.category ?? initial)
  const [minutes, setMinutes] = useState(entry ? String(Math.floor(entry.seconds / 60)) : '')
  const [seconds, setSeconds] = useState(entry ? String(entry.seconds % 60) : '')
  const total = Number(minutes) * 60 + Number(seconds)
  const valid = /^\d*$/.test(minutes) && /^\d*$/.test(seconds) && Number(seconds) < 60 && total >= 1 && total <= maxEffortSeconds
  const unchanged = entry?.category === category && total === entry.seconds
  return <div>
    <div style={row}>
      <strong>{entry ? `${t('effort.edit')} #${entry.id}` : t('effort.add')}</strong>
      <CategorySelect value={category} change={setCategory} t={t} />
      <label><input style={{ ...input, width: '6ch' }} inputMode="numeric" placeholder="0" value={minutes} onChange={e => setMinutes(e.currentTarget.value)} /> {t('effort.minute')}</label>
      <label><input style={{ ...input, width: '6ch' }} inputMode="numeric" placeholder="0" value={seconds} onChange={e => setSeconds(e.currentTarget.value)} /> {t('effort.second')}</label>
      <button type="button" style={buttonStyle('primary', !valid || unchanged)} disabled={!valid || unchanged} onClick={() => save(category, total)}>{t('effort.submit')}</button>
      <button type="button" className="helios-link-button" onClick={back}>{t('effort.back')}</button>
    </div>
    <div style={{ color: !valid && (minutes || seconds) ? theme.error : undefined }}>{t('effort.limits')}</div>
  </div>
}

function useElapsed(startedAt?: string) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!startedAt) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [startedAt])
  return startedAt ? (now - Date.parse(startedAt)) / 1000 : 0
}

// Keyed by session and run in the detail dialog. No write is issued by an
// effect: mounting, polling, closing the dialog and reconnecting never mutate time.
export function EffortPanel({ sessionId, runId, updatedAt, load, t }: Props) {
  const [open, setOpen] = useState(false)
  const [report, setReport] = useState<EffortReport>()
  const [snapshotAt, setSnapshotAt] = useState('')
  const [error, setError] = useState<'effort.readError' | 'effort.writeError'>()
  const [busy, setBusy] = useState(false)
  const [category, setCategory] = useState<EffortCategory>('clarification')
  const [editor, setEditor] = useState<Editor>()
  const [cursors, setCursors] = useState<number[]>([])
  const locked = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const active = report?.active?.runId === runId ? report.active : undefined
  const elapsed = useElapsed(active?.startedAt)
  const invalid = elapsed < 0 || elapsed > maxEffortSeconds

  async function request(query: EffortQuery, page: number[] = []) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setEditor(undefined)
    setError(undefined)
    try {
      const next = await load(sessionId, query)
      if (next.runId !== runId) throw new Error('Unexpected effort report')
      setReport(next)
      setSnapshotAt(updatedAt)
      setCursors(page)
    } catch {
      // A failed write response may represent a committed request. Hide every
      // mutation until a successful read, including when the revision expired.
      setReport(undefined)
      setError(query.action === 'show' ? 'effort.readError' : 'effort.writeError')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }
  const show = (page: number[] = []) => request({ runId, action: 'show', ...(page.length ? { before: page.at(-1) } : {}) }, page)
  const stale = snapshotAt !== updatedAt
  const confirmed = report?.confirmed && !stale
  const back = () => setEditor(undefined)

  function controls(log: EffortReport) {
    const write = { runId, revision: log.revision }
    if (editor?.action === 'add' || editor?.action === 'edit') {
      const entry = editor.action === 'edit' ? editor.entry : undefined
      return <EntryEditor entry={entry} initial={category} t={t} back={back} save={(category, seconds) => request(entry
        ? { ...write, action: 'edit', id: entry.id, category, seconds } : { ...write, action: 'add', category, seconds })} />
    }
    if (editor?.action === 'confirm' && !stale) return <InlineConfirmation busy={false} kind="primary" label={t('effort.confirm')}
      description={log.totalSeconds ? t('effort.confirmNote', { time: duration(t, log.totalSeconds) }) : t('effort.zeroNote')}
      confirmLabel={t('effort.done')} dismissLabel={t('effort.back')} fallbackFocusRef={trigger} onDismiss={back}
      onConfirm={() => request({ ...write, action: 'confirm', runVersion: log.runVersion })} />
    if (editor?.action === 'remove') {
      const { entry } = editor
      return <InlineConfirmation busy={false} kind="danger" label={t('effort.remove')}
        description={t('effort.removeNote', { activity: t(`effort.category.${entry.category}`), time: duration(t, entry.seconds), date: formatDateTime(t, entry.at) })}
        confirmLabel={t('effort.removeNow')} dismissLabel={t('effort.back')} fallbackFocusRef={trigger} onDismiss={back}
        onConfirm={() => request({ ...write, action: 'remove', id: entry.id })} />
    }
    if (editor?.action === 'cancel') return <InlineConfirmation busy={false} kind="danger" label={t('effort.cancel')}
      description={t('effort.cancelNote')} confirmLabel={t('effort.discard')} dismissLabel={t('effort.back')} fallbackFocusRef={trigger} onDismiss={back}
      onConfirm={() => request({ ...write, action: 'cancel' })} />
    return <>
      {active ? <div style={row}>
        <button type="button" style={buttonStyle('primary', invalid || elapsed < 1)} disabled={invalid || elapsed < 1} onClick={() => request({ ...write, action: 'stop' })}>{t('effort.stop')}</button>
        <button type="button" style={buttonStyle('danger')} onClick={() => setEditor({ action: 'cancel' })}>{t('effort.cancel')}</button>
        {invalid && <span role="alert" style={{ color: theme.warning }}>{t('effort.invalidTime')}</span>}
      </div> : <>
        {log.active && <div style={{ color: theme.warning }}>{t('effort.another')} <code>/helios effort {log.active.runId}</code></div>}
        <div style={row}>
          <CategorySelect value={category} change={setCategory} t={t} />
          <button type="button" style={buttonStyle('primary', !!log.active)} disabled={!!log.active} onClick={() => request({ ...write, action: 'start', category })}>{t('effort.start')}</button>
          <button type="button" style={buttonStyle('secondary')} onClick={() => setEditor({ action: 'add' })}>{t('effort.add')}</button>
          {!confirmed && log.canConfirm && !stale && <button type="button" className="helios-link-button" onClick={() => setEditor({ action: 'confirm' })}>{t('effort.confirm')}</button>}
        </div>
        {!stale && !confirmed && !log.canConfirm && <div>{t('effort.pending')}</div>}
      </>}
      <Categories byCategory={log.byCategory} t={t} />
      {log.entries.length > 0 && <ol style={{ margin: 0, padding: 0, maxHeight: 220, overflowY: 'auto' }}>
        {log.entries.map(entry => <li key={entry.id} style={{ ...row, paddingBlock: 4, borderTop: `1px solid ${theme.border}` }}>
          <span>#{entry.id} · {t(`effort.category.${entry.category}`)}</span>
          <strong style={{ color: theme.primary }}>{duration(t, entry.seconds)}</strong>
          <span>{t(`effort.source.${entry.source}`)} · <time dateTime={entry.at}>{formatDateTime(t, entry.at)}</time></span>
          {!active && <>
            <button type="button" aria-label={`${t('effort.edit')} #${entry.id}`} className="helios-link-button" style={{ marginInlineStart: 'auto' }} onClick={() => setEditor({ action: 'edit', entry })}>{t('effort.edit')}</button>
            <button type="button" aria-label={`${t('effort.remove')} #${entry.id}`} className="helios-link-button" onClick={() => setEditor({ action: 'remove', entry })}>{t('effort.remove')}</button>
          </>}
        </li>)}
      </ol>}
      {(cursors.length > 0 || log.before) && <div style={row}>
        {cursors.length > 0 && <button type="button" className="helios-link-button" onClick={() => show(cursors.slice(0, -1))}>{t('effort.newer')}</button>}
        {log.before && <button type="button" className="helios-link-button" onClick={() => show([...cursors, log.before!])}>{t('effort.older')}</button>}
      </div>}
    </>
  }

  return <section aria-label={t('effort.title')} aria-busy={busy} style={{ display: 'grid', gap: 5, minWidth: 0, padding: '12px 16px 6px', fontSize: 12,
    color: theme.secondary, lineHeight: 1.6, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
    <div style={{ ...row, paddingInlineEnd: 48, minHeight: 32 }}>
      <button type="button" ref={trigger} className="helios-link-button" aria-expanded={open} disabled={busy} onClick={() => {
        setOpen(!open)
        if (!open) void show()
        else back()
      }}><Icon name="chevron" size={13} style={{ transform: open ? 'rotate(90deg)' : undefined }} />{t('effort.title')}</button>
      {active && <strong style={{ color: theme.business }}>{t('effort.running', { activity: t(`effort.category.${active.category}`), time: duration(t, Math.floor(elapsed)) })}</strong>}
      {open && report && !busy && <span role="status">
        {report.totalSeconds || report.confirmed ? t('effort.saved', { time: duration(t, report.totalSeconds) }) : t('effort.empty')}
        {' · '}{t(stale ? 'effort.stale' : confirmed ? 'effort.confirmed' : 'effort.incomplete')}
      </span>}
      {open && <button type="button" disabled={busy} className="helios-link-button" style={{ marginInlineStart: 'auto' }} onClick={() => show()}>{t('effort.refresh')}</button>}
    </div>
    {open && (busy ? <progress aria-label={t('effort.busy')} style={{ width: '100%', height: 4, accentColor: theme.business }} />
      : error ? <div role="alert" style={{ color: theme.error }}>{t(error)}</div>
        : report && <>
          <div>{t('effort.note')} {confirmed && t('effort.confirmedNote')}</div>
          {controls(report)}
        </>)}
  </section>
}
