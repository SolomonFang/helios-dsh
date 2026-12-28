import { memo, useMemo } from 'react'
import type { CenterItem, RunAction, RunCenterDriver } from './run-center.js'
import { actionLabel, formatDateTime, formatDuration, stageLabel, statusLabel, type HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'
import { canDeleteRun, nextActionFor, runCenterDisplayStatus, runCenterTitle, workbenchGroups, workspaceDisplayLabels } from './run-center-logic.js'
import { runDetailIntentForAction, type RunDetailIntent } from './run-card-logic.js'
interface ListProps {
  groups: Record<(typeof workbenchGroups)[number], CenterItem[]>
  actions: ReadonlyMap<string, RunAction>
  inspecting: string
  detailErrorId?: string
  now: number
  loading: boolean
  onInspect: (runId: string, trigger: HTMLElement, intent?: RunDetailIntent) => void
  onDelete: (item: CenterItem, trigger: HTMLButtonElement) => void
  openSession: RunCenterDriver['openSession']
  t: HeliosTranslate
}

const RunCenterRow = memo(function RunCenterRow({ run, operation, inspecting, detailErrorId, now, attention, seriesLatest = false, workspaceLabel, onInspect, onDelete, openSession, t }: {
  run: CenterItem
  operation: RunAction | undefined
  inspecting: string
  detailErrorId: string
  attention: boolean
  seriesLatest?: boolean
  workspaceLabel: string
  now: number
  onInspect: ListProps['onInspect']
  onDelete: ListProps['onDelete']
  openSession: ListProps['openSession']
  t: HeliosTranslate
}) {
  const busy = operation?.state === 'pending'
  const next = nextActionFor(run)
  const detailFailed = detailErrorId === run.id
  const intent = runDetailIntentForAction(next)
  const label = actionLabel(t, detailFailed ? 'retry' : next ?? 'detail')
  const pending = inspecting === run.id
  const taskLabel = runCenterTitle(run)
  const displayStatus = runCenterDisplayStatus(run)
  const since = attention ? run.attentionSince : undefined
  const updated = formatDateTime(t, since ?? run.updatedAt)
  const showProgressSummary = !attention && (run.status === 'running' || run.status === 'queued') && !next && run.summary
  const deletable = canDeleteRun(run)
  return <article className="helios-run-center-card" data-attention={attention} aria-label={taskLabel} aria-busy={busy && !operation?.message}>
    <div className="helios-run-center-card-topline">
      <span className="helios-run-center-card-status" data-status={displayStatus}><span />{statusLabel(t, displayStatus)}</span>
      {seriesLatest ? <span className="helios-run-latest">{t('center.item.latestRun')}</span> : null}
      {run.deliveryState === 'pending' && displayStatus !== 'pending' ? <span>{t('center.item.isolated')}</span> : null}
      <span data-risk={run.riskLevel}>{run.riskLevel ? t('center.item.risk', { level: run.riskLevel }) : t('center.item.unrated')}</span>
      <time dateTime={since ?? run.updatedAt} title={updated}>{since ? t('center.item.elapsed', { duration: formatDuration(t, (now - Date.parse(since)) / 1000) }) : updated}</time>
    </div>
    <button type="button" disabled={pending} className="helios-run-center-card-title" aria-label={t('center.item.detailAria', { task: taskLabel })} onClick={event => onInspect(run.id, event.currentTarget, intent)}>
      <strong>{taskLabel}</strong>
    </button>
    {detailFailed ? <p role="alert" className="helios-run-center-card-error">{t('center.item.detailFailed')}</p> : next ? <p className="helios-run-center-card-reason">{t(`center.reason.${next}`)}</p> : null}
    {!detailFailed && showProgressSummary ? <p className="helios-run-center-card-summary">{run.summary}</p> : null}
    <div className="helios-run-center-card-actions">
      {next ? <button type="button" className="helios-primary-action" disabled={busy || inspecting !== ''} aria-busy={pending} aria-label={t('center.item.actionAria', { action: label, task: taskLabel })} onClick={event => onInspect(run.id, event.currentTarget, intent)}>{pending ? <span className="helios-spinner" /> : null}{label}</button> : null}
      {!next ? <button type="button" disabled={inspecting !== '' || busy} aria-busy={pending} aria-label={t('center.item.actionAria', { action: label, task: taskLabel })} onClick={event => onInspect(run.id, event.currentTarget, intent)}>{pending ? <span className="helios-spinner" /> : <Icon name={detailFailed ? 'refresh' : 'chevron'} size={13} />}{label}</button> : null}
      {openSession ? <button type="button" className="helios-run-center-card-open" aria-label={t('center.item.openSessionAria', { task: taskLabel })} onClick={() => openSession(run.sessionId)}><Icon name="arrow" size={13} />{actionLabel(t, 'openSession')}</button> : null}
      {deletable && <details className="helios-run-more">
        <summary aria-label={t('center.item.moreAria', { task: taskLabel })}>{t('center.item.more')}</summary>
        <button type="button" className="helios-danger-action helios-run-center-card-delete" disabled={busy} title={t('center.confirm.deleteTitle')} aria-label={t('center.item.deleteAria', { task: taskLabel })} aria-busy={busy && operation?.action === 'delete'} onClick={event => onDelete(run, event.currentTarget)}>
          {busy && operation?.action === 'delete' ? <span className="helios-spinner" /> : <Icon name="x" size={13} />}{actionLabel(t, 'delete')}
        </button>
      </details>}
    </div>
    <div className="helios-run-center-card-context">
      {run.requirementId ? <span>{run.requirementId}</span> : null}
      {run.iterationId ? <span>{t('center.item.iteration', { id: run.iterationId })}</span> : null}
      <span>{stageLabel(t, run.currentStage)}</span>
      <span>{t('center.item.repositories', { count: run.repositories.length })}</span>
      <span title={run.workspace || undefined}>{workspaceLabel || t('center.item.unknownWorkspace')}</span>
    </div>
    {operation?.message ? <p role={operation.state === 'failed' ? 'alert' : 'status'} className={operation.state === 'failed' ? 'helios-run-center-card-error' : 'helios-run-center-card-summary'}>{operation.message}</p> : null}
  </article>
})

interface HistorySeries {
  latest: CenterItem
  older: CenterItem[]
}

function historySeries(items: CenterItem[]): HistorySeries[] {
  const series = new Map<string, HistorySeries>()
  for (const run of items) {
    const key = run.requirementId ? JSON.stringify([run.workspace, run.requirementId, run.iterationId ?? '']) : `run:${run.id}`
    const existing = series.get(key)
    if (existing) existing.older.push(run)
    else series.set(key, { latest: run, older: [] })
  }
  return [...series.values()]
}

/** Keep search and detail-draft keystrokes out of hundreds of row renderers.
 * A successful poll still changes `now`, so waiting labels remain live. */
export const RunCenterList = memo(function RunCenterList({ groups, actions, inspecting, detailErrorId = '', now, loading, onInspect, onDelete, openSession, t }: ListProps) {
  const workspaceLabels = useMemo(() => workspaceDisplayLabels(workbenchGroups.flatMap(group => groups[group].map(run => run.workspace))), [groups])
  const history = useMemo(() => historySeries(groups.history), [groups.history])
  const renderRow = (run: CenterItem, waiting: boolean, seriesLatest = false) => <RunCenterRow
    key={run.id} run={run} operation={actions.get(run.id)} inspecting={inspecting} detailErrorId={detailErrorId}
    now={waiting ? now : 0} attention={waiting} seriesLatest={seriesLatest} workspaceLabel={workspaceLabels.get(run.workspace) ?? run.workspace}
    onInspect={onInspect} onDelete={onDelete} openSession={openSession} t={t} />
  return <div className="helios-run-center-workbench" aria-busy={loading}>
    {workbenchGroups.map(group => {
      const items = groups[group]
      if (!items.length) return null
      const waiting = group === 'attention'
      return <section key={group} data-group={group} aria-label={t(`center.group.${group}`)}>
        <header className="helios-run-center-group-header">
          <h3>{t(`center.group.${group}`)} · {items.length}</h3>
          {waiting ? <span>{t('center.group.order')}</span> : null}
        </header>
        <div className="helios-run-center-rows">
          {group === 'history' ? history.map(({ latest, older }) => <div className="helios-run-related" key={latest.id}>
            {renderRow(latest, false, older.length > 0)}
            {older.length ? <details className="helios-run-related-history">
              <summary>{t('center.item.olderRuns', { count: older.length })}</summary>
              <div className="helios-run-center-rows">{older.map(run => renderRow(run, false))}</div>
            </details> : null}
          </div>) : items.map(run => renderRow(run, waiting))}
        </div>
      </section>
    })}
  </div>
})
