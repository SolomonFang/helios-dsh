// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { emptyEffortCategories, type EffortReport } from '../src/effort.js'
import { runCenterItem } from '../src/format.js'
import { RunCenterStore, RunCenterView, type RunCenterDriver } from '../src/client/run-center.js'
import { en, zh, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { makeRun } from './helpers.js'

const run = makeRun({ sessionId: 'original', status: 'completed', task: 'Inspect effort' })
const runId = run.id
const now = '2026-12-01T12:00:00Z'
const item: EffortReport['entries'][number] = { id: 7, category: 'review', seconds: 125, source: 'timer', at: now }
function report(overrides: Partial<EffortReport> = {}): EffortReport {
  return { runId, revision: 8, runVersion: 25, totalSeconds: 0, byCategory: emptyEffortCategories(),
    confirmed: false, canConfirm: true, entries: [], ...overrides }
}

let root: Root
let container: HTMLElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  vi.setSystemTime(new Date(now))
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function center(labels: Record<HeliosKey, string> = en) {
  const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
    labels[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
  const store = new RunCenterStore()
  const load = vi.fn<NonNullable<RunCenterDriver['effort']>>(async () => report())
  const driver: RunCenterDriver = { effort: load, query: async () => ({ runs: [runCenterItem(run)] }),
    inspect: async () => run, attentionCount: async () => 0, execute: vi.fn() }
  const render = (sessionId = 'viewer') => act(async () => root.render(<RunCenterView {...{ sessionId, driver, store, t }} />))
  const panel = () => container.querySelector<HTMLElement>(`section[aria-label="${t('effort.title')}"]`)!
  const button = (key: HeliosKey) => [...panel().querySelectorAll('button')].find(button => button.textContent === t(key))!
  const click = (key: HeliosKey) => act(async () => button(key).click())
  const detail = async () => {
    await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('.helios-pilot-records button')?.click())
  }
  const open = async () => { await render(); await detail(); await click('effort.title') }
  const category = (value: string) => act(async () => {
    const select = panel().querySelector('select')!
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const time = (minutes: string, seconds: string) => act(async () => {
    panel().querySelectorAll('input').forEach((input, i) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, i ? seconds : minutes)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  })
  return { render, panel, button, click, detail, load, open, category, time }
}

it('loads only when opened, starts once and stops the Host timer even after collapse', async () => {
  const { render, detail, load, panel, button, click, category } = center(zh)
  await render()
  await detail()
  expect(load).not.toHaveBeenCalled()
  await click('effort.title')
  expect(load).toHaveBeenCalledWith('viewer', { runId, action: 'show' })
  expect(panel().textContent).toContain(zh['effort.note'])
  await category('acceptance')
  const timing = report({ active: { runId, category: 'acceptance', startedAt: now }, revision: 9, canConfirm: false })
  load.mockResolvedValueOnce(timing).mockResolvedValueOnce(timing)
  await act(async () => { button('effort.start').click(); button('effort.start').click() })
  expect(load).toHaveBeenCalledTimes(2)
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, revision: 8, action: 'start', category: 'acceptance' })
  expect(button('effort.stop').disabled).toBe(true)
  expect(button('effort.add')).toBeUndefined()
  await click('effort.title')
  await act(async () => vi.advanceTimersByTime(2000))
  expect(panel().textContent).toContain('正在计时：测试验收 · 2 秒')
  await click('effort.title')
  expect(button('effort.stop').disabled).toBe(false)
  await click('effort.stop')
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, revision: 9, action: 'stop' })
})

it.each(['2026-11-30T23:59:59Z', '2026-12-01T12:01:00Z'])('requires deliberate discard for invalid timer %s', async startedAt => {
  const { load, open, button, click, panel } = center()
  load.mockResolvedValueOnce(report({ active: { runId, category: 'delivery', startedAt }, canConfirm: false, entries: [item] }))
  await open()
  expect(button('effort.stop').disabled).toBe(true)
  expect(button('effort.edit')).toBeUndefined()
  expect(panel().textContent).toContain(en['effort.invalidTime'])
  await click('effort.cancel')
  await click('effort.back')
  await click('effort.cancel')
  expect(load).toHaveBeenCalledTimes(1)
  await click('effort.discard')
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, revision: 8, action: 'cancel' })
})

it('does not let another run control the profile timer or confirm while unfinished', async () => {
  const { load, open, button, panel } = center()
  load.mockResolvedValueOnce(report({ active: { runId: 'other', category: 'design', startedAt: now }, canConfirm: false }))
  await open()
  expect(panel().textContent).toContain('/helios effort other')
  expect(button('effort.start').disabled).toBe(true)
  for (const key of ['effort.stop', 'effort.cancel', 'effort.confirm'] as const) expect(button(key)).toBeUndefined()
  expect(button('effort.add')).toBeDefined()
})

