import { AfterSidebarOpen } from './sidebar-diff.js'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DeliveryMode, RunSnapshot, RunStatus } from '../domain.js'
import type { ActivityPage } from '../activity.js'
import { commandWithRunId, type RunCenterItem } from '../format.js'
import { actionLabel, stageLabel, statusLabel, type HeliosTranslate } from './copy.js'
import { HeliosRunCardContent } from './run-card.js'
import { Icon } from './icons.js'
import { theme, tone } from './theme.js'
import { canDeleteRun, claimRunNotification, groupRuns, runCenterDisplayStatus, runCenterPollDelay, runCenterStateKey, runCenterTitle, sameRunCenterItems, shouldPollRunCenter, workspaceDisplayLabels } from './run-center-logic.js'
import { DeleteConfirmation } from './delete-confirmation.js'
import { recoveryDraftKey } from '../stage-recovery.js'
import type { RunDetailIntent } from './run-card-logic.js'
import { acceptedCommandError, isAcceptedCommandError } from './command-result.js'
import type { DeletionImpact } from '../cohort.js'
import type { PilotLoader } from './pilot-panel.js'
import type { CohortLoader } from './cohort-panel.js'
import type { DueReviewPage } from '../quality.js'
import { Evaluation } from './evaluation.js'
import { EffortPanel, type EffortLoader } from './effort-panel.js'
import { QualityPanel, type QualityLoader } from './quality-panel.js'
import { RunCenterList } from './run-center-list.js'

export type CenterItem = RunCenterItem

export interface RunAction {
  action: string
  state: 'pending' | 'failed' | 'succeeded'
  message: string
}

export interface RunCenterQuery {
  status?: RunStatus
  workspace?: string
  repository?: string
  mode?: DeliveryMode
  requirementId?: string
  iterationId?: string
  search?: string
  attention?: boolean
}

