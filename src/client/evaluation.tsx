import { useEffect, useMemo, useState } from 'react'
import type { DueReviewPage } from '../quality.js'
import { CohortPanel } from './cohort-panel.js'
import { PilotPanel } from './pilot-panel.js'
import type { CenterItem, RunCenterDriver } from './run-center.js'
import { runCenterTitle, workspaceDisplayLabels } from './run-center-logic.js'
import { formatDateTime, type HeliosTranslate } from './copy.js'

export interface RunLink {
  inspect: (runId: string, trigger: HTMLElement) => void
  inspecting: string
}

interface Props {
  sessionId: string
  active: boolean
  driver: Pick<RunCenterDriver, 'pilot' | 'cohort' | 'dueReviews'>
  dataVersion: number
  catalog: CenterItem[]
  workspaces: string[]
  link: RunLink
  t: HeliosTranslate
}

// The profile-wide queue must not be reconstructed from the 500-row catalog.
// Use the catalog only to label known runs. Inspect on demand, never per row.
function DueReviews({ sessionId, load, link, t, catalog, dataVersion }: Pick<Props, 'sessionId' | 'link' | 't' | 'catalog' | 'dataVersion'> & {
  load: NonNullable<RunCenterDriver['dueReviews']>
}) {
  const [pages, setPages] = useState<string[]>([])
  const [result, setResult] = useState<DueReviewPage | 'failed' | 'loading'>('loading')
  useEffect(() => {
    let stale = false
    setResult('loading')
    void load(sessionId, pages.at(-1)).then(page => {
      if (!stale) setResult(page)
    }, () => { if (!stale) setResult('failed') })
    return () => { stale = true }
  }, [sessionId, load, pages, dataVersion])
  function go(next: string[]) {
    setResult('loading')
    setPages(next)
  }
  const page = typeof result === 'object' ? result : null
  return <section className="helios-review-queue" aria-label={t('center.review.title')} aria-busy={result === 'loading'}>
    <div>
      <button type="button" className="helios-link-button" disabled={result === 'loading'} onClick={() => go([])}>{t('center.review.refresh')}</button>
      {pages.length > 0 && <button type="button" className="helios-link-button" disabled={result === 'loading'} onClick={() => go(pages.slice(0, -1))}>{t('center.review.previous')}</button>}
      {page?.after && <button type="button" className="helios-link-button" onClick={() => go([...pages, page.after!])}>{t('center.review.next')}</button>}
    </div>
    {result === 'loading' && <progress aria-label={t('center.loading')} />}
    {result === 'failed' && <div role="alert">{t('center.review.error')} <button type="button" className="helios-link-button" onClick={() => go([...pages])}>{t('action.retry')}</button></div>}
    {page && !page.items.length && <span role="status">{t(pages.length ? 'center.review.end' : 'center.review.empty')}</span>}
    {page?.items.map(({ runId, dueAt }) => {
      const run = catalog.find(item => item.id === runId)
      return <button key={runId} type="button" className="helios-review-item" disabled={!!link.inspecting}
        aria-busy={link.inspecting === runId} onClick={event => link.inspect(runId, event.currentTarget)}>
        <strong>{run ? runCenterTitle(run) : runId}</strong>
        <time dateTime={dueAt}>{t('center.review.due', { time: formatDateTime(t, dueAt) })}</time>
        <span>{link.inspecting === runId ? t('center.actions.loadingDetail') : t('center.review.open')}</span>
      </button>
    })}
  </section>
}

const tools = [
  ['pilot', 'pilot.title', 'center.eval.rolling'],
  ['cohort', 'cohort.title', 'center.eval.fixed'],
  ['dueReviews', 'center.review.title', 'center.eval.due'],
] as const

/** Session-local scope. Keep the form owners alive while their queries, DOM
 * and cost scenarios are inactive. Only the selected tool may start a read. */
export function Evaluation({ sessionId, active, driver, dataVersion, catalog, workspaces, link, t }: Props) {
  const [workspace, setWorkspace] = useState('')
  const [selected, setSelected] = useState<typeof tools[number][0]>()
  const [visit, setVisit] = useState(0)
  const workspaceLabels = useMemo(() => workspaceDisplayLabels(workspaces), [workspaces])
  const current = active ? selected : undefined
  return <>
    {active && <div className="helios-evaluation-tools" role="group" aria-label={t('center.eval.title')}>
      {tools.map(([key, label, hint]) => driver[key] && <button type="button" key={key} aria-pressed={current === key}
        aria-label={t(label)} disabled={!!link.inspecting} onClick={() => {
          setSelected(current === key ? undefined : key)
          setVisit(n => n + 1)
        }}>
        <strong>{t(label)}</strong><span>{t(hint)}</span>
      </button>)}
    </div>}
    {(current === 'pilot' || current === 'cohort') && <div className="helios-run-center-filters">
      <label>{t(current === 'pilot' ? 'center.eval.workspace' : 'center.eval.creation')}{' '}
        <select aria-label={t('center.eval.workspace')} value={workspace} onChange={event => setWorkspace(event.target.value)}>
          <option value="">{t('center.filters.workspaceAll')}</option>
          {[...new Set([...workspaces, workspace])].filter(Boolean).map(path => <option key={path} value={path} title={path}>{workspaceLabels.get(path) ?? path}</option>)}
        </select>
      </label>
    </div>}
    {driver.pilot && <PilotPanel active={current === 'pilot'} {...{ sessionId, workspace, dataVersion, t }} load={driver.pilot} />}
    {driver.cohort && <CohortPanel active={current === 'cohort'} {...{ sessionId, workspace, link, t }}
      dataVersion={`${visit}:${dataVersion}`} load={driver.cohort} />}
    {current === 'dueReviews' && driver.dueReviews && <DueReviews {...{ sessionId, catalog, link, t, dataVersion }} load={driver.dueReviews} />}
  </>
}
