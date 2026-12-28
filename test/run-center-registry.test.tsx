// @vitest-environment jsdom

import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RunCenterStore, RunCenterView, type CenterItem, type RunCenterDriver } from '../src/client/run-center.js'
import { ProjectRegistryEditor } from '../src/client/project-registry.js'
import { ConfiguredRunCenter } from '../src/client/index.js'
import type { HeliosSettingsValue } from '../src/client/settings.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { en, type HeliosKey } from '../src/client/locales/index.js'
import { runCenterItem } from '../src/format.js'
import { repositoryRecordSchema, serializeProjectRegistry } from '../src/project-schema.js'
import { makeRun } from './helpers.js'

const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
  en[key].replace(/\{([^}]+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate

let root: Root
let container: HTMLElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function pending<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function center(tasks: string[], execute: RunCenterDriver['execute']) {
  const runs = tasks.map((task, i) => runCenterItem(makeRun({
    id: `00000000-0000-4000-8000-00000000000${i + 1}`, task, status: 'failed',
  })))
  const driver: RunCenterDriver = {
    execute, query: vi.fn(async () => ({ runs })), inspect: vi.fn(),
    openSession: vi.fn(), attentionCount: vi.fn(async () => 0),
  }
  const store = new RunCenterStore()
  const render = async (sessionId: string) => {
    await act(async () => root.render(<RunCenterView {...{ sessionId, driver, store, t }} />))
  }
  return { driver, render }
}

const primary = (task: string) => container.querySelector<HTMLButtonElement>(`article[aria-label="${task}"] .helios-primary-action`)!

it('loads the journal only after opening history, through the viewing session', async () => {
  const run = makeRun({ status: 'completed', task: 'Delivery', sessionId: 'original' })
  const { driver, render } = center([], vi.fn())
  vi.mocked(driver.query).mockResolvedValue({ runs: [runCenterItem(run)] })
  vi.mocked(driver.inspect).mockResolvedValue(run)
  driver.activity = vi.fn().mockResolvedValue({ runId: run.id, entries: [], metrics: {
    executionMs: null, approvalWaitMs: null, decisions: 0, reworkRequests: 0, firstAcceptance: 'unknown', stages: [],
  } })
  await render('viewer')
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!.click())
  expect(driver.inspect).toHaveBeenCalledWith('original', run.id)
  expect(driver.query).toHaveBeenCalledTimes(1)
  expect(driver.activity).not.toHaveBeenCalled()
  await act(async () => {
    const log = [...container.querySelectorAll('button')].find(item => item.textContent === t('card.log'))!
    log.click()
  })
  expect(driver.activity).toHaveBeenCalledWith('viewer', run.id, undefined)
  expect(container.textContent).toContain(t('activity.empty'))
})

it('lists blockers first and keeps filtered matches distinct from the global attention count', async () => {
  const { driver, render } = center([], vi.fn())
  const submit = makeRun({ id: '00000000-0000-4000-8000-000000000011', task: 'Approve', status: 'waiting_approval', deliveryState: 'pending' })
  const runs: CenterItem[] = [
    runCenterItem(makeRun({ id: '00000000-0000-4000-8000-000000000012', task: 'History', status: 'completed', deliveryState: 'discarded' })),
    runCenterItem(makeRun({ id: '00000000-0000-4000-8000-000000000013', task: 'Develop', status: 'running' })),
    { ...runCenterItem(makeRun({ id: '00000000-0000-4000-8000-000000000014', task: 'Failed', status: 'failed', error: 'check timed out', deliveryState: 'pending' })), riskLevel: 'L2' },
    { ...runCenterItem(submit), riskLevel: 'L4', attentionSince: '2026-11-30T11:00:00.000Z' },
  ]
  vi.mocked(driver.query).mockImplementation(async (_, query) => ({ runs: query.attention ? runs.slice(2) : runs }))
  vi.mocked(driver.attentionCount).mockResolvedValue(9)
  vi.mocked(driver.inspect).mockResolvedValue(submit)
  await render('main')
  const labels = () => [...container.querySelectorAll('article')].map(item => item.getAttribute('aria-label'))
  const click = (label: string) => act(async () => [...container.querySelectorAll('button')].find(item => item.textContent === label)!.click())
  expect(labels()).toEqual(['Approve', 'Failed', 'Develop', 'History'])
  const first = primary('Approve').closest('article')!
  expect(first.textContent).toContain(t('status.waiting_approval'))
  expect(first.textContent).toContain(t('center.reason.reviewApproval'))
  const cardOrder = [...first.children].map(child => child.className)
  expect(cardOrder.indexOf('helios-run-center-card-title')).toBeLessThan(cardOrder.indexOf('helios-run-center-card-reason'))
  expect(cardOrder.indexOf('helios-run-center-card-reason')).toBeLessThan(cardOrder.indexOf('helios-run-center-card-actions'))
  expect(cardOrder.indexOf('helios-run-center-card-actions')).toBeLessThan(cardOrder.indexOf('helios-run-center-card-context'))
  expect(first.textContent).toContain(t('center.item.risk', { level: 'L4' }))
  expect(first.querySelector('time')?.dateTime).toBe('2026-11-30T11:00:00.000Z')
  expect(first.querySelector('time')?.textContent).toContain('Waiting')
  expect(primary('Failed').textContent).toBe(t('card.inspectBlock'))
  expect(primary('Failed').closest('article')!.textContent).toContain(t('center.reason.inspectBlock'))
  expect(primary('Failed').closest('article')!.textContent).not.toContain('check timed out')
  await click(t('center.filters.attention'))
  expect(driver.query).toHaveBeenLastCalledWith('main', {}, false)
  expect(driver.query).toHaveBeenCalledTimes(2)
  expect(labels()).toEqual(['Approve', 'Failed'])
  expect(container.textContent).toContain(t('center.overview.attention', { count: 9 }))
  expect(container.textContent).toContain(t('center.overview.filtered', { count: 2, attention: 2 }))
  await click(t('center.filters.all'))
  expect(labels()).toEqual(['Approve', 'Failed', 'Develop', 'History'])
  await act(async () => primary('Approve').click())
  expect(driver.execute).not.toHaveBeenCalled()
  expect(driver.inspect).toHaveBeenCalledWith(submit.sessionId, submit.id)
})

it('shows a concise structured title in the list and preserves the raw task and diagnostics in details', async () => {
  const run = makeRun({
    task: 'Raw requirement with a long explanation', status: 'failed', error: 'raw diagnostic',
    identity: { requirementId: 'er-1002', iterationId: '260100', title: 'Invoice display', baselineCandidates: [], warnings: [] },
  })
  const { driver, render } = center([], vi.fn())
  vi.mocked(driver.query).mockResolvedValue({ runs: [runCenterItem(run)] })
  vi.mocked(driver.inspect).mockResolvedValue(run)
  await render('main')
  const item = primary('Invoice display').closest('article')!
  expect(item.textContent).toContain('Invoice display')
  expect(item.textContent).not.toContain('Raw requirement with a long explanation')
  expect(item.textContent).not.toContain('raw diagnostic')
  await act(async () => primary('Invoice display').click())
  expect(container.querySelector('[role=dialog]')?.textContent).toContain('raw diagnostic')
  await act(async () => [...container.querySelectorAll('button')].find(item => item.textContent === t('card.plan'))!.click())
  expect(container.querySelector('[role=dialog]')?.textContent).toContain('Raw requirement with a long explanation')
  expect(container.querySelector('[role=dialog]')?.getAttribute('aria-label')).toBe(t('center.detail.taskLabel', { task: 'Invoice display' }))
})

it('isolates list filters, hides dormant controls and ignores a delayed detail after switching views', async () => {
  const { driver, render } = center(['Alpha'], vi.fn())
  const task = makeRun({ task: 'Alpha' })
  vi.mocked(driver.query).mockResolvedValue({ runs: [{ ...runCenterItem(task), workspace: '/work' }] })
  const detail = pending<typeof task>()
  vi.mocked(driver.inspect).mockReturnValueOnce(detail.promise)
  driver.cohort = vi.fn(async () => ({ batches: [] }))
  await render('main')
  const button = (key: HeliosKey) => [...container.querySelectorAll('button')].find(b => b.textContent === t(key) || b.getAttribute('aria-label') === t(key))!
  const select = (key: HeliosKey) => container.querySelector<HTMLSelectElement>(`select[aria-label="${t(key)}"]`)!
  const set = (key: HeliosKey, value: string) => act(async () => {
    select(key).value = value
    select(key).dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(button('center.filters.all').getAttribute('aria-pressed')).toBe('true')
  expect(select('center.filters.status')).toBeNull()
  await set('center.filters.workspace', '/work')
  const more = button('center.filters.more')
  await act(async () => more.click())
  await set('center.filters.status', 'completed')
  await act(async () => more.click())
  expect(more.textContent).toContain('1')
  expect(select('center.filters.status')).toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!.click())
  await act(async () => button('center.eval.title').click())
  await act(async () => detail.resolve(task))
  expect(container.querySelector('[role=dialog]')).toBeNull()
  expect(container.querySelector('article')).toBeNull()
  expect(container.querySelector('input[type=search]')).toBeNull()
  await act(async () => button('cohort.title').click())
  expect(select('center.eval.workspace').value).toBe('')
  await act(async () => button('center.filters.all').click())
  expect(select('center.filters.workspace').value).toBe('/work')
  expect(driver.query).toHaveBeenCalledWith('main', { workspace: '/work', status: 'completed' }, false)
  expect(container.querySelector('[role=dialog]')).toBeNull()
  expect(container.querySelector('.helios-evaluation-tools')).toBeNull()
})

it('mounts evaluation tools only for an enabled profile and unmounts them when disabled', async () => {
  const value: HeliosSettingsValue = {
    autoDispatch: false, evaluationTools: false, worktreeIsolation: true, requireWorktreeIsolation: true,
    language: 'auto', maxConcurrentRuns: 2, repositoryRoots: '', projectRegistry: '',
    requirementsPrompt: '', designPrompt: '', developmentPrompt: '', reviewPrompt: '', testingPrompt: '', conflictFixPrompt: '',
    requirementsEnabled: undefined, designEnabled: undefined, developmentEnabled: undefined, reviewEnabled: undefined, testingEnabled: undefined,
  }
  let snapshot = { status: 'ready' as const, writable: true, value }
  const listeners = new Set<() => void>()
  const form = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  } as unknown as ComponentProps<typeof ConfiguredRunCenter>['form']
  const driver: RunCenterDriver = {
    execute: vi.fn(), query: vi.fn(async () => ({ runs: [] })), inspect: vi.fn(), attentionCount: vi.fn(async () => 0),
    pilot: vi.fn(), effort: vi.fn(), quality: vi.fn(), dueReviews: vi.fn(), cohort: vi.fn(),
  }
  const store = new RunCenterStore()
  await act(async () => root.render(<ConfiguredRunCenter form={form} sessionId="main" driver={driver} store={store} t={t} />))
  const evaluationButton = () => [...container.querySelectorAll('button')].find(item => item.textContent === t('center.eval.title'))
  expect(evaluationButton()).toBeUndefined()
  expect(container.querySelector('.helios-evaluation-tools')).toBeNull()

  await act(async () => {
    snapshot = { ...snapshot, value: { ...snapshot.value, evaluationTools: true } }
    for (const listener of listeners) listener()
  })
  await act(async () => evaluationButton()!.click())
  expect(container.querySelector('.helios-evaluation-tools')).not.toBeNull()

  await act(async () => {
    snapshot = { ...snapshot, value: { ...snapshot.value, evaluationTools: false } }
    for (const listener of listeners) listener()
  })
  expect(evaluationButton()).toBeUndefined()
  expect(container.querySelector('.helios-evaluation-tools')).toBeNull()
  expect([...container.querySelectorAll('button')].find(item => item.textContent === t('center.filters.all'))?.getAttribute('aria-pressed')).toBe('true')
})

it('skips unchanged details by write version and rereads when only the version changes', async () => {
  vi.useFakeTimers()
  const run = makeRun({ task: 'Versioned', writeVersion: 7 })
  const item = { ...runCenterItem(run), writeVersion: 7 }
  const { driver, render } = center([], vi.fn())
  vi.mocked(driver.query).mockResolvedValue({ runs: [item] })
  vi.mocked(driver.inspect).mockImplementation(async () => ({ ...run }))
  await render('main')
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!.click())
  expect(driver.inspect).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(driver.inspect).toHaveBeenCalledTimes(1)
  item.writeVersion = 8
  run.writeVersion = 8
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(driver.inspect).toHaveBeenCalledTimes(2)
  expect(item.updatedAt).toBe(run.updatedAt)
})

