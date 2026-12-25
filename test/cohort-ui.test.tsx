// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { emptyControl, type CohortReport, type CohortResult, type ControlData } from '../src/cohort.js'
import { RunCenterStore, RunCenterView, type RunCenterDriver } from '../src/client/run-center.js'
import type { CohortLoader } from '../src/client/cohort-panel.js'
import { Evaluation } from '../src/client/evaluation.js'
import { en, zh, type HeliosKey } from '../src/client/locales/index.js'
import { emptyUsage } from '../src/usage.js'
import { emptyPilotEffort } from '../src/effort.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { runCenterItem } from '../src/format.js'
import { makeRun } from './helpers.js'

const run = makeRun({ task: 'Sensitive title', status: 'completed' })
const batch = { code: 'B01', createdAt: run.createdAt, size: 2 }
const first = { slot: 1, runId: run.id, missing: false, data: null }
const second = { slot: 2, runId: null, missing: true, data: null }
function result(data: ControlData | null = null, revision = 2): CohortResult {
  const report: CohortReport = { ...batch, days: 30, revision, asOf: run.createdAt, slots: [{ ...first, data }, second], helios: {
    risk: 'all', samples: 1, runs: 1, standalone: 1, applied: 0, verifiedApplied: 0, unratedApplied: 0, completed: 1,
    open: 0, discarded: 0, failed: 0, cancelled: 0, firstApproved: 0, firstRejected: 0, firstPending: 0, firstInterrupted: 0,
    reworkRequests: 0, decisions: 0, timed: 0, medianApplyMs: null,
  } }
  return { batches: [batch], report }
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
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function harness(labels: Record<HeliosKey, string> = en) {
  const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
    labels[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
  const load = vi.fn<CohortLoader>(async (_, query) => query.action === 'list' ? { batches: [batch] } : result())
  const driver: RunCenterDriver = { cohort: load, query: async () => ({ runs: [{ ...runCenterItem(run), workspace: '/work' }] }),
    execute: vi.fn(), inspect: async () => run, attentionCount: async () => 0 }
  const store = new RunCenterStore()
  const render = (sessionId = 'viewer') => act(async () => root.render(<RunCenterView {...{ driver, store, sessionId, t }} />))
  const version = (n: number) => act(async () => root.render(<Evaluation sessionId="viewer" active driver={driver} catalog={[]} workspaces={[]}
    link={{ inspect: vi.fn(), inspecting: '' }} dataVersion={n} t={t} />))
  const panel = () => container.querySelector<HTMLElement>(`section[aria-label="${t('cohort.title')}"]`)!
  const button = (key: HeliosKey) => [...panel().querySelectorAll('button')].find(b => b.textContent === t(key))
  const view = (key: HeliosKey) => act(async () => [...container.querySelectorAll<HTMLButtonElement>('.helios-run-center-scope button')].find(b => b.textContent === t(key))!.click())
  const click = async (key: HeliosKey) => {
    if (key === 'cohort.title') {
      if (!container.querySelector('.helios-evaluation-tools')) await view('center.eval.title')
      await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${t(key)}"]`)!.click())
    } else await act(async () => button(key)!.click())
  }
  const field = (key: HeliosKey) => [...panel().querySelectorAll('label')].find(l => l.textContent?.trimStart().startsWith(t(key)))!.querySelector<HTMLInputElement | HTMLSelectElement>('input, select')!
  const type = (key: HeliosKey, value: string) => act(async () => {
    const el = field(key)
    const isInput = el instanceof HTMLInputElement
    Object.getOwnPropertyDescriptor(isInput ? HTMLInputElement.prototype : HTMLSelectElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event(isInput ? 'input' : 'change', { bubbles: true }))
  })
  const workspace = (value: string) => act(async () => {
    const input = container.querySelector<HTMLSelectElement>(`select[aria-label="${t('center.eval.workspace')}"]`)!
    input.value = value
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const select = async () => { await click('cohort.title'); await type('cohort.select', 'B01') }
  return { render, version, load, panel, click, button, type, field, workspace, select, view, driver }
}

it('creates only after validating the code and confirming the current workspace and first-start window', async () => {
  const { render, load, panel, click, button, type, workspace } = harness(zh)
  await render()
  expect(load).not.toHaveBeenCalled()
  await click('cohort.title')
  expect(load).toHaveBeenCalledWith('viewer', { action: 'list' })
  await click('cohort.new')
  for (const code of ['Alice', 'B1-2', ' B12', 'b01', 'B123456789', 'B01']) {
    await type('cohort.code', code)
    expect(button('cohort.lock')!.disabled).toBe(true)
  }
  expect(panel().textContent).toContain(zh['cohort.duplicate'])
  await type('cohort.code', 'B01234567')
  await type('pilot.window', '90')
  await click('cohort.lock')
  expect(button('cohort.create')).toBeDefined()
  await workspace('/work')
  expect(button('cohort.create')).toBeUndefined()
  await click('cohort.lock')
  expect(panel().textContent).toContain('「/work」中近 90 天')
  expect(load).toHaveBeenCalledTimes(1)
  const data = result()
  const response = { batches: [{ ...batch, code: 'B01234567' }], report: { ...data.report!, code: 'B01234567', days: 90 } }
  let finish!: (data: CohortResult) => void
  load.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const confirm = button('cohort.create')!
  await act(async () => { confirm.click(); confirm.click() })
  expect(load).toHaveBeenCalledTimes(2)
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'create', code: 'B01234567', days: 90, workspace: '/work' })
  await act(async () => finish(response))
  await workspace('')
  expect(load).toHaveBeenCalledTimes(2)
  expect(panel().textContent).toContain('不随列表筛选变化')
  expect(panel().textContent).toContain(zh['cohort.run'])
  expect(panel().textContent).not.toContain(run.task)
  await type('cohort.slot', '2')
  expect(panel().textContent).toContain(zh['cohort.missingNote'])
  expect(panel().textContent).not.toContain(zh['cohort.run'])
})

it('keeps setup fields, but dismisses lock and delete confirmations on view changes', async () => {
  const { render, load, click, view, button, field, type, driver } = harness()
  await render()
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-card-delete')!.click())
  const confirmation = () => container.querySelector(`[aria-label="${en['center.confirm.deleteTitle']}"]`)
  expect(confirmation()).not.toBeNull()
  await click('cohort.title')
  await click('cohort.new')
  await type('cohort.code', 'B02')
  await type('pilot.window', '7')
  await click('cohort.lock')
  await view('center.filters.all')
  expect(confirmation()).toBeNull()
  await view('center.eval.title')
  expect(button('cohort.create')).toBeUndefined()
  expect(field('cohort.code').value).toBe('B02')
  expect(field('pilot.window').value).toBe('7')
  expect(load).toHaveBeenCalledTimes(1)
  expect(driver.execute).not.toHaveBeenCalled()
})

it('opens the slot’s original without leaving its draft and rechecks revisions on return', async () => {
  const { render, select, click, view, type, field, load, panel, driver } = harness()
  driver.inspect = vi.fn(async () => run)
  await render()
  await select()
  await click('cohort.add')
  await type('cohort.seconds', '75')
  const inspect = [...panel().querySelectorAll('button')].find(b => b.textContent?.startsWith(en['cohort.run']))!
  await act(async () => inspect.click())
  expect(driver.inspect).toHaveBeenCalledWith(run.sessionId, run.id)
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-detail-close')!.click())
  expect(document.activeElement).toBe(inspect)
  expect(field('cohort.seconds').value).toBe('75')
  await view('center.filters.attention')
  expect(panel()).toBeNull()
  load.mockResolvedValueOnce(result({ ...emptyControl(), seconds: 76 }, 3))
  await view('center.eval.title')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'show', code: 'B01' })
  expect(field('cohort.seconds').value).toBe('75')
  expect(panel().textContent).toContain(en['cohort.changed'])
  await render('different')
  expect(panel()).toBeNull()
  await select()
  await click('cohort.add')
  expect(field('cohort.seconds').value).toBe('')
})

