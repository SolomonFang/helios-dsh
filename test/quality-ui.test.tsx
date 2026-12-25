// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runCenterItem } from '../src/format.js'
import { emptyQualityData, type QualityReport } from '../src/quality.js'
import { RunCenterStore, RunCenterView, type RunCenterDriver } from '../src/client/run-center.js'
import { en, zh, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { makeRun } from './helpers.js'

const run = makeRun({ sessionId: 'owner', status: 'completed', deliveryState: 'applied' })
const runId = run.id
const appliedAt = '2026-12-01T00:00:00.000Z'
const dueAt = '2026-12-08T00:00:00.000Z'
const blank = emptyQualityData()
function report(overrides: Partial<QualityReport> = {}): QualityReport {
  return { runId, revision: 0, status: 'due', appliedAt, dueAt, data: blank, ...overrides }
}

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
  vi.unstubAllGlobals()
})

function center(labels: Record<HeliosKey, string> = en, selected = run) {
  const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
    labels[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
  const store = new RunCenterStore()
  const load = vi.fn<NonNullable<RunCenterDriver['quality']>>(async () => report())
  const driver: RunCenterDriver = { quality: load, effort: vi.fn(), query: async () => ({ runs: [runCenterItem(selected)] }),
    inspect: async () => selected, attentionCount: async () => 0, execute: vi.fn() }
  const render = (sessionId = 'viewer') => act(async () => root.render(<RunCenterView {...{ sessionId, driver, store, t }} />))
  const panel = () => container.querySelector<HTMLElement>(`section[aria-label="${t('quality.title')}"]`)!
  const button = (key: HeliosKey) => [...panel().querySelectorAll('button')].find(button => button.textContent === t(key))!
  const click = (key: HeliosKey) => act(async () => button(key).click())
  const detail = async () => {
    await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('.helios-pilot-records button')?.click())
  }
  const open = async () => { await render(); await detail(); await click('quality.title') }
  const input = (key: HeliosKey) => [...panel().querySelectorAll('label')].find(el => el.textContent === t(key))!.querySelector('input')!
  const type = (key: HeliosKey, value: string) => act(async () => {
    const field = input(key)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return { render, detail, load, driver, panel, open, button, click, input, type }
}

const navigate = (key: HeliosKey) => act(async () => [...container.querySelectorAll('button')].find(b =>
  b.getAttribute('aria-label') === en[key] || b.textContent === en[key])!.click())

it('loads the profile queue lazily and opens review directly, even outside the list catalog', async () => {
  const { render, driver, panel, load, click } = center()
  const due = vi.fn<NonNullable<RunCenterDriver['dueReviews']>>().mockResolvedValueOnce({ items: [{ runId, dueAt }] }).mockResolvedValue({ items: [] })
  driver.dueReviews = due
  driver.query = vi.fn(async () => ({ runs: [] }))
  driver.inspect = vi.fn(async () => run)
  driver.pilot = vi.fn()
  driver.cohort = vi.fn()
  await render()
  await navigate('center.eval.title')
  expect(due).not.toHaveBeenCalled()
  await navigate('center.review.title')
  expect(due).toHaveBeenCalledWith('viewer', undefined)
  expect(driver.inspect).not.toHaveBeenCalled()
  expect(container.querySelector('.helios-review-item')?.textContent).toContain(runId)
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-review-item')!.click())
  expect(driver.inspect).toHaveBeenCalledWith('viewer', runId)
  expect(load).toHaveBeenCalledWith('viewer', { runId, action: 'show' })
  expect(panel().textContent).toContain(en['quality.confirm'])
  await click('quality.confirm')
  expect(due).toHaveBeenCalledTimes(1)
  load.mockResolvedValueOnce(report({ status: 'reviewed' }))
  await click('quality.done')
  await navigate('center.detail.close')
  expect(due).toHaveBeenCalledTimes(2)
  expect(document.activeElement?.getAttribute('aria-label')).toBe(en['center.review.title'])
  expect(container.textContent).toContain(en['center.review.empty'])
  expect(driver.query).toHaveBeenCalledTimes(1)
  expect(driver.cohort).not.toHaveBeenCalled()
  expect(driver.pilot).not.toHaveBeenCalled()
  expect(driver.execute).not.toHaveBeenCalled()
})

it('rechecks the current cursor rather than jumping to the first page after review', async () => {
  const { render, driver, click } = center()
  const after = '00000000-0000-4000-8000-000000000111'
  const due = vi.fn<NonNullable<RunCenterDriver['dueReviews']>>().mockResolvedValueOnce({ items: [{ runId: after, dueAt }], after })
    .mockResolvedValueOnce({ items: [{ runId, dueAt }] }).mockResolvedValue({ items: [] })
  driver.dueReviews = due
  await render()
  await navigate('center.eval.title')
  await navigate('center.review.title')
  await navigate('center.review.next')
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-review-item')!.click())
  await click('quality.confirm')
  await click('quality.done')
  await navigate('center.detail.close')
  expect(due).toHaveBeenCalledTimes(3)
  expect(due).toHaveBeenLastCalledWith('viewer', after)
  expect(container.textContent).toContain(en['center.review.end'])
})

it('retries only the requested review page and drops a late response after leaving', async () => {
  const { render, driver } = center()
  const page = { items: [{ runId, dueAt }], after: runId }
  let finish!: (value: typeof page) => void
  const due = vi.fn<NonNullable<RunCenterDriver['dueReviews']>>().mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce(page)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValue({ items: [] })
  driver.dueReviews = due
  await render()
  await navigate('center.eval.title')
  await navigate('center.review.title')
  await navigate('center.review.next')
  expect(container.textContent).not.toContain('private')
  expect(container.textContent).toContain(en['center.review.error'])
  await navigate('action.retry')
  expect(due).toHaveBeenLastCalledWith('viewer', runId)
  expect(container.textContent).toContain(en['center.review.end'])
  await navigate('center.review.previous')
  expect(due).toHaveBeenLastCalledWith('viewer', undefined)
  await navigate('center.review.refresh')
  await navigate('center.filters.all')
  await navigate('center.eval.title')
  await act(async () => finish(page))
  expect(container.textContent).toContain(en['center.review.empty'])
  expect(container.querySelector('.helios-review-item')).toBeNull()
})

it('does not offer a review on runs that have not been applied', async () => {
  const { render, detail, panel, load } = center(en, { ...run, deliveryState: 'pending' })
  await render()
  await detail()
  expect(panel()).toBeNull()
  expect(load).not.toHaveBeenCalled()
})

it('loads only on demand and leaves an unverified window read-only', async () => {
  const { render, detail, panel, load, driver, click, button } = center(zh)
  await render()
  await detail()
  expect(load).not.toHaveBeenCalled()
  load.mockResolvedValueOnce(report({ status: 'unknown', appliedAt: undefined, dueAt: undefined }))
  await click('quality.title')
  expect(load).toHaveBeenCalledWith('viewer', { action: 'show', runId })
  expect(driver.effort).not.toHaveBeenCalled()
  expect(panel().textContent).toContain(zh['quality.unavailable'])
  expect(panel().querySelector('input')).toBeNull()
  expect(button('quality.add')).toBeUndefined()
  expect(button('quality.confirm')).toBeUndefined()
  expect(panel().querySelector('time')).toBeNull()
})

it('records observations as a single snapshot, preserves edits across collapse, and only confirms after the Host marks the review due', async () => {
  const { open, load, type, input, click, panel, button } = center(zh)
  const data = { ...blank, byCause: { ...blank.byCause, testing: 3, implementation: 1 }, severe: 1, repairUsd: 0 }
  const saved = report({ revision: 1, data, updatedAt: dueAt })
  load.mockResolvedValueOnce(report({ status: 'observing' })).mockResolvedValueOnce({ ...saved, status: 'observing' }).mockResolvedValueOnce(saved)
  await open()
  expect(panel().textContent).toContain(zh['quality.wait'])
  expect([...panel().querySelectorAll('time')].map(e => e.dateTime)).toEqual([appliedAt, dueAt])
  expect(button('quality.confirm')).toBeUndefined()
  await click('quality.add')
  expect(panel().textContent).toContain(zh['quality.countRule'])
  expect(panel().textContent).toContain(zh['quality.repairRule'])
  expect(button('quality.save').disabled).toBe(true)
  await type('quality.cause.testing', '3')
  await click('quality.title')
  await click('quality.title')
  expect(input('quality.cause.testing').value).toBe('3')
  await type('quality.cause.implementation', '1')
  await type('quality.severe', '1')
  await type('quality.repairUsd', '0')
  await click('quality.save')
  expect(load).toHaveBeenCalledTimes(2)
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'save', runId, revision: 0, data })
  expect(panel().textContent).toContain('缺陷 4 个 · 其中严重 1 个')
  expect(panel().textContent).toContain('额外模型费用（美元） · 0')
  expect(panel().textContent).toContain('额外人工（秒） · 未知')
  expect(button('quality.confirm')).toBeUndefined()
  await click('quality.refresh')
  await click('quality.confirm')
  expect(panel().textContent).toContain('未填的修复成本仍为未知')
  await click('quality.back')
  expect(load).toHaveBeenCalledTimes(3)
  await click('quality.confirm')
  load.mockResolvedValueOnce({ ...saved, status: 'reviewed', revision: 2 })
  await click('quality.done')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'confirm', runId, revision: 1 })
  expect(panel().textContent).toContain(zh['quality.status.reviewed'])
  expect(button('quality.confirm')).toBeUndefined()
})