export interface RunCenterDriver {
  execute: (sessionId: string, command: string) => Promise<string>
  query: (sessionId: string, query: RunCenterQuery, includeCount?: boolean) => Promise<{
    runs: CenterItem[]
    attentionCount?: number
    total?: number
    truncated?: boolean
    workspaces?: string[]
    repositories?: string[]
  }>
  attentionCount: (sessionId: string) => Promise<number>
  inspect: (sessionId: string, runId: string) => Promise<RunSnapshot>
  deletionImpact?: (sessionId: string, runId: string) => Promise<DeletionImpact>
  activity?: (sessionId: string, runId: string, before?: number) => Promise<ActivityPage>
  effort?: EffortLoader
  quality?: QualityLoader
  pilot?: PilotLoader
  cohort?: CohortLoader
  dueReviews?: (sessionId: string, after?: string) => Promise<DueReviewPage>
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
  if (message.includes('subagent routing')) return t('center.error.subagentOnly')
  if (message.includes('Unreadable run snapshot:')) return t('center.error.unreadable')
  if (message.includes('Unknown run:')) return t('center.error.notFound')
  return message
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

export function exposedForFocus(element: HTMLElement, dialog: HTMLElement): boolean {
  let current: HTMLElement | null = element
  while (current && current !== dialog) {
    const parent: HTMLElement | null = current.parentElement
    if (parent instanceof HTMLDetailsElement && !parent.open && current.tagName !== 'SUMMARY') return false
    current = parent
  }
  return true
}

interface CenterProps { sessionId: string; driver: RunCenterDriver; store: RunCenterStore; renderFactorySlot?: RenderFactorySlot | undefined; t: HeliosTranslate }

export function RunCenterView(props: CenterProps) {
  return <SessionCenter key={props.sessionId} {...props} />
}

type View = 'all' | 'attention' | 'evaluation'

function PilotRecords({ initiallyOpen, label, children }: { initiallyOpen: boolean; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(initiallyOpen)
  return <section className="helios-pilot-records">
    <button type="button" className="helios-link-button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{label}</button>
    {open && <div className="helios-details-body">{children}</div>}
  </section>
}

function SessionCenter({ sessionId, driver, store, renderFactorySlot, t }: CenterProps) {
  const [view, setView] = useState<View>('all')
  const evaluationAvailable = Boolean(driver.pilot || driver.cohort || driver.dueReviews)
  const evaluating = evaluationAvailable && view === 'evaluation'
  const attention = view === 'attention'
  const [advanced, setAdvanced] = useState(false)
  const catalogReady = useRef(false)
  const [runs, setRuns] = useState<CenterItem[]>([])
  const [catalog, setCatalog] = useState<CenterItem[]>([])
  const [catalogMeta, setCatalogMeta] = useState<{ total: number; truncated: boolean; workspaces: string[]; repositories: string[] }>({ total: 0, truncated: false, workspaces: [], repositories: [] })
  const [detail, setDetail] = useState<RunSnapshot | undefined>()
  const [detailIntent, setDetailIntent] = useState<RunDetailIntent>('decision')
  const [feedbackDrafts, setFeedbackDrafts] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [manualRefreshing, setManualRefreshing] = useState(false)
  const [pilotVersion, setPilotVersion] = useState(0)
  // A missing response may still mean a committed write. Invalidate only on
  // mutations, never on opening details or periodic list refreshes.
  async function withPilotRefresh<T>(action: string, load: () => Promise<T>) {
    try { return await load() } finally {
      if (action !== 'show') setPilotVersion(n => n + 1)
    }
  }
  const [actions, setActions] = useState(new Map<string, RunAction>())
  // Acquire synchronously, including before React paints the disabled controls.
  const requests = useRef(new Map<string, symbol>())
  const [confirmation, setConfirmation] = useState<{ item: CenterItem; trigger: HTMLButtonElement; request: number }>()
  const [error, setError] = useState('')
  const [detailError, setDetailError] = useState('')
  const [detailErrorId, setDetailErrorId] = useState('')
  const [inspecting, setInspecting] = useState('')
  const [unconfirmedId, setUnconfirmedId] = useState('')
  const unconfirmedRef = useRef('')
  const unconfirmedSessionRef = useRef('')
  const unconfirmedDeleteRef = useRef('')
  const [workspace, setWorkspace] = useState('')
  const [repository, setRepository] = useState('')
  const [requirementId, setRequirementId] = useState('')
  const [iterationId, setIterationId] = useState('')
  const [search, setSearch] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [status, setStatus] = useState<RunStatus | ''>('')
  const [notificationState, setNotificationState] = useState<NotificationPermission>(() => typeof Notification === 'undefined' ? 'denied' : Notification.permission)
  const [requestingNotification, setRequestingNotification] = useState(false)
  const [notificationError, setNotificationError] = useState('')
  const [countError, setCountError] = useState('')
  const attentionCount = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const generation = useRef(0)
  const inspectSeq = useRef(0)
  const detailIdRef = useRef<string | undefined>(undefined)
  const previousStates = useRef(new Map<string, string>())
  const detailRef = useRef<HTMLDivElement>(null)
  const detailSnapshotRef = useRef<{ run: RunSnapshot; writeVersion?: number | undefined } | undefined>(undefined)
  const contentRef = useRef<HTMLDivElement>(null)
  const detailTriggerRef = useRef<HTMLElement | null>(null)
  const detailId = detail?.id
  const loadActivity = useCallback((runId: string, before?: number) => driver.activity!(sessionId, runId, before), [driver, sessionId])
  const draftKey = `${detailId}:${detail?.approvalToken ?? (detail ? recoveryDraftKey(detail) : '')}`

  const openDetail = useCallback((next: RunSnapshot) => {
    detailIdRef.current = next.id
    detailSnapshotRef.current = { run: next, writeVersion: next.writeVersion }
    setDetail(next)
  }, [])

  const closeDetail = useCallback(() => {
    detailIdRef.current = undefined
    detailSnapshotRef.current = undefined
    setDetail(undefined)
    setDetailError('')
    setDetailErrorId('')
  }, [])

  useEffect(() => {
    store.setCount(0)
    const pending = requests.current
    return () => { pending.clear(); inspectSeq.current += 1 }
  }, [store])

  useEffect(() => {
    if (!evaluationAvailable && view === 'evaluation') {
      setConfirmation(undefined)
      setView('all')
    }
  }, [evaluationAvailable, view])

  useEffect(() => {
    if (evaluating) return
    setLoading(true)
    setConfirmation(undefined)
    setError('')
    setRuns([])
  }, [evaluating, attention, iterationId, repository, requirementId, searchQuery, sessionId, status, workspace])

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(search), 250)
    return () => window.clearTimeout(timer)
  }, [search])

  const refresh = useCallback(async (forceDetail = false): Promise<boolean | undefined> => {
    const current = ++generation.current
    const query: RunCenterQuery = {}
    if (attention) query.attention = true
    if (workspace) query.workspace = workspace
    if (repository) query.repository = repository
    if (status) query.status = status
    if (requirementId.trim()) query.requirementId = requirementId.trim()
    if (iterationId.trim()) query.iterationId = iterationId.trim()
    if (searchQuery.trim()) query.search = searchQuery.trim()
    const visibleDetailId = detailIdRef.current
    const openId = visibleDetailId ?? unconfirmedRef.current
    const openSeq = inspectSeq.current
    // Keep the global badge, explicit detail and opted-in background notifications
    // live. Never poll a hidden filtered list or a report.
    const readCatalog = !evaluating || !catalogReady.current || (document.hidden && notificationState === 'granted')
    const hasFilters = !evaluating && Object.keys(query).length > 0
    // The catalog is already attention-first. Reuse it only for the exact
    // attention-only query; other filters still need their own Host query.
    const catalogIsAttentionList = hasFilters && Object.keys(query).length === 1 && query.attention === true
    const [catalogResult, listResult, countResult] = await Promise.allSettled([
      readCatalog ? driver.query(sessionId, {}, false) : Promise.resolve(undefined),
      hasFilters && !catalogIsAttentionList ? driver.query(sessionId, query, false) : Promise.resolve(undefined),
      driver.attentionCount(sessionId),
    ])
    if (current !== generation.current) return undefined
    setNow(Date.now())
    const catalogPage = catalogResult.status === 'fulfilled' ? catalogResult.value : undefined
    const catalogRuns = catalogPage?.runs
    const catalogDetail = openId ? catalogRuns?.find(run => run.id === openId) : undefined
    // write_version is the Host CAS counter, not a millisecond timestamp. Do
    // not download an unchanged snapshot; always reread when clearing a lock.
    const currentDetail = detailSnapshotRef.current
    const versionChanged = !currentDetail || currentDetail.writeVersion === undefined || catalogDetail?.writeVersion === undefined
      || currentDetail.writeVersion !== catalogDetail.writeVersion
    const shouldInspect = !!openId && (forceDetail || !currentDetail || currentDetail.run.id !== openId || !catalogDetail
      || versionChanged || unconfirmedRef.current === openId)
    const ownerSessionId = visibleDetailId
      ? catalogDetail?.sessionId ?? currentDetail?.run.sessionId ?? sessionId
      : unconfirmedSessionRef.current || catalogDetail?.sessionId || sessionId
    const detailResult: PromiseSettledResult<RunSnapshot | undefined> = shouldInspect
      ? (await Promise.allSettled([driver.inspect(ownerSessionId, openId)]))[0]!
      : { status: 'fulfilled', value: undefined }
    if (current !== generation.current) return undefined
    setLoading(false)
    if (countResult.status === 'fulfilled') {
      store.setCount(countResult.value)
      setCountError('')
    } else {
      setCountError(describeError(t, countResult.reason))
    }
    const listPayload = hasFilters
      ? catalogIsAttentionList
        ? catalogResult.status === 'fulfilled' ? { runs: catalogRuns!.filter(run => run.attentionKind) } : undefined
        : listResult.status === 'fulfilled' ? listResult.value : undefined
      : (catalogResult.status === 'fulfilled' ? catalogResult.value : undefined)
    if (!evaluating && listPayload) {
      setRuns(current => sameRunCenterItems(current, listPayload.runs) ? current : listPayload.runs)
      setConfirmation(current => current && listPayload.runs.some(run => canDeleteRun(run) && run.id === current.item.id
        && run.sessionId === current.item.sessionId && run.updatedAt === current.item.updatedAt && run.status === current.item.status
        && run.deliveryState === current.item.deliveryState) ? current : undefined)
      setError(catalogResult.status === 'rejected' ? describeError(t, catalogResult.reason) : '')
    } else if (!evaluating) {
      setConfirmation(undefined)
      setError(describeError(t, listResult.status === 'rejected' ? listResult.reason : catalogResult.status === 'rejected' ? catalogResult.reason : new Error('run center refresh failed')))
    }
    const detailStillCurrent = visibleDetailId === openId && openSeq === inspectSeq.current && detailIdRef.current === openId
    if (detailResult.status === 'fulfilled') {
      if (detailResult.value && detailStillCurrent) {
        openDetail(detailResult.value)
        setDetailError('')
        setDetailErrorId('')
      }
    } else if (detailStillCurrent) {
      setDetailError(describeError(t, detailResult.reason))
      setDetailErrorId(openId ?? '')
    }
    if (catalogRuns) {
      catalogReady.current = true
      setCatalogMeta({
        total: catalogPage?.total ?? catalogRuns.length,
        truncated: catalogPage?.truncated ?? false,
        workspaces: catalogPage?.workspaces ?? [...new Set(catalogRuns.map(run => run.workspace).filter(Boolean))],
        repositories: catalogPage?.repositories ?? [...new Set(catalogRuns.flatMap(run => run.repositories))],
      })
      setCatalog(current => sameRunCenterItems(current, catalogRuns) ? current : catalogRuns)
      for (const run of catalogRuns) {
        const key = runCenterStateKey(run)
        const previous = previousStates.current.get(run.id)
        if (claimRunNotification(run, previous, notificationState, document.hidden)) {
          try {
            new Notification(t('center.notification.title', { status: statusLabel(t, runCenterDisplayStatus(run)) }), { body: stageLabel(t, run.currentStage), tag: `helios-${run.id}` })
          } catch {
            // 通知构造失败只影响提示，不应污染数据错误状态
          }
        }
        previousStates.current.set(run.id, key)
      }
    }
    const refreshed = listResult.status === 'fulfilled' && (!readCatalog || Boolean(catalogRuns)) && countResult.status === 'fulfilled'
      && (!openId || detailResult.status === 'fulfilled')
    if (refreshed && openId && unconfirmedRef.current === openId) {
      unconfirmedRef.current = ''
      unconfirmedSessionRef.current = ''
      setUnconfirmedId('')
      setActions(current => { const next = new Map(current); next.delete(openId); return next })
    }
    if (refreshed && unconfirmedDeleteRef.current) {
      const id = unconfirmedDeleteRef.current
      unconfirmedDeleteRef.current = ''
      setActions(current => { const next = new Map(current); next.delete(id); return next })
    }
    return refreshed
  }, [attention, evaluating, driver, iterationId, notificationState, openDetail, repository, requirementId, searchQuery, sessionId, status, store, t, workspace])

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
      .filter(element => element.getClientRects().length > 0 && element.getAttribute('aria-hidden') !== 'true' && exposedForFocus(element, dialog))
    const closeButton = dialog.querySelector<HTMLElement>('.helios-run-center-detail-close')
    const initialFocus = dialog.querySelector<HTMLElement>('[data-helios-initial-focus="true"]')
    ;(initialFocus ?? closeButton ?? dialog).focus()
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
      const trigger = detailTriggerRef.current
      const target = trigger?.isConnected && !trigger.matches(':disabled') ? trigger
        : contentRef.current?.querySelector<HTMLElement>('.helios-evaluation-tools [aria-pressed="true"]') ?? contentRef.current
      target?.focus({ preventScroll: true })
    }
  }, [detailId])

  const inspect = useCallback(async (runId: string, trigger?: HTMLElement, intent: RunDetailIntent = 'decision') => {
    setConfirmation(undefined)
    if (trigger) detailTriggerRef.current = trigger
    else if (!detailTriggerRef.current) detailTriggerRef.current = document.activeElement as HTMLElement | null
    const current = ++inspectSeq.current
    setInspecting(runId)
    setDetailError('')
    setDetailErrorId('')
    try {
      const ownerSessionId = catalog.find(run => run.id === runId)?.sessionId ?? runs.find(run => run.id === runId)?.sessionId ?? sessionId
      const next = await driver.inspect(ownerSessionId, runId)
      if (current !== inspectSeq.current || (trigger && !trigger.isConnected)) return
      openDetail(next)
      setDetailIntent(intent)
      if (unconfirmedRef.current === runId) {
        unconfirmedRef.current = ''
        unconfirmedSessionRef.current = ''
        setUnconfirmedId('')
        updateAction(runId)
      }
      setDetailError('')
      setDetailErrorId('')
    } catch (cause) {
      if (current !== inspectSeq.current || (trigger && !trigger.isConnected)) return
      setDetailError(describeError(t, cause))
      setDetailErrorId(runId)
    } finally {
      if (current === inspectSeq.current) setInspecting('')
    }
  }, [catalog, driver, openDetail, runs, sessionId, t])

  function changeView(next: View) {
    if (view === next) return
    // A delayed inspect must not open a dialog over a different work surface.
    inspectSeq.current += 1
    setInspecting('')
    setDetailError('')
    setDetailErrorId('')
    setConfirmation(undefined)
    if (evaluating) setPilotVersion(n => n + 1)
    setView(next)
  }

  // A command may finish after filters changed. Never query the old filters then.
  const latestRefresh = useRef(refresh)
  useEffect(() => { latestRefresh.current = refresh }, [refresh])

  const updateAction = useCallback((id: string, next?: RunAction) => {
    setActions(previous => {
      const updated = new Map(previous)
      if (next) updated.set(id, next)
      else updated.delete(id)
      return updated
    })
  }, [])

  const deleteRun = async (item: CenterItem, token: string) => {
    if (requests.current.has(item.id) || unconfirmedDeleteRef.current === item.id) return
    const action = 'delete'
    const request = Symbol(item.id)
    requests.current.set(item.id, request)
    const task = runCenterTitle(item)
    const actionText = actionLabel(t, action)
    updateAction(item.id, { action, state: 'pending', message: t('center.actions.pending', { action: actionText, task }) })
    try {
      await withPilotRefresh(action, () => driver.execute(item.sessionId, commandWithRunId(`/helios delete --confirm ${token}`, item.id)))
      if (requests.current.get(item.id) !== request) return
      const refreshed = await latestRefresh.current()
      if (requests.current.get(item.id) !== request) return
      if (refreshed !== true) {
        unconfirmedDeleteRef.current = item.id
        updateAction(item.id, { action, state: 'pending', message: t('center.error.acceptedRefresh') })
        return
      }
      updateAction(item.id, { action, state: 'succeeded', message: t('center.actions.succeeded', { action: actionText, task }) })
    } catch (cause) {
      if (requests.current.get(item.id) !== request) return
      updateAction(item.id, { action, state: 'failed', message: t('center.error.action', { action: actionText, task, message: describeError(t, cause) }) })
    } finally {
      if (requests.current.get(item.id) === request) requests.current.delete(item.id)
    }
  }
  const requestDelete = useCallback((item: CenterItem, trigger: HTMLButtonElement) => {
    setInspecting('')
    setConfirmation({ item, trigger, request: ++inspectSeq.current })
  }, [])
  const workspaces = catalogMeta.workspaces
  const repositories = catalogMeta.repositories
  const workspaceLabels = useMemo(() => workspaceDisplayLabels(workspaces), [workspaces])
  const repositoryLabels = useMemo(() => workspaceDisplayLabels(repositories), [repositories])
  const detailExecute = useCallback(async (targetSessionId: string, command: string) => {
    // A multi-command card may continue after its dialog was replaced. Never
    // retarget that continuation to the newly opened run.
    const openId = detailId
    if (!openId || detailIdRef.current !== openId || requests.current.has(openId)) throw new Error(t('center.error.commandRejected'))
    if (unconfirmedRef.current === openId) throw acceptedCommandError(t('center.error.acceptedRefresh'))
    const request = Symbol(openId)
    requests.current.set(openId, request)
    updateAction(openId, { action: 'detail', state: 'pending', message: '' })
    try {
      await withPilotRefresh('detail', () => driver.execute(targetSessionId, commandWithRunId(command, openId)))
      if (requests.current.get(openId) !== request) return
      unconfirmedRef.current = openId
      unconfirmedSessionRef.current = targetSessionId
      setUnconfirmedId(openId)
      const refreshed = await latestRefresh.current(true)
      if (requests.current.get(openId) === request) {
        if (refreshed !== true) {
          updateAction(openId, { action: 'detail', state: 'pending', message: t('center.error.acceptedRefresh') })
          throw acceptedCommandError(t('center.error.acceptedRefresh'))
        }
        updateAction(openId)
      }
    } catch (cause) {
      if (requests.current.get(openId) !== request) return
      updateAction(openId, { action: 'detail', state: isAcceptedCommandError(cause) ? 'pending' : 'failed', message: describeError(t, cause) })
      throw cause
    } finally {
      if (requests.current.get(openId) === request) requests.current.delete(openId)
    }
  }, [detailId, driver, t, updateAction])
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
      await refresh(true)
    } finally {
      setManualRefreshing(false)
    }
  }
  const clearFilters = () => {
    changeView('all')
    setWorkspace('')
    setRepository('')
    setRequirementId('')
    setIterationId('')
    setSearch('')
    setSearchQuery('')
    setStatus('')
  }
  const advancedCount = [repository, status, requirementId.trim(), iterationId.trim()].filter(Boolean).length
  const hasCriteria = Boolean(workspace || advancedCount || search.trim())
  const hasFilters = attention || hasCriteria
  const groups = useMemo(() => groupRuns(runs), [runs])
  const [now, setNow] = useState(() => Date.now())
  const visibleIds = useMemo(() => new Set(runs.map(run => run.id)), [runs])

  return (
    <div className="helios-themed helios-run-center">
      <div ref={contentRef} className="helios-run-center-content" tabIndex={-1}>
      <header className="helios-run-center-hero">
        <div className="helios-run-center-hero-copy">
          <h2>{t('center.hero.title')}</h2>
        </div>
        <div className="helios-run-center-hero-actions">
          {driver.openSession ? <button type="button" className="helios-run-center-back" onClick={() => driver.openSession?.(sessionId)}><Icon name="arrow" size={14} />{t('center.actions.backToSession')}</button> : null}
          {!evaluating && notificationState === 'default' ? <button type="button" disabled={requestingNotification} aria-busy={requestingNotification} title={t('center.actions.notificationsScope')} onClick={() => void requestNotifications()}>{requestingNotification ? <span className="helios-spinner" /> : <Icon name="bell" size={14} />}{requestingNotification ? t('center.actions.requestNotifications') : t('center.actions.enableNotifications')}</button> : null}
          {!evaluating && <button type="button" disabled={manualRefreshing} aria-busy={manualRefreshing} onClick={() => void manualRefresh()}>{manualRefreshing ? <span className="helios-spinner" /> : <Icon name="refresh" size={14} />}{manualRefreshing ? t('center.actions.refreshing') : actionLabel(t, 'refresh')}</button>}
        </div>
      </header>

      <div className="helios-run-center-overview">
        <div className="helios-run-center-scope" role="group" aria-label={t('center.views')}>
          <button type="button" aria-pressed={attention} onClick={() => changeView('attention')}>{t('center.filters.attention')}</button>
          <button type="button" aria-pressed={view === 'all'} onClick={() => changeView('all')}>{t('center.filters.all')}</button>
          {evaluationAvailable && <button type="button" aria-pressed={evaluating} onClick={() => changeView('evaluation')}>{t('center.eval.title')}</button>}
        </div>
        <div className="helios-run-center-metrics">
          {countError ? <span role="alert">{t('center.header.countUnavailable', { message: countError })}</span>
            : !loading ? <span data-kind="attention">{t('center.overview.attention', { count: attentionCount })}</span> : null}
          {!evaluating && hasFilters && !loading && !error ? <span>{t('center.overview.filtered', { count: runs.length, attention: groups.attention.length })}</span> : null}
          {!evaluating && catalogMeta.truncated ? <span role="status">{t('center.overview.truncated', { shown: catalog.length, total: catalogMeta.total })}</span> : null}
        </div>
      </div>

      {detailError && !detail ? <div role="alert" className="helios-notice helios-run-center-error" style={{ color: theme.warning, borderColor: tone(theme.warning, 20), background: tone(theme.warning, 6) }}><Icon name="alert" size={15} /><span>{t('center.error.detail', { message: detailError })}</span></div> : null}
      {evaluationAvailable && <Evaluation active={evaluating} sessionId={sessionId} driver={driver} dataVersion={pilotVersion} t={t}
        workspaces={workspaces} catalog={catalog} link={{ inspect, inspecting }} />}

      {!evaluating && <>
      <section className="helios-run-center-filters" aria-label={t('center.filters.label')}>
        <input type="search" aria-label={t('center.filters.search')} placeholder={t('center.filters.searchPlaceholder')} value={search} onChange={event => setSearch(event.currentTarget.value)} />
        <select aria-label={t('center.filters.workspace')} value={workspace} onChange={event => setWorkspace(event.target.value)}>
          <option value="">{t('center.filters.workspaceAll')}</option>{workspaces.map(value => <option key={value} value={value} title={value}>{workspaceLabels.get(value) ?? value}</option>)}
        </select>
        <button type="button" aria-expanded={advanced} onClick={() => setAdvanced(open => !open)}>
          {t('center.filters.more')}{advancedCount > 0 ? ` · ${advancedCount}` : ''}<Icon name="chevron" size={13} style={{ transform: advanced ? 'rotate(90deg)' : undefined }} />
        </button>
        {hasFilters ? <button type="button" className="helios-run-center-clear-filters" onClick={clearFilters}><Icon name="x" size={13} />{t('center.actions.clearFilters')}</button> : null}
        {advanced && <div className="helios-extra-filters">
          <input type="text" aria-label={t('center.filters.requirementId')} placeholder={t('center.filters.requirementPlaceholder')} value={requirementId} onChange={event => setRequirementId(event.currentTarget.value)} />
          <input type="text" aria-label={t('center.filters.iterationId')} placeholder={t('center.filters.iterationPlaceholder')} value={iterationId} onChange={event => setIterationId(event.currentTarget.value)} />
          <select aria-label={t('center.filters.status')} value={status} onChange={event => setStatus(event.target.value as RunStatus | '')}>
            <option value="">{t('center.filters.statusAll')}</option>
            {(['queued', 'running', 'waiting_approval', 'paused', 'completed', 'cancelled', 'failed'] as RunStatus[]).map(value => <option key={value} value={value}>{statusLabel(t, value)}</option>)}
          </select>
          <select aria-label={t('center.filters.repository')} value={repository} onChange={event => setRepository(event.target.value)}>
            <option value="">{t('center.filters.repositoryAll')}</option>{repositories.map(value => <option key={value} value={value} title={value}>{repositoryLabels.get(value) ?? value}</option>)}
          </select>
        </div>}
      </section>

      {notificationError ? <div role="alert" className="helios-notice helios-run-center-error" style={{ color: theme.error, borderColor: tone(theme.error, 20), background: tone(theme.error, 6) }}><Icon name="alert" size={15} /><span>{t('center.error.notificationPermission', { message: notificationError })}</span></div> : null}
      {error ? <div role="alert" className="helios-notice helios-run-center-error" style={{ color: theme.error, borderColor: tone(theme.error, 20), background: tone(theme.error, 6) }}><Icon name="alert" size={15} /><span>{error}</span></div> : null}
      {[...actions].map(([id, entry]) => entry.message && !visibleIds.has(id) && (entry.state !== 'succeeded' || entry.action === 'delete') ? (
        <div key={id} role={entry.state === 'failed' ? 'alert' : 'status'} className="helios-notice helios-run-center-move-feedback">
          <span>{entry.message}</span>
          {entry.state !== 'pending' ? <button type="button" className="helios-link-button" onClick={() => updateAction(id)}>{t('center.actions.dismiss')}</button> : null}
        </div>
      ) : null)}
      {confirmation ? (
        <DeleteConfirmation key={confirmation.request} sessionId={sessionId} item={confirmation.item} trigger={confirmation.trigger}
          fallbackFocusRef={contentRef} load={driver.deletionImpact} t={t}
          onConfirm={token => {
            setConfirmation(undefined)
            void deleteRun(confirmation.item, token)
          }}
          onDismiss={() => setConfirmation(undefined)}
        />
      ) : null}
      {loading && runs.length ? <p role="status" className="helios-run-center-loading">{t('center.updating')}</p> : null}
      {loading && !runs.length ? <p role="status" className="helios-run-center-loading">{t('center.loading')}</p> : null}
      {!loading && !error && !runs.length ? (
        <div className="helios-run-center-empty">
          <Icon name="workflow" size={22} />
          <strong>{hasCriteria ? t('center.empty.filteredTitle') : attention ? t('center.empty.attentionTitle') : t('center.empty.idleTitle')}</strong>
          <span>{hasFilters ? t('center.empty.filteredHint') : t('center.empty.idleHint')}</span>
          {!hasFilters && driver.openSession ? <button type="button" className="helios-link-button" onClick={() => driver.openSession?.(sessionId)}>{t('center.actions.backToSession')}</button> : null}
          {hasFilters ? <button type="button" className="helios-link-button" onClick={clearFilters}>{t('center.empty.clearFilters')}</button> : null}
        </div>
      ) : null}

      {runs.length ? <RunCenterList groups={groups} actions={actions} inspecting={inspecting} detailErrorId={detailErrorId} now={now} loading={loading}
        onInspect={inspect} onDelete={requestDelete} openSession={driver.openSession} t={t} /> : null}
      </>}
      </div>

      {detail ? (
        <div className="helios-run-center-detail-backdrop" role="presentation" onClick={closeDetail}>
          <div ref={detailRef} className="helios-run-center-detail" role="dialog" aria-modal="true" aria-label={t('center.detail.taskLabel', { task: runCenterTitle({ task: detail.task, title: detail.identity?.title ?? '' }) })} tabIndex={-1} onClick={event => event.stopPropagation()}>
            <button type="button" className="helios-run-center-detail-close" aria-label={t('center.detail.close')} onClick={closeDetail}><Icon name="x" size={16} /></button>
            {detailError ? <div role="alert" className="helios-notice" style={{ clear: 'both', margin: '12px 16px 0', color: theme.warning, borderColor: tone(theme.warning, 20), background: tone(theme.warning, 6) }}><Icon name="alert" size={15} /><span>{t('center.error.detail', { message: detailError })}</span></div> : null}
            {(driver.effort || (driver.quality && detail.deliveryState === 'applied')) && <PilotRecords key={detail.id} initiallyOpen={evaluating} label={t('center.detail.pilotRecords')}>
              {driver.effort && <EffortPanel key={JSON.stringify([sessionId, detail.id])} sessionId={sessionId} runId={detail.id} updatedAt={detail.updatedAt}
                load={(id, query) => withPilotRefresh(query.action, () => driver.effort!(id, query))} t={t} />}
              {driver.quality && detail.deliveryState === 'applied' && <QualityPanel key={JSON.stringify(['quality', sessionId, detail.id])} sessionId={sessionId} runId={detail.id} initiallyOpen={evaluating}
                load={(id, query) => withPilotRefresh(query.action, () => driver.quality!(id, query))} t={t} />}
            </PilotRecords>}
            <AfterSidebarOpen.Provider value={closeDetail}><HeliosRunCardContent
              key={detail.id}
              run={detail}
              initialIntent={detailIntent}
              refreshPending={unconfirmedId === detail.id}
              execute={detailExecute}
              loadActivity={driver.activity ? loadActivity : undefined}
              loadFileDiff={driver.loadFileDiff}
              initialFeedback={feedbackDrafts[draftKey] ?? ''}
              onFeedbackChange={value => setFeedbackDrafts(current => ({ ...current, [draftKey]: value }))}
              renderFactorySlot={renderFactorySlot}
              t={t}
            /></AfterSidebarOpen.Provider>
          </div>
        </div>
      ) : null}
    </div>
  )
}