it('prevents switching slots while the original run is opening', async () => {
  const { render, select, panel, driver, field } = harness()
  let finish!: (value: typeof run) => void
  driver.inspect = vi.fn<RunCenterDriver['inspect']>().mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValue(run)
  await render()
  await select()
  await act(async () => [...panel().querySelectorAll('button')].find(b => b.textContent?.startsWith(en['cohort.run']))!.click())
  expect(field('cohort.slot').disabled).toBe(true)
  await act(async () => finish(run))
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-detail-close')!.click())
  expect(field('cohort.slot').disabled).toBe(false)
})

it('requires reloading the batch list after an uncertain create, without replaying it', async () => {
  const { render, load, click, button, panel, type } = harness()
  load.mockResolvedValueOnce({ batches: [] }).mockRejectedValueOnce(new Error('private'))
  await render()
  await click('cohort.title')
  expect(panel().textContent).toContain(en['cohort.empty'])
  await click('cohort.new')
  await type('cohort.code', 'B01')
  await click('cohort.lock')
  await click('cohort.create')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'create', code: 'B01', days: 30 })
  expect(panel().querySelector('[role=alert]')?.textContent).toBe(en['cohort.createError'])
  expect(button('cohort.new')).toBeUndefined()
  await click('cohort.refresh')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'list' })
  expect(panel().textContent).toContain('B01')
  expect(load).toHaveBeenCalledTimes(3)
})