it('blocks malformed counts, severity, duration and USD; accepts the inclusive limits and preserves other fields', async () => {
  const { open, load, type, input, button, click, panel } = center()
  const data = { ...blank, byCause: { ...blank.byCause, design: 2 }, repairUsd: 0.000001 }
  load.mockResolvedValueOnce(report({ revision: 8, data }))
  await open()
  await click('quality.edit')
  expect(button('quality.confirm')).toBeUndefined()
  expect(input('quality.repairUsd').value).toBe('0.000001')
  for (const [key, bad, good, message] of [
    ['quality.cause.unknown', ['-1', '1.5', '', '1000', 'NaN'], '999', 'quality.invalidCause'],
    ['quality.severe', ['1002', '0.5', '-2', '1e2'], '1001', 'quality.invalidSevere'],
    ['quality.repairSeconds', ['-1', '5.4', '31536001', '  '], '31536000', 'quality.invalidSeconds'],
    ['quality.repairUsd', ['-0.1', '1e4', '0.0000001', '1000000.000001', '12.3.2'], '1000000.000000', 'quality.invalidUsd'],
  ] as const) {
    for (const invalid of bad) {
      await type(key, invalid)
      expect(input(key).getAttribute('aria-invalid')).toBe('true')
      expect(button('quality.save').disabled).toBe(true)
      expect(panel().querySelector('[role=alert]')?.textContent).toBe(en[message])
    }
    await type(key, good)
    expect(button('quality.save').disabled).toBe(false)
  }
  await click('quality.save')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'save', runId, revision: 8,
    data: { byCause: { ...data.byCause, unknown: 999 }, severe: 1001, repairSeconds: 31_536_000, repairUsd: 1_000_000 } })
})

