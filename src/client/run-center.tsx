import { AfterSidebarOpen } from './sidebar-diff.js'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { DragEvent } from 'react'
import type { DeliveryMode, RunSnapshot, RunStatus } from '../domain.js'
import { commandWithRunId, type runCenterItem } from '../format.js'
import { actionLabel, formatDateTime, modeLabel, stageLabel, statusLabel, type HeliosTranslate } from './copy.js'
import { HeliosRunCardContent } from './run-card.js'
import { Icon } from './icons.js'
import { theme, tone } from './theme.js'
import { canDeleteRun, conciseTaskLabel, quickCommandFor, runCenterColumn, runCenterColumnIds, runCenterDisplayStatus, runCenterMove, runCenterPollDelay, runCenterStateKey, shouldPollRunCenter, shouldNotifyRunTransition, type RunCenterColumnId } from './run-center-logic.js'
import { InlineConfirmation } from './confirmation.js'

export type CenterItem = ReturnType<typeof runCenterItem>

export interface RunCenterQuery {
  status?: RunStatus
  workspace?: string
  repository?: string
  mode?: DeliveryMode
  attention?: boolean
}

export interface RunCenterDriver {
  execute: (sessionId: string, command: string) => Promise<string>
  query: (sessionId: string, query: RunCenterQuery, includeCount?: boolean) => Promise<{ runs: CenterItem[]; attentionCount?: number }>
  attentionCount: (sessionId: string) => Promise<number>
  inspect: (sessionId: string, runId: string) => Promise<RunSnapshot>
  loadFileDiff?: (sessionId: string, runId: string, sourcePath: string, path: string) => Promise<string>
  openSession?: (sessionId: string) => void
}

export class RunCenterStore {
  private count = 0
  private readonly listeners = new Set<() => void>()

  getSnapshot = () => this.count
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  setCount(count: number): void {
    if (this.count === count) return
    this.count = count
    for (const listener of this.listeners) listener()
  }
}

function describeError(t: HeliosTranslate, cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause)
  return message.includes('subagent routing') ? t('center.error.subagentOnly') : message
}

interface RunCenterHeaderProps {
  sessionId: string
  driver: RunCenterDriver
  store: RunCenterStore
  t: HeliosTranslate
  onOpen: () => void
}

export function RunCenterHeader({ sessionId, driver, store, t, onOpen }: RunCenterHeaderProps) {
  const count = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [countError, setCountError] = useState('')
  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    let inFlight = false
    let failures = 0
    const schedule = () => {
      if (disposed || document.hidden) return
      const delay = runCenterPollDelay(failures)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void loadCount(), delay)
    }
    const loadCount = async () => {
      if (disposed || inFlight || document.hidden) return
      inFlight = true
      try {
        const count = await driver.attentionCount(sessionId)
        if (disposed) return
        store.setCount(count)
        setCountError('')
        failures = 0
      } catch (cause) {
        if (disposed) return
        failures += 1
        setCountError(describeError(t, cause))
      } finally {
        inFlight = false
      }
      schedule()
    }
    const handleVisibility = () => {
      window.clearTimeout(timer)
      if (document.hidden) return
      failures = 0
      void loadCount()
    }
    void loadCount()
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [driver, sessionId, store, t])
  const hint = countError
    ? t('center.header.openWithError', { message: t('header.countFailed', { message: countError }) })
    : t('header.open')
  return (
    <button type="button" className="helios-run-center-header" onClick={onOpen} title={hint}>
      <Icon name="workflow" size={14} />{t('nav.runCenter')}{count ? <span aria-label={t('center.header.countAria', { count })}>{count}</span> : null}
      {countError ? <span role="status" aria-label={t('center.header.countUnavailable', { message: countError })}>!</span> : null}
    </button>
  )
}