it('edits a paired record, distinguishes blank from zero and validates every field', async () => {
  const { render, load, select, click, type, field, panel, button } = harness()
  await render()
  await select()
  expect(panel().textContent).toContain(en['pilot.compare'])
  await click('cohort.add')
  expect(panel().textContent).not.toContain(en['pilot.compare'])
  expect(panel().textContent).toContain(en['cohort.savedOnly'])
  expect(field('cohort.slot').disabled).toBe(true)
  expect(field('cohort.select').disabled).toBe(true)
  expect(panel().textContent).not.toContain(en['cohort.quality.clean'])
  await type('cohort.outcome', 'verified')
  expect(button('cohort.save')!.disabled).toBe(true)
  await type('cohort.first', 'none')
  expect(panel().textContent).toContain(en['cohort.firstRule'])
  await type('cohort.first', 'rejected')
  await type('cohort.quality', 'affected')
  expect(button('cohort.save')!.disabled).toBe(true)
  await act(async () => panel().querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  for (const [key, invalid, valid] of [
    ['cohort.seconds', ['1.1', '-1', '31536001'], '31536000'], ['cohort.modelUsd', ['1e3', '1000001', '0.0000001'], '0.000001'],
    ['cohort.repairSeconds', [' ', '-1'], ''], ['cohort.repairUsd', ['1000000.000001', '-1'], '0'],
  ] as const) {
    for (const value of invalid) {
      await type(key, value)
      expect(field(key).getAttribute('aria-invalid')).toBe('true')
      expect(button('cohort.save')!.disabled).toBe(true)
    }
    await type(key, valid)
    expect(button('cohort.save')!.disabled).toBe(false)
  }
  const data: ControlData = { ...emptyControl(), outcome: 'verified', first: 'rejected', quality: 'affected', seconds: 31536000, modelUsd: 0.000001, repairUsd: 0 }
  load.mockResolvedValueOnce(result(data, 3))
  await click('cohort.save')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'record', code: 'B01', revision: 2, slot: 1, data })
  expect(panel().textContent).toContain('Control saved in slot #1')
  expect(panel().textContent).toContain(en['pilot.compare'])
  await click('cohort.edit')
  expect(field('cohort.modelUsd').value).toBe('0.000001')
  expect(field('cohort.repairUsd').value).toBe('0')
  expect(field('cohort.repairSeconds').value).toBe('')
  await type('cohort.quality', 'clean')
  expect(panel().textContent).toContain(en['cohort.noRepair'])
  expect(button('cohort.save')!.disabled).toBe(true)
  await act(async () => panel().querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  await click('cohort.save')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'record', code: 'B01', revision: 3, slot: 1, data: { ...data, quality: 'clean', repairUsd: null } })
})

