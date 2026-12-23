import { useId, useMemo, useState } from 'react'
import type { RunSnapshot, StageOutput } from '../domain.js'
import { runStageKind } from '../stage-kind.js'
import type { HeliosTranslate } from './copy.js'
import { theme, tone } from './theme.js'

interface ComparisonProps {
  run: RunSnapshot
  selectedStageId: string
  selectedAttempt: number | null
  onBackToCurrent: () => void
  t: HeliosTranslate
}

interface Edit { added: boolean; line: number; text: string }

// Bound both the LCS table and the rendered DOM. Never silently truncate a diff:
// a missing line could change the meaning of the design being reviewed.
function changes(before: string, after: string): Edit[] | 'clipped' | 'large' {
  const clipped = /(?:…|\.\.\.)\[truncated(?: \d+ characters)?\]\s*$/
  if (clipped.test(before) || clipped.test(after)) return 'clipped'
  if (Math.max(before.length, after.length) > 48_000) return 'large'
  const a = before.split(/\r?\n/)
  const b = after.split(/\r?\n/)
  let start = 0
  while (start < a.length && a[start] === b[start]) start++
  while (a.length > start && b.length > start && a.at(-1) === b.at(-1)) {
    a.pop()
    b.pop()
  }
  const width = b.length - start + 1
  const cells = (a.length - start + 1) * width
  if (cells > 500_000) return 'large'
  const lcs = new Uint16Array(cells)
  const index = (i: number, j: number) => (i - start) * width + j - start
  for (let i = a.length - 1; i >= start; i--) {
    for (let j = b.length - 1; j >= start; j--) {
      const k = index(i, j)
      lcs[k] = a[i] === b[j] ? 1 + lcs[k + width + 1]! : Math.max(lcs[k + width]!, lcs[k + 1]!)
    }
  }
  const edits: Edit[] = []
  let i = start, j = start
  while (i < a.length || j < b.length) {
    const k = index(i, j)
    if (a[i] === b[j]) { i++; j++ }
    else if (j === b.length || (i < a.length && lcs[k + width]! >= lcs[k + 1]!)) {
      edits.push({ added: false, line: i + 1, text: a[i++]! })
    } else {
      edits.push({ added: true, line: j + 1, text: b[j++]! })
    }
    if (edits.length > 200) return 'large'
  }
  return edits
}

function TextChanges({ title, before, after, t }: { title: string; before: string; after: string; t: HeliosTranslate }) {
  const edits = useMemo(() => changes(before, after), [before, after])
  if (edits === 'clipped' || edits === 'large') {
    return <div style={{ color: theme.warning }}>{title} · {edits === 'clipped' ? t('comparison.clipped') : t('comparison.large', { before: before.length, after: after.length })}</div>
  }
  const added = edits.filter(edit => edit.added).length
  return <div>
    <div>{title} · {edits.length ? t('comparison.counts', { added, removed: edits.length - added }) : t('comparison.same')}</div>
    {edits.length ? <div role="region" aria-label={title} tabIndex={0} style={{ marginTop: 4, maxHeight: 260, overflow: 'auto', background: theme.inset, borderRadius: theme.radiusSmall }}>
      {edits.map((edit, index) => {
        const color = edit.added ? theme.success : theme.error
        const Tag = edit.added ? 'ins' : 'del'
        const label = t(edit.added ? 'comparison.added' : 'comparison.removed', { line: edit.line })
        return <Tag key={index} style={{ display: 'flex', padding: '3px 8px', gap: 10, background: tone(color, 8), textDecoration: 'none' }}>
          <code aria-label={label} title={label} style={{ color, flexShrink: 0, minWidth: '4ch' }}>{edit.added ? '+' : '−'}{edit.line}</code>
          <span style={{ color: theme.primary, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: 0 }}>{edit.text}</span>
        </Tag>
      })}
    </div> : null}
  </div>
}