it('requires an explicit zero-defect confirmation, locks repeated clicks, then reopens with unknown costs on correction', async () => {
  const { open, load, type, input, click, panel, button } = center()
  await open()
  expect(panel().textContent).toContain(en['quality.none'])
  await click('quality.confirm')
  expect(panel().textContent).toContain(en['quality.zeroNote'])
  expect(load).toHaveBeenCalledTimes(1)
  let finish!: (report: QualityReport) => void
  load.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const confirm = button('quality.done')
  await act(async () => { confirm.click(); confirm.click() })
  expect(load).toHaveBeenCalledTimes(2)
  expect(load).toHaveBeenLastCalledWith('viewer', { runId, action: 'confirm', revision: 0 })
  expect(panel().querySelector('progress')).not.toBeNull()
  await act(async () => finish(report({ revision: 1, status: 'reviewed', data: { ...blank, repairSeconds: 0, repairUsd: 0 } })))
  await click('quality.correct')
  expect(panel().textContent).toContain(en['quality.reopenNote'])
  expect(button('quality.reopen').disabled).toBe(true)
  await type('quality.cause.requirements', '1')
  expect(input('quality.repairSeconds').value).toBe('')
  expect(input('quality.repairUsd').value).toBe('')
  await type('quality.repairSeconds', '0')
  const corrected = { ...blank, byCause: { ...blank.byCause, requirements: 1 }, repairSeconds: 0 }
  load.mockResolvedValueOnce(report({ revision: 2, data: corrected }))
  await click('quality.reopen')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'save', runId, revision: 1, data: corrected })
  expect(button('quality.confirm')).toBeDefined()
  expect(panel().textContent).toContain(en['quality.status.due'])
})

