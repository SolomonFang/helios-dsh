import { useEffect, useState } from 'react'
import { firstSubmissions, pricedUsage, type PilotQuery, type PilotReport, type PilotRow } from '../pilot.js'
import { formatDateTime, formatDuration, type HeliosTranslate } from './copy.js'
import { theme } from './theme.js'
import { UsageDetails } from './usage.js'
import { PilotEffortDetails } from './effort-panel.js'
import { causes, defectCount } from '../quality.js'

export type PilotLoader = (sessionId: string, query: PilotQuery) => Promise<PilotReport>

interface Props {
  sessionId: string
  dataVersion?: number
  workspace: string
  load: PilotLoader
  t: HeliosTranslate
}

function rate(count: number, total: number) {
  return total ? `${Number((100 * count / total).toFixed(1))}% (${count}/${total})` : '—'
}

function FollowUp({ row, t }: { row: PilotRow; t: HeliosTranslate }) {
  const q = row.quality
  if (!q || !row.applied) return null
  return <details>
    <summary style={{ cursor: 'pointer' }}>
      <strong style={{ color: theme.primary }}>{t('quality.title')}</strong> · {t('pilot.reviews', {
        reviewed: q.reviewed, applied: row.applied, due: q.due, observing: q.observing, unknown: q.unknown,
      })}
      {q.lowRiskSevere > 0 && <strong style={{ color: theme.warning }}> · {t('pilot.calibrate', { count: q.lowRiskSevere })}</strong>}
    </summary>
    <div style={{ paddingInlineStart: 14 }}>
      {(q.due > 0 || q.observing > 0) && <div>{t('pilot.followUp')}</div>}
      {q.reviewed > 0 && <>
        <div>{t('pilot.impact', { rate: rate(q.affected, q.reviewed), severe: q.severeSamples, clean: q.cleanVerified })}</div>
        <div>{t('pilot.defects', { count: defectCount(q), severe: q.severe })}{causes.filter(k => q.byCause[k]).map(k =>
          <span key={k}> · {t(`quality.cause.${k}`)} {q.byCause[k]}</span>)}</div>
        {q.unratedSevere > 0 && <div>{t('pilot.unratedSevere', { count: q.unratedSevere })}</div>}
        <div>{t('pilot.repairs', { time: q.knownSeconds ? formatDuration(t, q.repairSeconds) : '—',
          usd: q.knownUsd ? money(q.repairUsd) : '—', missingTime: q.missingSeconds, missingUsd: q.missingUsd })}</div>
      </>}
      <div>{t('pilot.reviewRule')}</div>
    </div>
  </details>
}

function Results({ row, t }: { row: PilotRow; t: HeliosTranslate }) {
  const ms = row.medianApplyMs
  const median = ms === null ? '—' : ms > 0 && ms < 1000 ? t('activity.ms', { ms }) : formatDuration(t, ms / 1000)
  const submitted = firstSubmissions(row)
  const metrics = [
    [t('pilot.samples'), row.samples], [t('pilot.runs'), row.runs],
    [t('pilot.applyRate'), rate(row.applied, row.samples)],
    [t('pilot.verifiedRate'), rate(row.verifiedApplied, row.samples)],
    [t('pilot.firstRate'), rate(row.firstApproved, submitted)],
    [t('pilot.median'), `${median} · ${t('pilot.timed', { count: row.timed })}`],
    [t('activity.decisions'), row.decisions], [t('activity.rework'), row.reworkRequests],
  ] as const
  return <div style={{ display: 'grid', gap: 4 }}>
    <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(132px, 100%), 1fr))', gap: 8, margin: '4px 0' }}>
      {metrics.map(([label, value]) => <div key={label}>
        <dt>{label}</dt>
        <dd style={{ margin: 0, fontSize: 14, fontWeight: 600, color: theme.primary }}>{value}</dd>
      </div>)}
    </dl>
    <UsageDetails t={t} usage={row.usage} />
    <FollowUp row={row} t={t} />
    {row.effort && <PilotEffortDetails t={t} effort={row.effort} samples={row.samples} verifiedApplied={row.verifiedApplied} />}
    <div>{t('pilot.outcomes', {
      applied: row.applied, completed: row.completed, open: row.open,
      discarded: row.discarded, cancelled: row.cancelled, failed: row.failed,
    })}</div>
    <div>{t('pilot.first', {
      total: submitted, approved: row.firstApproved, rejected: row.firstRejected,
      pending: row.firstPending, interrupted: row.firstInterrupted,
    })}</div>
    <div>{t('pilot.standalone', { count: row.standalone })}</div>
    <div style={{ color: row.unratedApplied ? theme.warning : undefined }}>{t('pilot.unrated', { count: row.unratedApplied })}</div>
  </div>
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })
const money = (n: number) => n > 0 && n < 0.000001 ? '< $0.000001' : usd.format(n)