const focusableSelector = [
  'button:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'summary',
  '[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export function RunCenterView({ sessionId, driver, store, t }: { sessionId: string; driver: RunCenterDriver; store: RunCenterStore; t: HeliosTranslate }) {
  const [runs, setRuns] = useState<CenterItem[]>([])
  const [catalog, setCatalog] = useState<CenterItem[]>([])
  const [detail, setDetail] = useState<RunSnapshot | undefined>()
  const [loading, setLoading] = useState(true)
  const [manualRefreshing, setManualRefreshing] = useState(false)
  const [busy, setBusy] = useState('')
  const [busyAction, setBusyAction] = useState('')
  const [confirmation, setConfirmation] = useState<{ item: CenterItem; action: 'merge' | 'discard' | 'cancel' | 'delete' } | undefined>()
  const [error, setError] = useState('')
  const [moveFeedback, setMoveFeedback] = useState('')
  const [detailError, setDetailError] = useState('')
  const [inspecting, setInspecting] = useState('')
  const [attention, setAttention] = useState(false)
  const [draggedRun, setDraggedRun] = useState<CenterItem | undefined>()
  const [dropTarget, setDropTarget] = useState<RunCenterColumnId | undefined>()
  const [workspace, setWorkspace] = useState('')
  const [repository, setRepository] = useState('')
  const [mode, setMode] = useState<DeliveryMode | ''>('')
  const [status, setStatus] = useState<RunStatus | ''>('')
  const [notificationState, setNotificationState] = useState<NotificationPermission>(() => typeof Notification === 'undefined' ? 'denied' : Notification.permission)
  const [requestingNotification, setRequestingNotification] = useState(false)
  const [notificationError, setNotificationError] = useState('')
  const attentionCount = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const generation = useRef(0)
  const inspectSeq = useRef(0)
  const detailIdRef = useRef<string | undefined>(undefined)
  const previousStates = useRef(new Map<string, string>())
  const detailRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const detailTriggerRef = useRef<HTMLElement | null>(null)
  const detailId = detail?.id

  const openDetail = useCallback((next: RunSnapshot) => {
    detailIdRef.current = next.id
    setDetail(next)
  }, [])

  const closeDetail = useCallback(() => {
    detailIdRef.current = undefined
    setDetail(undefined)
  }, [])

  useEffect(() => {
    inspectSeq.current += 1
    detailIdRef.current = undefined
    previousStates.current.clear()
    store.setCount(0)
    setCatalog([])
    setDetail(undefined)
    setDetailError('')
    setInspecting('')
    setBusy('')
    setBusyAction('')
    setConfirmation(undefined)
    setError('')
    setMoveFeedback('')
    setDraggedRun(undefined)
    setDropTarget(undefined)
    setAttention(false)
    setWorkspace('')
    setRepository('')
    setMode('')
    setStatus('')
  }, [sessionId, store])

  useEffect(() => {
    setRuns([])
    setLoading(true)
    setError('')
  }, [attention, mode, repository, sessionId, status, workspace])

  const loadCatalog = useCallback(async (current: number) => {
    const payload = await driver.query(sessionId, {}, false)
    if (current !== generation.current) return undefined
    setCatalog(payload.runs)
    return payload
  }, [driver, sessionId])

  const refresh = useCallback(async (): Promise<boolean | undefined> => {
    const current = ++generation.current
    const query: RunCenterQuery = {}
    if (attention) query.attention = true
    if (workspace) query.workspace = workspace
    if (repository) query.repository = repository
    if (mode) query.mode = mode
    if (status) query.status = status
    const openId = detailId
    const openSeq = inspectSeq.current
    const hasFilters = Boolean(attention || workspace || repository || mode || status)
    const [catalogResult, listResult, detailResult] = await Promise.allSettled([
      loadCatalog(current),
      hasFilters ? driver.query(sessionId, query, false) : Promise.resolve(undefined),
      openId ? driver.inspect(sessionId, openId) : Promise.resolve(undefined),
    ])
    if (current !== generation.current) return undefined
    setLoading(false)
    const listPayload = hasFilters
      ? (listResult.status === 'fulfilled' ? listResult.value : undefined)
      : (catalogResult.status === 'fulfilled' ? catalogResult.value : undefined)
    if (listPayload) {
      setRuns(listPayload.runs)
      setError(catalogResult.status === 'rejected' ? describeError(t, catalogResult.reason) : '')
    } else {
      setError(describeError(t, listResult.status === 'rejected' ? listResult.reason : catalogResult.status === 'rejected' ? catalogResult.reason : new Error('run center refresh failed')))
    }
    const catalogRuns = catalogResult.status === 'fulfilled' ? catalogResult.value?.runs : undefined
    const detailStillCurrent = openSeq === inspectSeq.current && detailIdRef.current === openId
    if (detailResult.status === 'fulfilled') {
      if (detailResult.value && detailStillCurrent) {
        openDetail(detailResult.value)
        setDetailError('')
      }
    } else if (detailStillCurrent) {
      setDetailError(describeError(t, detailResult.reason))
    }
    if (catalogRuns) {
      for (const run of catalogRuns) {
        const key = runCenterStateKey(run)
        const previous = previousStates.current.get(run.id)
        if (shouldNotifyRunTransition(run, previous, notificationState, document.hidden)) {
          try {
            new Notification(t('center.notification.title', { status: statusLabel(t, runCenterDisplayStatus(run)) }), { body: run.task.slice(0, 140), tag: `helios-center-${run.id}` })
          } catch {
            // 通知构造失败只影响提示，不应污染数据错误状态
          }
        }
        previousStates.current.set(run.id, key)
      }
    }
    return listResult.status === 'fulfilled' && Boolean(catalogRuns)
  }, [attention, detailId, driver, loadCatalog, mode, notificationState, openDetail, repository, sessionId, status, t, workspace])

  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    let inFlight = false
    let failures = 0
    const schedule = () => {
      if (disposed) return
      const delay = runCenterPollDelay(failures)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void run(), delay)
    }
    const run = async () => {
      if (disposed || inFlight || !shouldPollRunCenter(document.hidden, notificationState)) return
      inFlight = true
      let ok: boolean | undefined = false
      try {
        ok = await refresh()
      } catch {
        ok = false
      } finally {
        inFlight = false
      }
      failures = ok === false ? failures + 1 : 0
      schedule()
    }
    const handleVisibility = () => {
      if (document.hidden) return
      window.clearTimeout(timer)
      failures = 0
      void run()
    }
    void run()
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
      generation.current += 1
    }
  }, [refresh, notificationState])

  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    if (detailId) {
      content.setAttribute('inert', '')
      content.setAttribute('aria-hidden', 'true')
    } else {
      content.removeAttribute('inert')
      content.removeAttribute('aria-hidden')
    }
    return () => {
      content.removeAttribute('inert')
      content.removeAttribute('aria-hidden')
    }
  }, [detailId])

  useEffect(() => {
    if (!detailId || !detailRef.current) return
    const dialog = detailRef.current
    const previousBodyOverflow = document.body.style.overflow
    const scrollLocks: Array<{ element: HTMLElement; overflowY: string }> = []
    let ancestor = dialog.parentElement
    while (ancestor) {
      if (/(auto|scroll)/.test(getComputedStyle(ancestor).overflowY)) {
        scrollLocks.push({ element: ancestor, overflowY: ancestor.style.overflowY })
        ancestor.style.overflowY = 'hidden'
      }
      ancestor = ancestor.parentElement
    }
    document.body.style.overflow = 'hidden'
    const focusable = () => [...dialog.querySelectorAll<HTMLElement>(focusableSelector)]
      .filter(element => element.getClientRects().length > 0 && element.getAttribute('aria-hidden') !== 'true')
    const closeButton = dialog.querySelector<HTMLElement>('.helios-run-center-detail-close')
    ;(closeButton ?? dialog).focus()
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeDetail()
        return
      }
      if (event.key !== 'Tab') return
      const elements = focusable()
      const first = elements[0]
      const last = elements.at(-1)
      if (!first || !last) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const active = document.activeElement
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      for (const lock of scrollLocks) lock.element.style.overflowY = lock.overflowY
      document.body.style.overflow = previousBodyOverflow
      document.removeEventListener('keydown', handleKeyDown)
      detailTriggerRef.current?.focus()
    }
  }, [detailId])

  const inspect = useCallback(async (runId: string, trigger?: HTMLElement) => {
    if (trigger) detailTriggerRef.current = trigger
    else if (!detailTriggerRef.current) detailTriggerRef.current = document.activeElement as HTMLElement | null
    const current = ++inspectSeq.current
    setInspecting(runId)
    try {
      const next = await driver.inspect(sessionId, runId)
      if (current !== inspectSeq.current) return
      openDetail(next)
      setDetailError('')
    } catch (cause) {
      if (current !== inspectSeq.current) return
      setDetailError(describeError(t, cause))
    } finally {
      if (current === inspectSeq.current) setInspecting('')
    }
  }, [driver, openDetail, sessionId, t])

  const performAction = async (item: CenterItem, action: string, feedback?: string) => {
    const task = conciseTaskLabel(item.task)
    const actionText = actionLabel(t, action)
    setBusy(item.id)
    setBusyAction(action)
    setError('')
    setMoveFeedback(t('center.actions.pending', { action: actionText, task }))
    try {
      await driver.execute(item.sessionId, commandWithRunId(`/helios ${action}${feedback ? ` ${feedback}` : ''}`, item.id))
      if (action === 'delete' && detailIdRef.current === item.id) closeDetail()
      await refresh()
      if (action !== 'delete' && detailIdRef.current === item.id) await inspect(item.id)
      setMoveFeedback(t('center.actions.succeeded', { action: actionText, task }))
    } catch (cause) {
      setMoveFeedback('')
      setError(t('center.error.action', { action: actionText, task, message: describeError(t, cause) }))
    } finally {
      setBusy('')
      setBusyAction('')
    }
  }
  const operate = async (item: CenterItem, action: string) => {
    if (action === 'merge' || action === 'discard' || action === 'cancel' || action === 'delete') {
      setConfirmation({ item, action })
      return
    }
    await performAction(item, action)
  }
  const clearDrag = () => {
    setDraggedRun(undefined)
    setDropTarget(undefined)
  }
  const dragOverColumn = (event: DragEvent<HTMLElement>, column: RunCenterColumnId) => {
    if (!draggedRun) return
    event.preventDefault()
    const allowed = Boolean(runCenterMove(draggedRun, column))
    event.dataTransfer.dropEffect = allowed ? 'move' : 'none'
    if (dropTarget !== column) setDropTarget(column)
  }
  const dropOnColumn = (event: DragEvent<HTMLElement>, column: RunCenterColumnId) => {
    event.preventDefault()
    if (!draggedRun) return
    const item = draggedRun
    const move = runCenterMove(item, column)
    clearDrag()
    if (!move) {
      if (runCenterColumn(item) !== column) setMoveFeedback(t('center.drag.invalid'))
      return
    }
    setError('')
    setMoveFeedback('')
    if (move.action === 'cancel') {
      setConfirmation({ item, action: 'cancel' })
    } else {
      // Human approval must be made with the artifact and evidence in view.
      // Opening the detail also avoids sending the localized drag hint as the
      // agent's reject feedback.
      setMoveFeedback(t('center.drag.approvalNeedsDetail'))
      void inspect(item.id)
    }
  }

  const workspaces = useMemo(() => [...new Set(catalog.map(run => run.workspace).filter(Boolean))], [catalog])
  const repositories = useMemo(() => [...new Set(catalog.flatMap(run => run.repositories))], [catalog])
  const detailExecute = useCallback(async (targetSessionId: string, command: string) => {
    const openId = detailIdRef.current
    if (!openId) return
    await driver.execute(targetSessionId, commandWithRunId(command, openId))
    await refresh()
    if (detailIdRef.current !== openId) return
    const current = ++inspectSeq.current
    try {
      const next = await driver.inspect(sessionId, openId)
      if (current !== inspectSeq.current || detailIdRef.current !== openId) return
      openDetail(next)
      setDetailError('')
    } catch (cause) {
      if (current !== inspectSeq.current) return
      setDetailError(describeError(t, cause))
    }
  }, [driver, openDetail, refresh, sessionId, t])
  const requestNotifications = async () => {
    if (requestingNotification) return
    setRequestingNotification(true)
    setNotificationError('')
    try {
      const permission = await Notification.requestPermission()
      setNotificationState(permission)
      if (permission === 'denied') setNotificationError(t('center.error.notificationDenied'))
    } catch (cause) {
      setNotificationError(describeError(t, cause))
    } finally {
      setRequestingNotification(false)
    }
  }
  const manualRefresh = async () => {
    if (manualRefreshing) return
    setManualRefreshing(true)
    try {
      await refresh()
    } finally {
      setManualRefreshing(false)
    }
  }
  const clearFilters = () => {
    setAttention(false)
    setWorkspace('')
    setRepository('')
    setMode('')
    setStatus('')
  }
  const hasFilters = attention || Boolean(workspace || repository || mode || status)
  const runsByColumn = useMemo(() => {
    const groups = Object.fromEntries(runCenterColumnIds.map(column => [column, [] as CenterItem[]])) as Record<RunCenterColumnId, CenterItem[]>
    for (const run of runs) groups[runCenterColumn(run)].push(run)
    return groups
  }, [runs])
  const activeCount = runs.filter(run => !['completed', 'cancelled', 'failed'].includes(run.status)).length
  const confirmationTitleKey = !confirmation ? null
    : confirmation.action === 'discard' ? 'center.confirm.discardTitle'
      : confirmation.action === 'cancel' ? 'center.confirm.cancelTitle'
        : confirmation.action === 'delete' ? 'center.confirm.deleteTitle'
          : confirmation.item.deliveryKind === 'fastForward' ? 'center.confirm.fastForwardTitle' : 'center.confirm.mergeTitle'
  const confirmationDescriptionKey = !confirmation ? null
    : confirmation.action === 'discard' ? 'center.confirm.discard'
      : confirmation.action === 'cancel' ? 'center.confirm.cancel'
        : confirmation.action === 'delete' ? 'center.confirm.delete'
          : confirmation.item.deliveryKind === 'fastForward' ? 'center.confirm.fastForward'
            : confirmation.item.deliveryKind === 'mixed' ? 'center.confirm.mixed' : 'center.confirm.merge'

  return (
    <div className="helios-themed helios-run-center">
      <div ref={contentRef} className="helios-run-center-content">
      <header className="helios-run-center-hero">
        <div className="helios-run-center-hero-copy">
          <div className="helios-eyebrow">{t('center.hero.eyebrow')}</div>
          <h2>{t('center.hero.title')}</h2>
          <p>{t('center.hero.description')}</p>
        </div>
        <div className="helios-run-center-hero-actions">
          {driver.openSession ? <button type="button" className="helios-run-center-back" onClick={() => driver.openSession?.(sessionId)}><Icon name="arrow" size={14} />{t('center.actions.backToSession')}</button> : null}
          {notificationState === 'default' ? <button type="button" disabled={requestingNotification} aria-busy={requestingNotification} title={t('center.actions.notificationsScope')} onClick={() => void requestNotifications()}>{requestingNotification ? <span className="helios-spinner" /> : <Icon name="bell" size={14} />}{requestingNotification ? t('center.actions.requestNotifications') : t('center.actions.enableNotifications')}</button> : null}
          <button type="button" disabled={manualRefreshing} aria-busy={manualRefreshing} onClick={() => void manualRefresh()}>{manualRefreshing ? <span className="helios-spinner" /> : <Icon name="refresh" size={14} />}{manualRefreshing ? t('center.actions.refreshing') : actionLabel(t, 'refresh')}</button>
        </div>
      </header>

      <div className="helios-run-center-overview">
        <div className="helios-run-center-metrics">
          <span>{t('center.overview.total', { count: runs.length })}</span>
          <span data-kind="active">{t('center.overview.active', { count: activeCount })}</span>
          {attentionCount ? <span data-kind="attention">{t('center.overview.attention', { count: attentionCount })}</span> : null}
        </div>
        <span className="helios-run-center-drag-hint"><Icon name="grip" size={15} />{t('center.overview.dragHint')}</span>
      </div>

      <section className="helios-run-center-filters" aria-label={t('center.filters.label')}>
        <button type="button" data-active={attention} aria-pressed={attention} onClick={() => setAttention(value => !value)}><Icon name="alert" size={14} />{t('center.filters.attention')}{attentionCount ? ` ${attentionCount}` : ''}</button>
        <select aria-label={t('center.filters.status')} value={status} onChange={event => setStatus(event.target.value as RunStatus | '')}>
          <option value="">{t('center.filters.statusAll')}</option>
          {(['queued', 'running', 'waiting_approval', 'paused', 'completed', 'cancelled', 'failed'] as RunStatus[]).map(value => <option key={value} value={value}>{statusLabel(t, value)}</option>)}
        </select>
        <select aria-label={t('center.filters.workspace')} value={workspace} onChange={event => setWorkspace(event.target.value)}>
          <option value="">{t('center.filters.workspaceAll')}</option>{workspaces.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
        <select aria-label={t('center.filters.repository')} value={repository} onChange={event => setRepository(event.target.value)}>
          <option value="">{t('center.filters.repositoryAll')}</option>{repositories.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
        <select aria-label={t('center.filters.mode')} value={mode} onChange={event => setMode(event.target.value as DeliveryMode | '')}>
          <option value="">{t('center.filters.modeAll')}</option><option value="fast">{modeLabel(t, 'fast')}</option><option value="standard">{modeLabel(t, 'standard')}</option><option value="strict">{modeLabel(t, 'strict')}</option>
        </select>
        {hasFilters ? <button type="button" className="helios-run-center-clear-filters" onClick={clearFilters}><Icon name="x" size={13} />{t('center.actions.clearFilters')}</button> : null}
      </section>

      {notificationError ? <div role="alert" className="helios-notice helios-run-center-error" style={{ color: theme.error, borderColor: tone(theme.error, 20), background: tone(theme.error, 6) }}><Icon name="alert" size={15} /><span>{t('center.error.notificationPermission', { message: notificationError })}</span></div> : null}
      {error ? <div role="alert" className="helios-notice helios-run-center-error" style={{ color: theme.error, borderColor: tone(theme.error, 20), background: tone(theme.error, 6) }}><Icon name="alert" size={15} /><span>{error}</span></div> : null}
      {moveFeedback ? <div role="status" className="helios-notice helios-run-center-move-feedback"><Icon name="workflow" size={15} /><span>{moveFeedback}</span></div> : null}
      {detailError && !detail ? <div role="alert" className="helios-notice helios-run-center-error" style={{ color: theme.warning, borderColor: tone(theme.warning, 20), background: tone(theme.warning, 6) }}><Icon name="alert" size={15} /><span>{t('center.error.detail', { message: detailError })}</span></div> : null}
      {confirmation && confirmationTitleKey && confirmationDescriptionKey ? (
        <InlineConfirmation
          label={t(confirmationTitleKey)}
          description={`${t('center.confirm.target', { task: conciseTaskLabel(confirmation.item.task) })} ${t(confirmationDescriptionKey)}`}
          confirmLabel={actionLabel(t, confirmation.action)}
          dismissLabel={t('card.cancel.dismiss')}
          kind={confirmation.action === 'merge' ? 'primary' : 'danger'}
          busy={busy === confirmation.item.id}
          onConfirm={() => {
            const pending = confirmation
            setConfirmation(undefined)
            void performAction(pending.item, pending.action)
          }}
          onDismiss={() => setConfirmation(undefined)}
        />
      ) : null}
      {loading ? <p role="status" className="helios-run-center-loading">{t('center.loading')}</p> : null}
      {!loading && !error && !runs.length ? (
        <div className="helios-run-center-empty">
          <Icon name="workflow" size={22} />
          <strong>{attention ? t('center.empty.attentionTitle') : hasFilters ? t('center.empty.filteredTitle') : t('center.empty.idleTitle')}</strong>
          <span>{hasFilters ? t('center.empty.filteredHint') : t('center.empty.idleHint')}</span>
          {hasFilters ? <button type="button" className="helios-link-button" onClick={clearFilters}>{t('center.empty.clearFilters')}</button> : null}
        </div>
      ) : null}

      {!loading && runs.length ? <div className="helios-run-center-board" aria-label={t('center.board.label')}>
        {runCenterColumnIds.map(column => {
          const columnRuns = runsByColumn[column]
          const isDropTarget = dropTarget === column && Boolean(draggedRun)
          const dropAllowed = isDropTarget && Boolean(draggedRun && runCenterMove(draggedRun, column))
          return (
            <section
              key={column}
              className="helios-run-center-column"
              data-column={column}
              data-drop-target={isDropTarget}
              data-drop-allowed={dropAllowed}
              aria-label={t(`center.column.${column}`)}
              onDragOver={event => dragOverColumn(event, column)}
              onDrop={event => dropOnColumn(event, column)}
              onDragLeave={event => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dropTarget === column) setDropTarget(undefined)
              }}
            >
              <header className="helios-run-center-column-header">
                <div><span className="helios-run-center-column-dot" /><h3>{t(`center.column.${column}`)}</h3></div>
                <span className="helios-run-center-column-count">{columnRuns.length}</span>
              </header>
              <div className="helios-run-center-column-body">
                {columnRuns.map(run => {
                  const action = quickCommandFor(run)
                  const needsApproval = run.status === 'waiting_approval'
                  const label = actionLabel(t, needsApproval ? 'reviewApproval' : action ?? 'detail')
                  const taskLabel = conciseTaskLabel(run.task)
                  const displayStatus = runCenterDisplayStatus(run)
                  const showError = run.error && run.status !== 'cancelled' && run.status !== 'completed'
                  const canDrag = ['queued', 'running', 'waiting_approval', 'paused'].includes(run.status)
                  const deletable = canDeleteRun(run)
                  return (
                    <article
                      key={run.id}
                      className="helios-run-center-card"
                      data-attention={Boolean(run.attentionKind)}
                      data-dragging={draggedRun?.id === run.id}
                      aria-label={taskLabel}
                      aria-busy={busy === run.id}
                      draggable={canDrag && busy !== run.id}
                      onDragStart={event => {
                        event.dataTransfer.setData('text/plain', run.id)
                        event.dataTransfer.effectAllowed = 'move'
                        setError('')
                        setMoveFeedback('')
                        setDraggedRun(run)
                      }}
                      onDragEnd={clearDrag}
                    >
                      <div className="helios-run-center-card-topline">
                        <span className="helios-run-center-card-status" data-status={displayStatus}><span />{statusLabel(t, displayStatus)}</span>
                        {canDrag ? <span className="helios-run-center-card-grip" title={t('center.drag.handle', { task: taskLabel })}><Icon name="grip" size={17} /></span> : null}
                      </div>
                      <button type="button" className="helios-run-center-card-title" aria-label={t('center.item.detailAria', { task: taskLabel })} onClick={event => void inspect(run.id, event.currentTarget)}>
                        <strong>{run.task}</strong>
                      </button>
                      <div className="helios-run-center-card-context"><span>{stageLabel(t, run.currentStage)}</span><span>{modeLabel(t, run.mode)}</span></div>
                      {run.summary ? <p className="helios-run-center-card-summary">{run.summary}</p> : null}
                      {showError ? <p className="helios-run-center-card-error">{run.error}</p> : null}
                      <div className="helios-run-center-card-workspace" title={run.workspace || undefined}><Icon name="file" size={13} /><span>{run.workspace || t('center.item.unknownWorkspace')}</span></div>
                      <div className="helios-run-center-card-meta"><span>{t('center.item.repositories', { count: run.repositories.length })}</span><time>{formatDateTime(t, run.updatedAt)}</time></div>
                      <div className="helios-run-center-card-actions">
                        {action || needsApproval ? <button type="button" className="helios-primary-action" disabled={busy === run.id || inspecting !== ''} aria-busy={(needsApproval && inspecting === run.id) || busy === run.id} aria-label={t('center.item.actionAria', { action: label, task: taskLabel })} onClick={event => needsApproval ? void inspect(run.id, event.currentTarget) : action ? void operate(run, action) : undefined}>{(needsApproval && inspecting === run.id) || busy === run.id ? <span className="helios-spinner" /> : null}{label}</button> : null}
                        {run.deliveryState === 'pending' ? <button type="button" className="helios-danger-action" disabled={busy === run.id} aria-busy={busy === run.id && busyAction === 'discard'} aria-label={t('center.item.discardAria', { task: taskLabel })} onClick={() => void operate(run, 'discard')}>{busy === run.id && busyAction === 'discard' ? <span className="helios-spinner" /> : null}{actionLabel(t, 'discard')}</button> : null}
                        <button type="button" disabled={inspecting !== '' || busy === run.id} aria-busy={inspecting === run.id} aria-label={t('center.item.detailAria', { task: taskLabel })} onClick={event => void inspect(run.id, event.currentTarget)}>{inspecting === run.id ? <span className="helios-spinner" /> : <Icon name="chevron" size={13} />}{actionLabel(t, 'detail')}</button>
                        {driver.openSession ? <button type="button" className="helios-run-center-card-open" aria-label={t('center.item.openSessionAria', { task: taskLabel })} onClick={() => driver.openSession?.(run.sessionId)}><Icon name="arrow" size={13} />{actionLabel(t, 'openSession')}</button> : null}
                        <button
                          type="button"
                          className="helios-danger-action helios-run-center-card-delete"
                          disabled={!deletable || busy === run.id}
                          title={deletable ? t('center.confirm.deleteTitle') : run.deliveryState === 'pending' ? t('center.item.deletePendingHint') : t('center.item.deleteActiveHint')}
                          aria-label={t('center.item.deleteAria', { task: taskLabel })}
                          aria-busy={busy === run.id && busyAction === 'delete'}
                          onClick={() => void operate(run, 'delete')}
                        >{busy === run.id && busyAction === 'delete' ? <span className="helios-spinner" /> : <Icon name="x" size={13} />}{actionLabel(t, 'delete')}</button>
                      </div>
                    </article>
                  )
                })}
                {!columnRuns.length ? <div className="helios-run-center-column-empty"><span>{isDropTarget && dropAllowed ? t('center.column.dropEmpty') : t('center.column.empty')}</span></div> : null}
              </div>
            </section>
          )
        })}
      </div> : null}
      </div>

      {detail ? (
        <div className="helios-run-center-detail-backdrop" role="presentation" onClick={closeDetail}>
          <div ref={detailRef} className="helios-run-center-detail" role="dialog" aria-modal="true" aria-label={t('center.detail.label')} tabIndex={-1} onClick={event => event.stopPropagation()}>
            <button type="button" className="helios-run-center-detail-close" aria-label={t('center.detail.close')} onClick={closeDetail}><Icon name="x" size={16} /></button>
            {detailError ? <div role="alert" className="helios-notice" style={{ clear: 'both', margin: '12px 16px 0', color: theme.warning, borderColor: tone(theme.warning, 20), background: tone(theme.warning, 6) }}><Icon name="alert" size={15} /><span>{t('center.error.detail', { message: detailError })}</span></div> : null}
            <AfterSidebarOpen.Provider value={closeDetail}><HeliosRunCardContent run={detail} execute={detailExecute} loadFileDiff={driver.loadFileDiff} t={t} /></AfterSidebarOpen.Provider>
          </div>
        </div>
      ) : null}
    </div>
  )
}