it('keeps the workbench usable if the global count is unavailable', async () => {
  const { driver, render } = center(['Alpha'], vi.fn())
  vi.mocked(driver.attentionCount).mockRejectedValue(new Error('count unavailable'))
  await render('main')
  expect(container.querySelector('[role=alert]')?.textContent).toContain('count unavailable')
  expect(primary('Alpha').disabled).toBe(false)
})

it.each([true, false])('opens baseline details rather than resuming, including pending delivery (%s)', async pendingDelivery => {
  const run = makeRun({
    task: 'Baseline', status: 'paused', error: 'missing branch', baseBranch: 'release',
    ...(pendingDelivery ? { deliveryState: 'pending' as const } : {}),
    baselineBlock: { id: '00000000-0000-4000-8000-000000000012', sourcePath: '/sibling', requested: 'release', reason: 'missing', choices: [] },
  })
  const { driver, render } = center([], vi.fn().mockResolvedValue('ok'))
  vi.mocked(driver.query).mockResolvedValue({ runs: [runCenterItem(run)] })
  vi.mocked(driver.inspect).mockResolvedValue(run)
  await render('main')
  expect(primary('Baseline').textContent).toBe(t('action.reviewBaseline'))
  await act(async () => primary('Baseline').click())
  expect(driver.inspect).toHaveBeenCalledWith(run.sessionId, run.id)
  expect(driver.execute).not.toHaveBeenCalled()
  const refresh = [...container.querySelectorAll('[role=dialog] button')].find(btn => btn.textContent === t('card.baseline.refresh')) as HTMLButtonElement
  await act(async () => refresh.click())
  expect(driver.execute).toHaveBeenCalledWith(run.sessionId, `/helios resume --run ${run.id} --refresh-baseline ${run.baselineBlock!.id}`)
})

