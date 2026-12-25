import { memo, useMemo } from 'react'
import type { CenterItem, RunAction, RunCenterDriver } from './run-center.js'
import { actionLabel, formatDateTime, formatDuration, stageLabel, statusLabel, type HeliosTranslate } from './copy.js'
import { Icon } from './icons.js'
import { canDeleteRun, nextActionFor, runCenterDisplayStatus, runCenterTitle, workbenchGroups, workspaceDisplayLabels } from './run-center-logic.js'
interface ListProps {
  groups: Record<(typeof workbenchGroups)[number], CenterItem[]>
  actions: ReadonlyMap<string, RunAction>
  inspecting: string
  now: number
  loading: boolean
  onInspect: (runId: string, trigger: HTMLElement) => void
  onDelete: (item: CenterItem, trigger: HTMLButtonElement) => void
  openSession: RunCenterDriver['openSession']
  t: HeliosTranslate
}

const RunCenterRow = memo(function RunCenterRow({ run, operation, inspecting, now, attention, workspaceLabel, onInspect, onDelete, openSession, t }: {
  run: CenterItem
  operation: RunAction | undefined
  inspecting: string
  attention: boolean
  workspaceLabel: string
  now: number
  onInspect: ListProps['onInspect']
  onDelete: ListProps['onDelete']
  openSession: ListProps['openSession']
  t: HeliosTranslate
}) {
  const busy = operation?.state === 'pending'
  const next = nextActionFor(run)
  const label = actionLabel(t, next ?? 'detail')
  const pending = inspecting === run.id
  const taskLabel = runCenterTitle(run)
  const displayStatus = runCenterDisplayStatus(run)
  const since = attention ? run.attentionSince : undefined
  const updated = formatDateTime(t, since ?? run.updatedAt)
  const showError = run.error && run.status !== 'cancelled' && run.status !== 'completed'
  const deletable = canDeleteRun(run)
  return <article className="helios-run-center-card" data-attention={attention} aria-label={taskLabel} aria-busy={busy && !operation?.message}>
    <div className="helios-run-center-card-topline">
      <span className="helios-run-center-card-status" data-status={displayStatus}><span />{statusLabel(t, displayStatus)}</span>
      {run.deliveryState === 'pending' && displayStatus !== 'pending' ? <span>{t('center.item.isolated')}</span> : null}
      <span data-risk={run.riskLevel}>{run.riskLevel ? t('center.item.risk', { level: run.riskLevel }) : t('center.item.unrated')}</span>
      <time dateTime={since ?? run.updatedAt} title={updated}>{since ? t('center.item.elapsed', { duration: formatDuration(t, (now - Date.parse(since)) / 1000) }) : updated}</time>
    </div>
    <button type="button" disabled={pending} className="helios-run-center-card-title" aria-label={t('center.item.detailAria', { task: taskLabel })} onClick={event => onInspect(run.id, event.currentTarget)}>
      <strong>{taskLabel}</strong>
    </button>
    {next ? <p className="helios-run-center-card-reason">{t(`center.reason.${next}`)}</p> : null}
    {!showError && !next && run.summary ? <p className="helios-run-center-card-summary">{run.summary}</p> : null}
    <div className="helios-run-center-card-actions">
      {next ? <button type="button" className="helios-primary-action" disabled={busy || inspecting !== ''} aria-busy={pending} aria-label={t('center.item.actionAria', { action: label, task: taskLabel })} onClick={event => onInspect(run.id, event.currentTarget)}>{pending ? <span className="helios-spinner" /> : null}{label}</button> : null}
      {!next ? <button type="button" disabled={inspecting !== '' || busy} aria-busy={pending} aria-label={t('center.item.detailAria', { task: taskLabel })} onClick={event => onInspect(run.id, event.currentTarget)}>{pending ? <span className="helios-spinner" /> : <Icon name="chevron" size={13} />}{actionLabel(t, 'detail')}</button> : null}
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

/** Keep search and detail-draft keystrokes out of hundreds of row renderers.
 * A successful poll still changes `now`, so waiting labels remain live. */
export const RunCenterList = memo(function RunCenterList({ groups, actions, inspecting, now, loading, onInspect, onDelete, openSession, t }: ListProps) {
  const workspaceLabels = useMemo(() => workspaceDisplayLabels(workbenchGroups.flatMap(group => groups[group].map(run => run.workspace))), [groups])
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
          {items.map(run => <RunCenterRow key={run.id} run={run} operation={actions.get(run.id)} inspecting={inspecting} now={waiting ? now : 0} attention={waiting} workspaceLabel={workspaceLabels.get(run.workspace) ?? run.workspace} onInspect={onInspect} onDelete={onDelete} openSession={openSession} t={t} />)}
        </div>
      </section>
    })}
  </div>
})
