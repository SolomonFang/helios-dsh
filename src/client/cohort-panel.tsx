import { useEffect, useRef, useState } from 'react'
import { cohortCode, controlSchema, emptyControl, type CohortQuery, type CohortReport, type CohortResult, type ControlData } from '../cohort.js'
import { CohortComparison } from './cohort-comparison.js'
import { InlineConfirmation } from './confirmation.js'
import { formatDateTime, type HeliosTranslate } from './copy.js'
import type { RunLink } from './evaluation.js'
import { theme } from './theme.js'
import { buttonStyle } from './ui.js'

export type CohortLoader = (sessionId: string, query: CohortQuery) => Promise<CohortResult>
interface Props {
  sessionId: string
  active: boolean
  link: RunLink
  workspace: string
  dataVersion: string
  load: CohortLoader
  t: HeliosTranslate
}

const stack = { display: 'grid', gap: 6, minWidth: 0 }
const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px' } as const
const input = { minWidth: 0, maxWidth: '100%', font: 'inherit', paddingInline: 6, minHeight: 32, borderRadius: theme.radiusSmall,
  border: `1px solid ${theme.borderStrong}`, background: theme.input, color: theme.primary }
const amounts = ['seconds', 'modelUsd', 'repairSeconds', 'repairUsd'] as const
type Amount = typeof amounts[number]
type Draft = Omit<ControlData, Amount> & Record<Amount, string> & { revision: number; reviewed: boolean }

function startDraft(data: ControlData | null, revision: number): Draft {
  const { first, outcome, quality, seconds, modelUsd, repairSeconds, repairUsd } = data ?? emptyControl()
  const text = (value: number | null) => value === null ? '' : String(value)
  return { first, outcome, quality, revision, reviewed: false, seconds: text(seconds), modelUsd: text(modelUsd),
    repairSeconds: text(repairSeconds), repairUsd: text(repairUsd) }
}

function parseAmount(field: Amount, text: string) {
  if (text === '') return null
  const usd = field === 'modelUsd' || field === 'repairUsd'
  const valid = usd ? /^\d+(?:\.\d{1,6})?$/.test(text) && Number(text) <= 1_000_000 : /^\d+$/.test(text) && Number(text) <= 31_536_000
  return valid ? Number(text) : NaN
}

function readDraft(draft: Draft): ControlData {
  const { outcome, first, quality } = draft
  return { outcome, first, quality, seconds: parseAmount('seconds', draft.seconds), modelUsd: parseAmount('modelUsd', draft.modelUsd),
    repairSeconds: quality === 'affected' ? parseAmount('repairSeconds', draft.repairSeconds) : null,
    repairUsd: quality === 'affected' ? parseAmount('repairUsd', draft.repairUsd) : null }
}

function sameData(a: ControlData, b: ControlData | null | undefined) {
  return b && a.first === b.first && a.outcome === b.outcome && a.quality === b.quality && amounts.every(key => a[key] === b[key])
}

function Summary({ data, t }: { data: ControlData | null; t: HeliosTranslate }) {
  if (!data) return <span>{t('cohort.blank')}</span>
  return <div style={row}>
    <strong style={{ color: theme.primary }}>{t(`cohort.outcome.${data.outcome}`)}</strong>
    <span>{t('cohort.first')} · {t(`cohort.first.${data.first}`)}</span>
    <span>{t('cohort.quality')} · {t(`cohort.quality.${data.quality}`)}</span>
    {amounts.slice(0, data.quality === 'affected' ? 4 : 2).map(key => <span key={key}>{t(`cohort.${key}`)} · {data[key] ?? '—'}</span>)}
  </div>
}