it('inspects each failure without writing, including across a session change', async () => {
  const a = pending<ReturnType<typeof makeRun>>()
  const execute = vi.fn()
  const { driver, render } = center(['Alpha', 'Beta'], execute)
  vi.mocked(driver.inspect).mockReturnValue(a.promise)
  await render('session')
  await act(async () => { primary('Alpha').click(); primary('Alpha').click() })
  expect(execute).not.toHaveBeenCalled()
  expect(primary('Alpha').disabled).toBe(true)
  await act(async () => a.resolve(makeRun({ task: 'Alpha' })))
  expect(container.querySelector('[role=dialog]')).not.toBeNull()
})

it('does not execute a stale quick command after a session change', async () => {
  const old = pending<ReturnType<typeof makeRun>>()
  const current = pending<ReturnType<typeof makeRun>>()
  const execute = vi.fn()
  const { driver, render } = center(['Alpha'], execute)
  vi.mocked(driver.inspect).mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
  await render('old')
  await act(async () => primary('Alpha').click())
  await render('current')
  await act(async () => old.reject(new Error('obsolete')))
  expect(primary('Alpha').disabled).toBe(false)
  expect(container.textContent).not.toContain('obsolete')
  expect(execute).not.toHaveBeenCalled()
  await act(async () => primary('Alpha').click())
  await act(async () => current.resolve(makeRun({ task: 'Alpha' })))
  expect(execute).not.toHaveBeenCalled()
  expect(container.querySelector('[role=dialog]')).not.toBeNull()
})