function StructuredChanges({ before, after, t }: { before: StageOutput; after: StageOutput; t: HeliosTranslate }) {
  const fields = useMemo(() => {
    const changed = (key: keyof StageOutput) => JSON.stringify(before[key]) !== JSON.stringify(after[key])
    return [
      changed('tasks') && t('comparison.tasks'),
      changed('acceptanceCriteria') && t('comparison.criteria'),
      changed('coverage') && t('comparison.coverage'),
      changed('contract') && t('comparison.contract'),
      changed('interfaces') && t('comparison.interfaces'),
      changed('findings') && t('comparison.findings'),
      changed('checks') && t('comparison.checks'),
      (changed('repositoryPaths') || changed('repositoryRoles') || changed('repositoryExclusions')) && t('comparison.repositories'),
    ].filter(Boolean).join(t('card.listSeparator'))
  }, [before, after, t])
  return fields ? <div style={{ color: theme.warning }}>{t('comparison.structured', { fields })}</div> : null
}

export function ApprovalComparison({ run, selectedStageId, selectedAttempt, onBackToCurrent, t }: ComparisonProps) {
  if (run.status !== 'waiting_approval' || selectedStageId !== run.currentStage) return null
  const history = run.stages[selectedStageId]?.history ?? []
  const latest = history.at(-1)
  if (!latest?.output) return null
  const historical = selectedAttempt !== null && selectedAttempt !== latest.attempt
  const earlier = history.slice(0, -1).flatMap(item =>
    item.output && (!historical || item.attempt === selectedAttempt) ? [{ attempt: item.attempt, output: item.output }] : [])
  if (!earlier.length) return null
  return <ComparisonPanel key={`${run.id}:${selectedStageId}:${selectedAttempt}:${latest.attempt}`} earlier={earlier} latest={latest.output}
    design={runStageKind(run, selectedStageId) === 'design'} to={latest.attempt} historical={historical} onBackToCurrent={onBackToCurrent} t={t} />
}

function ComparisonPanel({ earlier, latest, to, historical, design, onBackToCurrent, t }: Pick<ComparisonProps, 'onBackToCurrent' | 't'> & {
  design: boolean
  earlier: { attempt: number; output: StageOutput }[]
  latest: StageOutput
  to: number
  historical: boolean
}) {
  const id = useId()
  const [open, setOpen] = useState(historical)
  const [from, setFrom] = useState(earlier.at(-1)!.attempt)
  const basis = earlier.find(item => item.attempt === from) ?? earlier.at(-1)!
  return <div style={{ minWidth: 0, color: theme.secondary, fontSize: 12, lineHeight: 1.6 }}>
    <button type="button" className="helios-link-button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <span aria-hidden="true">{open ? '▾' : '▸'}</span> {t(design ? 'comparison.title' : 'decision.compare', { from: basis.attempt, to })}
    </button>
    <div id={id} hidden={!open}>
      {open ? <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 8, marginTop: 6 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {earlier.length > 1 ? <select aria-label={t('comparison.history')} value={basis.attempt} onChange={event => setFrom(Number(event.currentTarget.value))}
            style={{ padding: '4px 8px', borderRadius: theme.radiusSmall, background: theme.input, border: `1px solid ${theme.borderStrong}`, color: theme.primary, font: 'inherit' }}>
            {earlier.map(item => <option key={item.attempt} value={item.attempt}>{t('comparison.version', { attempt: item.attempt })}</option>)}
          </select> : null}
          <strong>{t('comparison.current', { attempt: to })}</strong>
          {historical ? <button type="button" className="helios-link-button" onClick={onBackToCurrent}>{t('comparison.back', { attempt: to })}</button> : null}
        </div>
        <StructuredChanges before={basis.output} after={latest} t={t} />
        <TextChanges title={t('comparison.summary')} before={basis.output.summary} after={latest.summary} t={t} />
        <TextChanges title={t('comparison.artifact')} before={basis.output.artifact} after={latest.artifact} t={t} />
      </div> : null}
    </div>
  </div>
}
