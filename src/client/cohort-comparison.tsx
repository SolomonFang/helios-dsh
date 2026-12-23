import { useState } from 'react'
import type { CohortReport } from '../cohort.js'
import { comparison, exportCohort, formatValue, hourlyRate } from '../cohort-comparison.js'
import { getActiveLocale, type HeliosTranslate } from './copy.js'
import { theme } from './theme.js'
import { buttonStyle } from './ui.js'

export function CohortComparison({ report, t }: { report: CohortReport; t: HeliosTranslate }) {
  // Never retain a rate or export consent across snapshots.
  return <Snapshot key={JSON.stringify([report.code, report.asOf, report.revision])} report={report} t={t} />
}

function Snapshot({ report, t }: { report: CohortReport; t: HeliosTranslate }) {
  const [rate, setRate] = useState('')
  const [includeRate, setIncludeRate] = useState(false)
  const [error, setError] = useState(false)
  const hourly = hourlyRate(rate)
  const language = getActiveLocale().startsWith('zh') ? 'zh' : 'en'
  const { rows, headers, notes } = comparison(report, language, hourly)
  function download(format: 'md' | 'csv') {
    setError(false)
    try {
      const source = exportCohort(report, language, format, includeRate ? hourly : null)
      const csv = format === 'csv'
      const blob = new Blob([csv ? '\uFEFF' : '', source], { type: csv ? 'text/csv;charset=utf-8' : 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = `helios-${report.code}-${report.asOf.slice(0, 10)}-r${report.revision}.${format}`
        link.click()
      } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000) }
    } catch { setError(true) }
  }
  return <details onToggle={event => {
    if (!event.currentTarget.open) { setRate(''); setIncludeRate(false); setError(false) }
  }}>
    <summary style={{ color: theme.primary, cursor: 'pointer' }}>{t('pilot.compare')}</summary>
    <div style={{ display: 'grid', gap: 6, paddingBlock: 6 }}>
      <label>{t('pilot.hourly')}{' '}
        <input autoComplete="off" inputMode="decimal" maxLength={12} value={rate} aria-invalid={!!rate && hourly === null}
          onChange={e => { setRate(e.currentTarget.value); setIncludeRate(false) }}
          style={{ font: 'inherit', width: '12ch', padding: 5, color: theme.primary, background: theme.input,
            border: `1px solid ${theme.borderStrong}`, borderRadius: theme.radiusSmall }} />
      </label>
      {rate && hourly === null && <div role="alert" style={{ color: theme.error }}>{t('pilot.badRate')}</div>}
      <div role="status">{notes.map(note => <div key={note}>{note}</div>)}</div>
      <div style={{ overflowX: 'auto' }}>
        <table aria-label={t('pilot.compare')} style={{ width: '100%', fontVariantNumeric: 'tabular-nums', textAlign: 'end', borderCollapse: 'collapse' }}>
          <thead><tr>{headers.map((head, index) => <th key={head} scope="col" style={{ textAlign: index ? 'end' : 'start', padding: 4 }}>{head}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.key} style={{ borderTop: `1px solid ${theme.border}` }}>
            <th scope="row" style={{ fontWeight: 400, textAlign: 'start', padding: 4 }}>{row.label}</th>
            {[row.helios, row.control, row.delta].map((v, i) => <td key={i} style={{ padding: 4, whiteSpace: 'nowrap', color: theme.primary }}>{formatValue(v)}</td>)}
          </tr>)}</tbody>
        </table>
      </div>
      <div>{t('pilot.exportPrivacy')}</div>
      {hourly !== null && <label><input type="checkbox" checked={includeRate} onChange={e => setIncludeRate(e.currentTarget.checked)} /> {t('pilot.exportRate')}</label>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {(['md', 'csv'] as const).map(format => <button key={format} type="button" style={buttonStyle('secondary')}
          onClick={() => download(format)}>{t('pilot.exportFile', { format: format === 'md' ? 'Markdown' : 'CSV' })}</button>)}
      </div>
      {error && <div role="alert" style={{ color: theme.error }}>{t('pilot.exportFailure', { code: report.code })}</div>}
    </div>
  </details>
}