it('retains actual costs on corrections and never reopens a reviewed record on formatting alone', async () => {
  const { open, load, type, input, click, button } = center()
  const data = { ...blank, byCause: { ...blank.byCause, integration: 1 }, repairSeconds: 0, repairUsd: 0.5 }
  load.mockResolvedValueOnce(report({ status: 'reviewed', revision: 4, data }))
  await open()
  await click('quality.correct')
  expect(input('quality.repairSeconds').value).toBe('0')
  expect(input('quality.repairUsd').value).toBe('0.5')
  await type('quality.repairUsd', '0.500000')
  expect(button('quality.reopen').disabled).toBe(true)
  await type('quality.repairSeconds', '')
  expect(button('quality.reopen').disabled).toBe(false)
  await click('quality.back')
  expect(load).toHaveBeenCalledTimes(1)
})

it('hides failed or misrouted results and requires an explicit refresh after a rejected write', async () => {
  const { open, load, panel, button, click } = center()
  load.mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce(report({ runId: 'wrong' }))
  await open()
  expect(panel().querySelector('[role=alert]')?.textContent).toBe(en['quality.readError'])
  await click('quality.refresh')
  expect(panel().querySelector('[role=alert]')?.textContent).toBe(en['quality.readError'])
  await click('quality.refresh')
  load.mockRejectedValueOnce(new Error('private'))
  await click('quality.confirm')
  await click('quality.done')
  expect(panel().querySelector('[role=alert]')?.textContent).toBe(en['quality.writeError'])
  expect(panel().textContent).not.toContain('private')
  expect(button('quality.add')).toBeUndefined()
  expect(button('quality.done')).toBeUndefined()
  expect(load).toHaveBeenCalledTimes(4)
  await click('quality.refresh')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'show', runId })
})

it('keeps a failed save for comparison only, clearing it when a matching write is observed', async () => {
  const { open, load, type, panel, click, button } = center(zh)
  await open()
  await click('quality.add')
  await type('quality.cause.design', '2')
  load.mockRejectedValueOnce(new Error('disconnected'))
  await click('quality.save')
  expect(button('quality.confirm')).toBeUndefined()
  await click('quality.refresh')
  expect(panel().textContent).toContain(zh['quality.draft'])
  expect(panel().textContent).toContain('方案设计 · 2')
  expect(panel().textContent).toContain(zh['quality.none'])
  expect(button('quality.confirm')).toBeUndefined()
  await click('quality.add')
  expect(panel().textContent).toContain(zh['quality.draft'])
  await click('quality.back')
  load.mockResolvedValueOnce(report({ revision: 1, data: { ...blank, byCause: { ...blank.byCause, design: 2 } } }))
  await click('quality.refresh')
  expect(panel().textContent).not.toContain(zh['quality.draft'])
  expect(button('quality.confirm')).toBeDefined()
  expect(load.mock.calls.filter(([, query]) => query.action === 'save')).toHaveLength(1)
})

it('discards a late save response when the viewing session changes', async () => {
  const { open, load, render, panel, type, click, detail } = center()
  await open()
  await click('quality.add')
  await type('quality.cause.integration', '2')
  let finish!: (report: QualityReport) => void
  load.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await click('quality.save')
  await render('second')
  expect(panel()).toBeNull()
  await detail()
  await click('quality.title')
  expect(load).toHaveBeenLastCalledWith('second', { action: 'show', runId })
  await act(async () => finish(report({ revision: 7, status: 'reviewed' })))
  expect(panel().textContent).toContain(en['quality.none'])
  expect(panel().textContent).not.toContain(en['quality.status.reviewed'])
})