it('explains how to start and returns to the session from the empty workbench', async () => {
  const { driver, render } = center([], vi.fn())
  await render('main')
  const empty = container.querySelector('.helios-run-center-empty')!
  expect(empty.textContent).toContain('role and base branch')
  await act(async () => empty.querySelector('button')!.click())
  expect(driver.openSession).toHaveBeenCalledWith('main')
})

it('shows capped results and uses complete filter dimensions', async () => {
  const run = makeRun({ task: 'Oldest', status: 'completed', deliveryState: 'discarded' })
  const { driver, render } = center([], vi.fn())
  vi.mocked(driver.query).mockResolvedValue({ runs: [runCenterItem(run)], total: 501, truncated: true, workspaces: ['/old'], repositories: ['/old-repo'] })
  await render('main')
  expect(container.textContent).toContain(t('center.overview.truncated', { shown: 1, total: 501 }))
  const workspaceOption = container.querySelector<HTMLOptionElement>('option[value="/old"]')!
  expect(workspaceOption.textContent).toBe('old')
  expect(workspaceOption.title).toBe('/old')
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-filters > button')!.click())
  const repositoryOption = container.querySelector<HTMLOptionElement>('option[value="/old-repo"]')!
  expect(repositoryOption.textContent).toBe('old-repo')
  expect(repositoryOption.title).toBe('/old-repo')
})

it('locks all registry changes during save, keeps rejected drafts and releases locks for retry', async () => {
  const value = serializeProjectRegistry({ version: 2, repositories: ['one', 'two'].map(id => repositoryRecordSchema.parse({
    id, name: id, path: `/work/${id}`, kind: 'git', profile: { copyIgnored: [] },
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  })) })
  const first = pending<boolean>()
  const onSave = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(true)
  const button = (key: HeliosKey) => [...container.querySelectorAll('button')].find(node => node.textContent === t(key))!
  await act(async () => root.render(<ProjectRegistryEditor value={value} writable onSave={onSave} t={t} />))
  await act(async () => button('settings.repositories.remove').click())
  await act(async () => button('settings.repositories.edit').click())
  expect(button('settings.repositories.save').disabled).toBe(true)
  await act(async () => button('settings.repositories.cancel').click())
  await act(async () => button('settings.repositories.save').click())
  for (const key of ['settings.repositories.addRepository', 'settings.repositories.edit', 'settings.repositories.remove', 'settings.repositories.discard', 'settings.repositories.saving'] as const) {
    expect(button(key).disabled).toBe(true)
  }
  await act(async () => first.resolve(false))
  expect(button('settings.repositories.save').disabled).toBe(false)
  expect(container.querySelector('[role=alert]')?.textContent).toContain(t('settings.repositories.rejected'))
  await act(async () => button('settings.repositories.save').click())
  expect(onSave.mock.calls[1]).toEqual(onSave.mock.calls[0])
  expect(button('settings.repositories.save').disabled).toBe(true)
  expect(button('settings.repositories.remove').disabled).toBe(false)
})