it('does not send repair fields or past review outcomes for a task that is no longer applied', async () => {
  const { render, load, select, click, type, panel } = harness()
  await render()
  await select()
  await type('cohort.slot', '2')
  await click('cohort.add')
  await type('cohort.outcome', 'applied')
  await type('cohort.quality', 'affected')
  await type('cohort.repairUsd', '125.10')
  await type('cohort.outcome', 'notApplied')
  expect(panel().querySelector('input[type=checkbox]')).toBeNull()
  await click('cohort.save')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'record', code: 'B01', revision: 2, slot: 2,
    data: { ...emptyControl(), outcome: 'notApplied' } })
})

it('clears only the chosen record with separate confirmation, rejecting duplicate clicks', async () => {
  const { render, load, select, click, button, panel } = harness(zh)
  load.mockResolvedValueOnce({ batches: [batch] }).mockResolvedValueOnce(result(emptyControl()))
  await render()
  await select()
  await click('cohort.remove')
  expect(panel().textContent).toContain('B01 槽位 #1')
  expect(panel().textContent).not.toContain(zh['pilot.compare'])
  expect(panel().textContent).toContain(zh['cohort.savedOnly'])
  await click('cohort.cancel')
  expect(panel().textContent).toContain(zh['pilot.compare'])
  expect(load).toHaveBeenCalledTimes(2)
  await click('cohort.remove')
  const confirm = button('cohort.removeNow')!
  await act(async () => { confirm.click(); confirm.click() })
  expect(load).toHaveBeenCalledTimes(3)
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'record', code: 'B01', revision: 2, slot: 1, data: null })
  expect(button('cohort.add')).toBeDefined()
  expect(panel().textContent).toContain('已撤销槽位 #1')
})

it('invalidates fixed results and removes stale amounts when a member is deleted', async () => {
  const { render, select, load, panel, type, view } = harness()
  const before = result()
  before.report!.slots[1] = { ...second, runId: run.id, missing: false }
  Object.assign(before.report!.helios, { runs: 2, samples: 2, meteredRuns: 2, verifiedApplied: 1, applied: 1,
    effort: { ...emptyPilotEffort(), seconds: 3600, confirmedSamples: 2 },
    usage: { ...emptyUsage(), estimatedUsd: 1, attempts: 2, measured: 2, priced: 2 } })
  load.mockResolvedValueOnce({ batches: [batch] }).mockResolvedValueOnce(before)
  await render()
  await select()
  await type('pilot.hourly', '60')
  const table = () => panel().querySelector('table')!
  expect(table().textContent).toContain('61')
  await view('center.filters.all')
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-card-delete')!.click())
  await act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${en['center.confirm.deleteTitle']}"] button`)!.click())
  expect(load).toHaveBeenCalledTimes(2)
  await view('center.eval.title')
  expect(load).toHaveBeenCalledTimes(3)
  expect(table().textContent).not.toContain('61')
  expect(panel().textContent).toContain('1 sample missing')
})

it('exports aggregate-only files, clears rate consent on collapse and offers a CLI fallback', async () => {
  const { render, select, panel, type, field } = harness()
  await render()
  await select()
  vi.useFakeTimers()
  const details = panel().querySelector('details')!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  const urls = vi.fn(() => 'blob:pilot')
  const blobs: Blob[] = []
  const revoke = vi.fn()
  vi.stubGlobal('URL', { createObjectURL: (blob: Blob) => { blobs.push(blob); return urls() }, revokeObjectURL: revoke })
  const files: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { files.push(this.download) })
  const download = (ext: string) => act(async () => [...details.querySelectorAll('button')].find(b => b.textContent?.includes(ext))!.click())
  await type('pilot.hourly', '23.45')
  await download('Markdown')
  await act(async () => field('pilot.exportRate').click())
  await download('CSV')
  expect(files).toEqual(['helios-B01-2026-12-01-r2.md', 'helios-B01-2026-12-01-r2.csv'])
  await act(async () => { details.open = false; details.dispatchEvent(new Event('toggle')); vi.advanceTimersByTime(2000) })
  expect(revoke).toHaveBeenCalledTimes(2)
  expect(field('pilot.hourly').value).toBe('')
  vi.useRealTimers()
  const text = (blob: Blob) => new Promise<string>(resolve => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(blob)
  })
  expect(await text(blobs[0]!)).not.toContain('23.45')
  expect(await text(blobs[1]!)).toContain('23.45')
  expect(await text(blobs[1]!)).not.toContain(run.id)
  await type('pilot.hourly', '23.45')
  expect((field('pilot.exportRate') as HTMLInputElement).checked).toBe(false)
  urls.mockImplementationOnce(() => { throw new Error('unsupported') })
  await download('CSV')
  expect(details.querySelector('[role=alert]')?.textContent).toContain('/helios cohort B01')
})

