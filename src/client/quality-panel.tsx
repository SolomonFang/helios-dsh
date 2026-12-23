import { useEffect, useRef, useState } from 'react'
import { causes, defectCount, emptyQualityData, type Cause, type QualityData, type QualityQuery, type QualityReport } from '../quality.js'
import { InlineConfirmation } from './confirmation.js'
import { formatDateTime, type HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'
import { theme } from './theme.js'
import { buttonStyle } from './ui.js'

export type QualityLoader = (sessionId: string, query: QualityQuery) => Promise<QualityReport>
interface Props {
  initiallyOpen?: boolean
  sessionId: string
  runId: string
  load: QualityLoader
  t: HeliosTranslate
}

const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px' } as const
const stack = { display: 'grid', gap: 6, minWidth: 0 }
type Field = Cause | 'severe' | 'repairSeconds' | 'repairUsd'
const whole = (text: string, max: number) => /^\d+$/.test(text) && Number(text) <= max

function sameData(a: QualityData, b: QualityData) {
  return a.severe === b.severe && a.repairSeconds === b.repairSeconds && a.repairUsd === b.repairUsd
    && causes.every(key => a.byCause[key] === b.byCause[key])
}

function Totals({ data, t }: { data: QualityData; t: HeliosTranslate }) {
  return <div style={row}>
    <strong style={{ color: data.severe ? theme.warning : theme.primary }}>{t('quality.total', { total: defectCount(data), severe: data.severe })}</strong>
    {causes.filter(c => data.byCause[c]).map(c => <span key={c}>{t(`quality.cause.${c}`)} · {data.byCause[c]}</span>)}
    <span>{t('quality.repairSeconds')} · {data.repairSeconds ?? t('quality.unknown')}</span>
    <span>{t('quality.repairUsd')} · {data.repairUsd ?? t('quality.unknown')}</span>
  </div>
}

function Editor({ report, t, save, back }: {
  report: QualityReport; t: HeliosTranslate; save: (data: QualityData) => void; back: () => void
}) {
  const { byCause, severe, repairSeconds, repairUsd } = report.data
  const reopen = report.status === 'reviewed'
  // A no-defect confirmation can make unknown amounts zero. Those zeros are
  // not evidence for the cost of a newly discovered defect.
  const reset = reopen && defectCount(report.data) === 0 && (repairSeconds === 0 || repairUsd === 0)
  const initial = (n: number | null) => n === null || (reset && !n) ? '' : String(n)
  const [draft, setDraft] = useState(() => ({
    ...Object.fromEntries(causes.map(c => [c, String(byCause[c])])) as Record<Cause, string>,
    severe: String(severe), repairSeconds: initial(repairSeconds), repairUsd: initial(repairUsd),
  }))
  const data = emptyQualityData()
  for (const c of causes) data.byCause[c] = Number(draft[c])
  const total = defectCount(data)
  data.severe = Number(draft.severe)
  data.repairSeconds = draft.repairSeconds === '' ? null : Number(draft.repairSeconds)
  data.repairUsd = draft.repairUsd === '' ? null : Number(draft.repairUsd)
  const validCauses = causes.every(c => whole(draft[c], 999))
  const validSevere = whole(draft.severe, total)
  const validSeconds = draft.repairSeconds === '' || whole(draft.repairSeconds, 31_536_000)
  const validUsd = draft.repairUsd === '' || (/^\d+(?:\.\d{1,6})?$/.test(draft.repairUsd) && Number(draft.repairUsd) <= 1_000_000)
  const error = !validCauses ? t('quality.invalidCause') : !validSevere ? t('quality.invalidSevere')
    : !validSeconds ? t('quality.invalidSeconds') : !validUsd ? t('quality.invalidUsd') : null
  const unchanged = causes.every(c => data.byCause[c] === byCause[c]) && data.severe === severe
    && (data.repairSeconds === repairSeconds || (reset && repairSeconds === 0 && data.repairSeconds === null))
    && (data.repairUsd === repairUsd || (reset && repairUsd === 0 && data.repairUsd === null))
  const disabled = !!error || unchanged
  function field(key: Field, label: string, valid: boolean, optional = false) {
    return <label key={key} style={stack}>{label}
      <input inputMode={key === 'repairUsd' ? 'decimal' : 'numeric'} autoComplete="off" aria-invalid={!valid}
        value={draft[key]} placeholder={optional ? t('quality.unknown') : undefined}
        onChange={event => setDraft({ ...draft, [key]: event.currentTarget.value })}
        style={{ font: 'inherit', minWidth: 0, minHeight: 32, paddingInline: 6, borderRadius: theme.radiusSmall,
          border: `1px solid ${valid ? theme.borderStrong : theme.error}`, background: theme.input, color: theme.primary }} />
    </label>
  }
  return <div style={stack}>
    <div>{t('quality.replace')} {t('quality.countRule')}</div>
    <div style={{ ...stack, gridTemplateColumns: 'repeat(auto-fit, minmax(min(120px, 100%), 1fr))' }}>
      {causes.map(c => field(c, t(`quality.cause.${c}`), whole(draft[c], 999)))}
      {field('severe', t('quality.severe'), validSevere)}
    </div>
    {validCauses && validSevere && <strong style={{ color: theme.primary }}>{t('quality.total', { total, severe: data.severe })}</strong>}
    <div>{t('quality.repairRule')} {reset && t('quality.reset')}</div>
    <div style={{ ...stack, gridTemplateColumns: 'repeat(auto-fit, minmax(min(168px, 100%), 1fr))' }}>
      {field('repairSeconds', t('quality.repairSeconds'), validSeconds, true)}
      {field('repairUsd', t('quality.repairUsd'), validUsd, true)}
    </div>
    {error && <div role="alert" style={{ color: theme.error }}>{error}</div>}
    {reopen && <div style={{ color: theme.warning }}>{t('quality.reopenNote')}</div>}
    <div style={row}>
      <button type="button" disabled={disabled} style={buttonStyle('primary', disabled)} onClick={() => save(data)}>{t(reopen ? 'quality.reopen' : 'quality.save')}</button>
      <button type="button" className="helios-link-button" onClick={back}>{t('quality.back')}</button>
    </div>
  </div>
}

// The Host alone decides when the window ends. Never infer a clean review
// from elapsed time, zero-valued defaults, or a successful save.
export function QualityPanel({ sessionId, runId, load, t, initiallyOpen = false }: Props) {
  const [open, setOpen] = useState(initiallyOpen)
  const [report, setReport] = useState<QualityReport>()
  const [unconfirmed, setUnconfirmed] = useState<QualityData>()
  const [mode, setMode] = useState<'summary' | 'edit' | 'confirm'>('summary')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'quality.readError' | 'quality.writeError'>()
  const locked = useRef(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const back = () => setMode('summary')
  async function request(query: QualityQuery) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError(undefined)
    back()
    try {
      const next = await load(sessionId, query)
      if (next.runId !== runId) throw new Error('Unexpected quality report')
      if (query.action === 'save' || (unconfirmed && sameData(next.data, unconfirmed))) setUnconfirmed(undefined)
      setReport(next)
    } catch {
      // A failed response can still mean the Host committed the write.
      if (query.action === 'save') setUnconfirmed(query.data)
      setReport(undefined)
      setError(query.action === 'show' ? 'quality.readError' : 'quality.writeError')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }
  const show = () => request({ runId, action: 'show' })
  // The parent keys this panel by session and run. Detail polling changes the
  // loader identity; it must never re-open a closed review or overwrite a draft.
  useEffect(() => { if (initiallyOpen) void show() }, [initiallyOpen])
  function content(value: QualityReport) {
    const { status, data, revision, appliedAt, dueAt, updatedAt } = value
    if (status === 'unknown') return <div>{t('quality.unavailable')}</div>
    const total = defectCount(data)
    const severe = data.severe
    return <>
      <div style={row}>
        <span>{t('quality.window')} · <time dateTime={appliedAt}>{formatDateTime(t, appliedAt)}</time> – <time dateTime={dueAt}>{formatDateTime(t, dueAt)}</time></span>
        {updatedAt && <span>{t('quality.updated')} · <time dateTime={updatedAt}>{formatDateTime(t, updatedAt)}</time></span>}
      </div>
      {unconfirmed && <div style={{ ...stack, borderInlineStart: `2px solid ${theme.warning}`, paddingInlineStart: 10 }}>
        <strong>{t('quality.draft')}</strong>
        <Totals data={unconfirmed} t={t} />
        <div><button type="button" className="helios-link-button" onClick={() => setUnconfirmed(undefined)}>{t('quality.dismissDraft')}</button></div>
      </div>}
      {mode === 'edit' ? <Editor report={value} t={t} back={back} save={data => request({ runId, revision, action: 'save', data })} /> : <>
        {status === 'observing' && <div>{t('quality.wait')}</div>}
        {unconfirmed && <strong>{t('quality.current')}</strong>}
        {!revision ? <div>{t('quality.none')}</div> : <Totals data={data} t={t} />}
        {status === 'due' && mode === 'confirm' ? <InlineConfirmation kind="primary" busy={false} label={t('quality.confirm')}
          description={total ? t('quality.confirmNote', { total, severe }) : t('quality.zeroNote')}
          confirmLabel={t('quality.done')} dismissLabel={t('quality.back')} fallbackFocusRef={toggle} onDismiss={back}
          onConfirm={() => request({ runId, revision, action: 'confirm' })} /> : <div style={row}>
          <button type="button" style={buttonStyle('secondary')} onClick={() => setMode('edit')}>{t(status === 'reviewed' ? 'quality.correct' : revision ? 'quality.edit' : 'quality.add')}</button>
          {status === 'due' && !unconfirmed && <button type="button" style={buttonStyle('primary')} onClick={() => setMode('confirm')}>{t('quality.confirm')}</button>}
        </div>}
      </>}
    </>
  }
  return <section aria-label={t('quality.title')} aria-busy={busy} style={{ ...stack, padding: '6px 16px', fontSize: 12,
    color: theme.secondary, lineHeight: 1.6, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
    <div style={{ ...row, paddingInlineEnd: 48, minHeight: 32 }}>
      <button type="button" ref={toggle} className="helios-link-button" aria-expanded={open} disabled={busy} onClick={() => {
        setOpen(!open)
        if (!open && mode !== 'edit') void show()
        if (open && mode === 'confirm') back()
      }}><Icon name="chevron" size={13} style={{ transform: open ? 'rotate(90deg)' : undefined }} />{t('quality.title')}</button>
      {report && !busy && <strong role="status" style={{ color: report.status === 'due' ? theme.warning : theme.primary }}>{t(`quality.status.${report.status}`)}</strong>}
      {open && mode === 'summary' && <button type="button" className="helios-link-button" style={{ marginInlineStart: 'auto' }} disabled={busy} onClick={show}>{t('quality.refresh')}</button>}
    </div>
    <div hidden={!open}><div style={stack}>
      {busy ? <progress aria-label={t('quality.busy')} style={{ width: '100%', height: 4, accentColor: theme.business }} />
        : error ? <div role="alert" style={{ color: theme.error }}>{t(error)}</div> : report && content(report)}
    </div></div>
  </section>
}