// A local scenario, never part of a Host query, a saved setting or a chat entry.
function CostScenario({ report, t }: { report: PilotReport; t: HeliosTranslate }) {
  const [rate, setRate] = useState('')
  const valid = /^\d+(?:\.\d{1,2})?$/.test(rate) && Number(rate) <= 1_000_000
  function result(row: PilotRow) {
    const { effort } = row
    if (!effort || !row.verifiedApplied || effort.activeTimers || effort.confirmedSamples !== row.samples) return t('pilot.costLabor')
    const usage = pricedUsage(row)
    if (!usage) return t('pilot.costUsage')
    const labor = effort.seconds * Number(rate) / 3600
    const base = labor + usage.estimatedUsd
    const q = row.quality
    const repair = q ? q.repairSeconds * Number(rate) / 3600 + q.repairUsd : 0
    const adjusted = !q || q.reviewed !== row.applied ? t('pilot.incompleteReview')
      : q.missingSeconds || q.missingUsd ? t('pilot.missingRepair')
        : !q.cleanVerified ? t('pilot.noClean')
          : t('pilot.adjusted', { repair: money(repair), count: q.cleanVerified, unit: money((base + repair) / q.cleanVerified) })
    return <>{t('pilot.costResult', { labor: money(labor), model: money(usage.estimatedUsd), count: row.verifiedApplied,
      unit: money(base / row.verifiedApplied) })}<div>{adjusted}</div></>
  }
  return <details onToggle={e => { if (!e.currentTarget.open) setRate('') }}>
    <summary style={{ cursor: 'pointer', color: theme.primary }}>{t('pilot.cost')}</summary>
    <div>{t('pilot.costRule')}</div>
    <div>{t('pilot.adjustedRule')}</div>
    <label>{t('pilot.hourly')}{' '}
      <input autoComplete="off" inputMode="decimal" maxLength={12} value={rate} onChange={e => setRate(e.currentTarget.value)}
        style={{ font: 'inherit', width: '12ch', padding: 5, color: theme.primary, background: theme.input, border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusSmall }} />
    </label>
    {rate && (valid ? <div aria-live="polite">{[report.total, ...report.byRisk].map(row => <div key={row.risk}>
      <strong>{row.risk === 'all' ? t('pilot.all') : row.risk === 'unknown' ? t('center.item.unrated') : row.risk}</strong> · {result(row)}
    </div>)}</div> : <div role="alert">{t('pilot.badRate')}</div>)}
  </details>
}

function Report({ report, t }: { report: PilotReport; t: HeliosTranslate }) {
  const groups = report.byRisk.filter(row => row.samples > 0)
  return <>
    <div><time dateTime={report.from}>{formatDateTime(t, report.from)}</time> – <time dateTime={report.asOf}>{formatDateTime(t, report.asOf)}</time></div>
    {report.total.samples === 0 ? <div role="status">{t('pilot.empty')}</div> : <>
      <Results row={report.total} t={t} />
      <div>{t('pilot.note')}</div>
      {groups.length > 0 && <strong style={{ color: theme.primary }}>{t('pilot.group')}</strong>}
      {groups.map(row => <details key={row.risk} style={{ borderTop: `1px solid ${theme.border}`, paddingTop: 5 }}>
        <summary style={{ cursor: 'pointer' }}>
          <strong style={{ color: theme.primary }}>{row.risk === 'unknown' ? t('center.item.unrated') : row.risk}</strong>
          {' · '}{t('pilot.samples')} {row.samples} · {t('pilot.applyRate')} {rate(row.applied, row.samples)}
          {' · '}{t('pilot.firstRate')} {rate(row.firstApproved, firstSubmissions(row))}
        </summary>
        <Results row={row} t={t} />
      </details>)}
      {report.total.effort && <CostScenario report={report} t={t} />}
    </>}
  </>
}

function Query({ sessionId, workspace, days, load, t }: Props & { days: number }) {
  const [refresh, setRefresh] = useState(0)
  const [result, setResult] = useState<PilotReport | 'loading' | 'failed'>('loading')
  useEffect(() => {
    let cancelled = false
    async function read() {
      setResult('loading')
      const report = await load(sessionId, workspace ? { days, workspace } : { days })
      if (!cancelled) setResult(report.days === days ? report : 'failed')
    }
    void read().catch(() => { if (!cancelled) setResult('failed') })
    return () => { cancelled = true }
  }, [sessionId, workspace, days, load, refresh])
  return <div aria-busy={result === 'loading'} style={{ display: 'grid', gap: 6 }}>
    <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 12px' }}>
      <span style={{ flex: '1 1 240px' }}>{t('pilot.scope', { workspace: workspace || t('center.filters.workspaceAll') })}</span>
      <button type="button" className="helios-link-button" disabled={result === 'loading'} onClick={() => setRefresh(n => n + 1)}>
        {t(result === 'failed' ? 'action.retry' : 'pilot.refresh')}
      </button>
    </div>
    {result === 'loading' ? <progress aria-label={t('pilot.loading')} style={{ width: '100%', height: 4, accentColor: theme.business }} />
      : result === 'failed' ? <div role="alert" style={{ color: theme.error }}>{t('pilot.failed')}</div>
        : <Report report={result} t={t} />}
  </div>
}

export function PilotPanel(props: Props & { active: boolean }) {
  const { t, workspace } = props
  const [days, setDays] = useState(30)
  if (!props.active) return null
  return <section aria-label={t('pilot.title')} style={{ display: 'grid', gap: 6, minWidth: 0, color: theme.secondary, fontSize: 12, lineHeight: 1.65, overflowWrap: 'anywhere' }}>
      <label>{t('pilot.window')}{' '}
        <select value={days} onChange={event => setDays(Number(event.currentTarget.value))}
          style={{ minHeight: 30, border: `1px solid ${theme.border}`, background: theme.input, color: theme.primary, borderRadius: theme.radiusSmall, font: 'inherit', paddingInline: 6 }}>
          {[7, 30, 90].map(value => <option key={value} value={value}>{t('pilot.days', { days: value })}</option>)}
        </select>
      </label>
      {/* Remount on scope changes so no previous sample is visible even before effects run. */}
      <Query key={JSON.stringify([workspace, days, props.dataVersion])} {...props} days={days} />
      <details>
        <summary style={{ cursor: 'pointer' }}>{t('pilot.method')}</summary>
        <div>{t('pilot.cohort')}</div>
        <div>{t('pilot.state')}</div>
        <div>{t('pilot.denominator')}</div>
        <div>{t('pilot.verified')}</div>
        <div>{t('pilot.usage')}</div>
      </details>
  </section>
}