function Editor({ draft, revision, current, change, save, cancel, t }: {
  draft: Draft; revision: number; current: ControlData | null; change: (draft: Draft) => void; save: (data: ControlData) => void; cancel: () => void; t: HeliosTranslate
}) {
  const { outcome, quality } = draft
  const applied = outcome === 'applied' || outcome === 'verified'
  const affected = quality === 'affected'
  const values = readDraft(draft)
  const data = controlSchema.safeParse(values)
  const stale = revision !== draft.revision
  const disabled = !data.success || !!sameData(values, current) || (quality !== 'unknown' && !draft.reviewed)
  const options = {
    outcome: controlSchema.shape.outcome.options.map(value => [value, t(`cohort.outcome.${value}`)] as const),
    first: controlSchema.shape.first.options.map(value => [value, t(`cohort.first.${value}`)] as const),
    quality: controlSchema.shape.quality.options.map(value => [value, t(`cohort.quality.${value}`)] as const),
  }
  const select = (field: keyof typeof options) => <label style={stack}>{t(`cohort.${field}`)}
    <select value={draft[field]} style={input} onChange={event => {
      const value = event.currentTarget.value
      const next = { ...draft, [field]: value }
      if (next.outcome !== 'verified' && next.outcome !== 'applied') next.quality = 'unknown'
      if (field !== 'first') next.reviewed = false
      change(next)
    }}>
      {options[field].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  </label>
  return <div style={stack}>
    {stale && <div role="alert" style={{ color: theme.warning }}>{t('cohort.changed')}</div>}
    <fieldset disabled={stale} style={{ ...stack, border: 0, padding: 0, margin: 0 }}>
      <div style={{ ...stack, gridTemplateColumns: 'repeat(auto-fit,minmax(min(176px,100%),1fr))' }}>
        {select('outcome')}{select('first')}{applied && select('quality')}
      </div>
      {quality === 'clean' && <div>{t('cohort.noRepair')}</div>}
      {quality !== 'unknown' && <label><input type="checkbox" checked={draft.reviewed}
        onChange={event => change({ ...draft, reviewed: event.currentTarget.checked })} /> {t('cohort.reviewed')}</label>}
      <div>{t('cohort.numbers')}</div>
      <div style={{ ...stack, gridTemplateColumns: 'repeat(auto-fit,minmax(min(156px,100%),1fr))' }}>
        {amounts.slice(0, affected ? 4 : 2).map(field => <label key={field} style={stack}>{t(`cohort.${field}`)}
          <input style={input} autoComplete="off" inputMode={field.endsWith('Usd') ? 'decimal' : 'numeric'}
            placeholder={t('cohort.first.unknown')} value={draft[field]} aria-invalid={Number.isNaN(values[field])}
            onChange={event => change({ ...draft, [field]: event.currentTarget.value })} />
        </label>)}
      </div>
    </fieldset>
    {!data.success && <div role="alert" style={{ color: theme.error }}>{t(amounts.some(key => Number.isNaN(values[key])) ? 'cohort.range' : 'cohort.firstRule')}</div>}
    <div style={row}>
      {stale ? <button type="button" style={buttonStyle('secondary')} onClick={() => change({ ...draft, revision, reviewed: false })}>{t('cohort.reuse')}</button>
        : <button type="button" style={buttonStyle('primary', disabled)} disabled={disabled} onClick={() => data.success && save(data.data)}>{t('cohort.save')}</button>}
      <button type="button" className="helios-link-button" onClick={cancel}>{t('cohort.cancel')}</button>
    </div>
  </div>
}

function Create({ workspace, batches, create, cancel, t, active }: {
  active: boolean; workspace: string; batches: CohortResult['batches']; create: (code: string, days: number) => void; cancel: () => void; t: HeliosTranslate
}) {
  const [code, setCode] = useState('')
  const [days, setDays] = useState(30)
  const [pendingScope, setPendingScope] = useState<string>()
  const confirm = pendingScope === workspace
  useEffect(() => setPendingScope(undefined), [workspace, active])
  const duplicate = batches.some(batch => batch.code === code)
  const disabled = duplicate || !cohortCode.safeParse(code).success
  const scope = workspace || t('center.filters.workspaceAll')
  const trigger = useRef<HTMLButtonElement>(null)
  return <div style={stack}>
    <div>{t('cohort.scope', { workspace: scope })}</div>
    <div style={row}>
      <label>{t('cohort.code')}{' '}<input style={{ ...input, width: '11ch' }} disabled={confirm} autoComplete="off" value={code}
        placeholder="B01" aria-invalid={!!code && disabled} onChange={event => setCode(event.currentTarget.value)} /></label>
      <label>{t('pilot.window')}{' '}<select style={input} value={days} disabled={confirm} onChange={event => setDays(Number(event.currentTarget.value))}>
        {[7, 30, 90].map(d => <option key={d} value={d}>{t('pilot.days', { days: d })}</option>)}
      </select></label>
      {!confirm && <>
        <button type="button" ref={trigger} disabled={disabled} style={buttonStyle('primary', disabled)} onClick={() => setPendingScope(workspace)}>{t('cohort.lock')}</button>
        <button type="button" className="helios-link-button" onClick={cancel}>{t('cohort.cancel')}</button>
      </>}
    </div>
    <span style={{ color: disabled && code ? theme.warning : theme.secondary }}>{t(duplicate ? 'cohort.duplicate' : 'cohort.codeRule')}</span>
    {confirm && <InlineConfirmation kind="primary" busy={false} label={t('cohort.lock')} description={t('cohort.confirm', { code, workspace: scope, days })}
      fallbackFocusRef={trigger} confirmLabel={t('cohort.create')} dismissLabel={t('cohort.cancel')} onConfirm={() => create(code, days)} onDismiss={() => setPendingScope(undefined)} />}
  </div>
}

export function CohortPanel({ sessionId, workspace, dataVersion, load, t, active, link }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'cohort.createError' | 'cohort.writeError' | 'cohort.readError'>()
  const [result, setResult] = useState<CohortResult>()
  const [version, setVersion] = useState('')
  const [code, setCode] = useState('')
  const [slot, setSlot] = useState(1)
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState<Draft>()
  const [removing, setRemoving] = useState(false)
  const [notice, setNotice] = useState<'cohort.saved' | 'cohort.cleared'>()
  const locked = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const stale = !creating && version !== dataVersion
  async function request(query: CohortQuery) {
    if (locked.current) return
    locked.current = true
    setError(undefined)
    setBusy(true)
    setRemoving(false)
    setCreating(false)
    setNotice(undefined)
    if (query.action === 'show') setCode(query.code)
    try {
      const response = await load(sessionId, query)
      if (query.action !== 'list' && response.report?.code !== query.code) throw new Error('Unexpected cohort')
      setResult(response)
      setVersion(dataVersion)
      if (query.action === 'create') { setCode(query.code); setSlot(1) }
      if (query.action === 'show' && draft?.revision === -1 && sameData(readDraft(draft), response.report?.slots.find(s => s.slot === slot)?.data)) {
        setDraft(undefined)
        setNotice('cohort.saved')
      }
      if (query.action === 'record') {
        setDraft(undefined)
        setNotice(query.data ? 'cohort.saved' : 'cohort.cleared')
      }
    } catch {
      // A timeout does not tell us whether the Host committed a write. Force a
      // fresh read and explicit comparison; never replay a change on reconnect.
      if (query.action === 'create') setCode('')
      if (query.action === 'record' && draft) setDraft({ ...draft, revision: -1 })
      setError(query.action === 'create' ? 'cohort.createError' : query.action === 'record' ? 'cohort.writeError' : 'cohort.readError')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }
  const refresh = () => request(code ? { action: 'show', code } : { action: 'list' })
  useEffect(() => {
    if (!active) { setRemoving(false); return }
    if (stale && !busy && !error) void refresh()
  }, [active, stale, busy, error])

  function members(report: CohortReport) {
    const selected = report.slots.find(item => item.slot === slot)
    if (!selected) return <div role="alert">{t('cohort.readError')}</div>
    const record = (data: ControlData | null) => request({ action: 'record', code: report.code, revision: report.revision, slot, data })
    return <>
      <div>{t('cohort.fixed', { created: formatDateTime(t, report.createdAt), size: report.size, asOf: formatDateTime(t, report.asOf) })}</div>
      <div style={row}>
        <label>{t('cohort.slot')}{' '}<select style={input} disabled={!!draft || removing || !!link.inspecting} value={slot} onChange={event => { setSlot(Number(event.currentTarget.value)); setNotice(undefined) }}>
          {report.slots.map(item => <option key={item.slot} value={item.slot}>#{item.slot} · {item.data ? t(`cohort.outcome.${item.data.outcome}`) : t('cohort.blank')}{item.missing ? ` · ${t('cohort.missing')}` : ''}</option>)}
        </select></label>
        {selected.runId && <button key={`${report.code}:${slot}:${selected.runId}`} type="button" className="helios-link-button" disabled={!!link.inspecting}
          aria-busy={link.inspecting === selected.runId} onClick={event => link.inspect(selected.runId!, event.currentTarget)}>
          {link.inspecting === selected.runId ? t('center.actions.loadingDetail') : t('cohort.run')} · {selected.runId.slice(0, 8)}
        </button>}
      </div>
      {selected.missing && <div style={{ color: theme.warning }}>{t('cohort.missingNote')}</div>}
      <Summary data={selected.data} t={t} />
      {notice && <span role="status" style={{ color: theme.success }}>{t(notice, { slot })}</span>}
      {removing ? <InlineConfirmation kind="danger" busy={false} label={t('cohort.remove')} description={t('cohort.removeNote', { code, slot })}
        fallbackFocusRef={trigger} confirmLabel={t('cohort.removeNow')} dismissLabel={t('cohort.cancel')} onConfirm={() => record(null)} onDismiss={() => setRemoving(false)} />
        : draft ? <><div>{t('cohort.note')}</div><Editor draft={draft} current={selected.data} revision={report.revision} change={setDraft} save={record} cancel={() => setDraft(undefined)} t={t} /></>
          : <div style={row}>
            <button type="button" style={buttonStyle('secondary')} onClick={() => { setNotice(undefined); setDraft(startDraft(selected.data, report.revision)) }}>{t(selected.data ? 'cohort.edit' : 'cohort.add')}</button>
            {selected.data && <button type="button" className="helios-link-button" style={{ color: theme.error }} onClick={() => setRemoving(true)}>{t('cohort.remove')}</button>}
          </div>}
      {draft || removing ? <span>{t('cohort.savedOnly')}</span> : <CohortComparison report={report} t={t} />}
    </>
  }
  // Keep only the local creation form while away. Never keep a hidden export
  // authorization, confirmation or old report in the document.
  if (!active && !creating) return null
  return <section hidden={!active} aria-label={t('cohort.title')} style={{ ...stack, display: active ? 'grid' : 'none', fontSize: 12, lineHeight: 1.65, overflowWrap: 'anywhere', color: theme.secondary }}>
    <div style={row}>
      {!creating && !removing && <button type="button" className="helios-link-button" disabled={busy} onClick={refresh}>{t('cohort.refresh')}</button>}
    </div>
    {error ? <div style={{ ...row, color: theme.error }}><span role="alert">{t(error)}</span>
      {code && <button type="button" className="helios-link-button" onClick={() => {
        setDraft(undefined); setCode(''); setSlot(1); void request({ action: 'list' })
      }}>{t(draft ? 'cohort.discardAndList' : 'cohort.backToList')}</button>}
    </div>
      : busy || stale ? <progress aria-label={t('cohort.busy')} style={{ width: '100%', height: 4, accentColor: theme.business }} />
        : result && (creating ? <Create active={active} workspace={workspace} batches={result.batches} t={t} cancel={() => setCreating(false)}
          create={(value, days) => request({ action: 'create', code: value, days, ...(workspace ? { workspace } : {}) })} />
          : <>
            <div style={row}>
              {result.batches.length ? <label>{t('cohort.select')}{' '}<select style={input} disabled={!!draft || removing} value={code} onChange={event => {
                setSlot(1); void request({ action: 'show', code: event.currentTarget.value })
              }}>
                <option value="" disabled>{t('cohort.choose')}</option>
                {result.batches.map(batch => <option key={batch.code} value={batch.code}>{batch.code} · {formatDateTime(t, batch.createdAt)}</option>)}
              </select></label> : <span>{t('cohort.empty')}</span>}
              <button type="button" ref={trigger} style={buttonStyle('secondary', !!draft || removing)} disabled={!!draft || removing} onClick={() => setCreating(true)}>{t('cohort.new')}</button>
            </div>
            {result.report && members(result.report)}
          </>)}
  </section>
}