it('validates seconds, sends versioned manual entries, edits by id and confirms removals', async () => {
  const { open, panel, button, click, load, category, time } = center()
  await open()
  await click('effort.add')
  for (const [m, s] of [['', ''], ['1', '60'], ['720', '1'], ['-1', '1'], ['0.5', '1']] as const) {
    await time(m, s)
    expect(button('effort.submit').disabled).toBe(true)
  }
  await time('720', '0')
  expect(button('effort.submit').disabled).toBe(false)
  await time('2', '05')
  await category('review')
  const withTime = report({ entries: [item], totalSeconds: 125, byCategory: { ...emptyEffortCategories(), review: 125 }, revision: 9 })
  load.mockResolvedValueOnce(withTime)
  await click('effort.submit')
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, action: 'add', revision: 8, category: 'review', seconds: 125 })
  expect(panel().textContent).toContain('Logged: 2m 5s')
  await click('effort.edit')
  expect(button('effort.submit').disabled).toBe(true)
  expect([...panel().querySelectorAll('input')].map(i => i.value)).toEqual(['2', '5'])
  await time('', '1')
  await category('rework')
  load.mockResolvedValueOnce(report({ totalSeconds: 1, revision: 10, entries: [{ ...item, id: 10, category: 'rework', seconds: 1, source: 'edit' }] }))
  await click('effort.submit')
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, action: 'edit', revision: 9, id: 7, category: 'rework', seconds: 1 })
  await click('effort.remove')
  expect(load).toHaveBeenCalledTimes(3)
  expect(panel().textContent).toContain('Rework guidance · 1s')
  await click('effort.removeNow')
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, action: 'remove', revision: 10, id: 10 })
})

it('separates explicit zero effort from unknown, guards confirmation with the run version, and requires a new read on write errors', async () => {
  const { open, click, load, panel, button } = center(zh)
  await open()
  expect(panel().textContent).toContain(zh['effort.empty'])
  await click('effort.confirm')
  expect(panel().textContent).toContain(zh['effort.zeroNote'])
  expect(load).toHaveBeenCalledTimes(1)
  load.mockRejectedValueOnce(new Error('private details'))
  await click('effort.done')
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, action: 'confirm', runVersion: 25, revision: 8 })
  expect(panel().querySelector('[role=alert]')?.textContent).toBe(zh['effort.writeError'])
  expect(button('effort.confirm')).toBeUndefined()
  expect(button('effort.start')).toBeUndefined()
  expect(load).toHaveBeenCalledTimes(2)
  load.mockResolvedValueOnce(report({ revision: 9, confirmed: true }))
  await click('effort.refresh')
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, action: 'show' })
  expect(panel().textContent).toContain('已记录 0 秒 · 已确认完整')
  expect(panel().textContent).toContain(zh['effort.confirmedNote'])
  expect(button('effort.confirm')).toBeUndefined()
})

it('pages both ways with cumulative time, rejects a misrouted report, and isolates late reads after switching sessions', async () => {
  const { render, detail, load, panel, click, open } = center()
  const first = report({ entries: [item], totalSeconds: 3661, before: 7 })
  load.mockResolvedValueOnce(first).mockResolvedValueOnce(report({ entries: [{ ...item, id: 3 }], totalSeconds: 3661 })).mockResolvedValueOnce(first)
  await open()
  await click('effort.older')
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, action: 'show', before: 7 })
  expect(panel().textContent).toContain('Logged: 1h 1m 1s')
  expect(panel().textContent).toContain('#3')
  await click('effort.newer')
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, action: 'show' })
  await click('effort.confirm')
  expect(panel().textContent).toContain('Does 1h 1m 1s')
  await click('effort.back')
  load.mockResolvedValueOnce(report({ runId: 'wrong' }))
  await click('effort.refresh')
  expect(panel().textContent).toContain(en['effort.readError'])
  let finish!: (value: EffortReport) => void
  load.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await click('effort.refresh')
  expect(panel().querySelector('progress')).not.toBeNull()
  await render('second')
  expect(panel()).toBeNull()
  await detail()
  await click('effort.title')
  expect(load).toHaveBeenLastCalledWith('second', { runId, action: 'show' })
  await act(async () => finish(first))
  expect(panel().textContent).not.toContain('#7')
  expect(panel().textContent).toContain(en['effort.empty'])
})