it('invalidates the report after effort or quality writes while preserving an unfinished draft', async () => {
  const { version, load, select, click, type, field, button, panel } = harness()
  await version(0)
  await version(1)
  expect(load).not.toHaveBeenCalled()
  await select()
  await click('cohort.add')
  await type('cohort.modelUsd', '0.13')
  await version(2)
  expect(load).toHaveBeenCalledTimes(3)
  expect(field('cohort.modelUsd').value).toBe('0.13')
  load.mockResolvedValueOnce(result({ ...emptyControl(), seconds: 42 }, 3))
  await version(3)
  expect(panel().textContent).toContain(en['cohort.changed'])
  expect(button('cohort.save')).toBeUndefined()
  expect(field('cohort.modelUsd').value).toBe('0.13')
  await click('cohort.reuse')
  await click('cohort.save')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'record', code: 'B01', revision: 3, slot: 1, data: { ...emptyControl(), modelUsd: 0.13 } })
})

it('blocks blind retry on a failed write and retains the draft for comparison', async () => {
  const { render, load, select, click, type, field, button, panel } = harness()
  await render()
  await select()
  await click('cohort.add')
  await type('cohort.seconds', '370')
  load.mockRejectedValueOnce(new Error('private'))
  await click('cohort.save')
  expect(panel().querySelector('[role=alert]')?.textContent).toBe(en['cohort.writeError'])
  expect(button('cohort.save')).toBeUndefined()
  await click('cohort.refresh')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'show', code: 'B01' })
  expect(button('cohort.save')).toBeUndefined()
  expect(field('cohort.seconds').value).toBe('370')
  await click('cohort.cancel')
  expect(load).toHaveBeenCalledTimes(4)
})

it('recognizes a committed write after a lost response without a second save', async () => {
  const { render, load, select, click, type, panel, button } = harness()
  await render()
  await select()
  await click('cohort.add')
  await type('cohort.seconds', '180')
  load.mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce(result({ ...emptyControl(), seconds: 180 }, 3))
  await click('cohort.save')
  await click('cohort.refresh')
  expect(panel().textContent).toContain('Control saved in slot #1')
  expect(button('cohort.reuse')).toBeUndefined()
  await click('cohort.edit')
  expect(button('cohort.save')!.disabled).toBe(true)
  expect(load.mock.calls.filter(([, query]) => query.action === 'record')).toHaveLength(1)
})

it('allows returning to all cohorts after a persistent read error', async () => {
  const { render, load, select, click, panel } = harness()
  await render()
  load.mockResolvedValueOnce({ batches: [batch] }).mockRejectedValueOnce(new Error('private'))
  await select()
  expect(panel().textContent).toContain(en['cohort.readError'])
  await click('cohort.backToList')
  expect(load).toHaveBeenLastCalledWith('viewer', { action: 'list' })
  expect(panel().textContent).toContain('B01')
})

it('rejects a mismatched response and abandons late reads on session changes', async () => {
  const { render, load, select, click, panel } = harness()
  await render()
  load.mockResolvedValueOnce({ batches: [batch] }).mockResolvedValueOnce({ batches: [batch] })
  await select()
  expect(panel().textContent).toContain(en['cohort.readError'])
  let finish!: (data: CohortResult) => void
  load.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await click('cohort.refresh')
  await render('other')
  await click('cohort.title')
  expect(load).toHaveBeenLastCalledWith('other', { action: 'list' })
  await act(async () => finish(result(emptyControl())))
  expect(panel().textContent).not.toContain(run.id)
})
