// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RunCenterStore, RunCenterView, type RunCenterDriver } from '../src/client/run-center.js'
import { en, zh, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { pilotReportSchema, type PilotReport, type PilotRow } from '../src/pilot.js'
import { runCenterItem } from '../src/format.js'
import { emptyUsage } from '../src/usage.js'
import { emptyPilotEffort } from '../src/effort.js'
import { emptyPilotQuality, emptyQualityData } from '../src/quality.js'
import { makeRun } from './helpers.js'

const empty: PilotRow = {
  risk: 'all', samples: 0, runs: 0, standalone: 0, applied: 0, verifiedApplied: 0, unratedApplied: 0,
  discarded: 0, failed: 0, cancelled: 0, completed: 0, open: 0,
  firstApproved: 0, firstRejected: 0, firstPending: 0, firstInterrupted: 0,
  decisions: 0, reworkRequests: 0, medianApplyMs: null, timed: 0,
}
const total: PilotRow = {
  ...empty, samples: 8, runs: 10, standalone: 1, applied: 3, verifiedApplied: 1, unratedApplied: 1,
  discarded: 1, failed: 1, cancelled: 1, completed: 1, open: 1,
  firstApproved: 2, firstRejected: 1, firstPending: 1, firstInterrupted: 1,
  decisions: 15, reworkRequests: 3, medianApplyMs: 63_000, timed: 2,
}
function report(days = 30, row = total): PilotReport {
  return pilotReportSchema.parse({
    days, from: '2026-11-01T00:00:00.000Z', asOf: '2026-12-01T00:00:00.000Z', total: row,
    byRisk: row.samples ? [{ ...row, risk: 'L4' }] : [],
  })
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

function center(language: 'en' | 'zh' = 'en') {
  const labels = language === 'en' ? en : zh
  const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
    labels[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
  const run = makeRun({ sessionId: 'original', status: 'completed', task: 'Separate listing' })
  const store = new RunCenterStore()
  const pilot = vi.fn<NonNullable<RunCenterDriver['pilot']>>(async (_, query) => report(query.days))
  const driver: RunCenterDriver = {
    pilot, execute: vi.fn(), inspect: vi.fn(async () => run), attentionCount: async () => 0,
    query: async () => ({ runs: [{ ...runCenterItem(run), workspace: '/work' }] }),
  }
  const render = (sessionId = 'viewer') => act(async () => root.render(<RunCenterView {...{ sessionId, driver, store, t }} />))
  const panel = () => container.querySelector<HTMLElement>(`section[aria-label="${t('pilot.title')}"]`)!
  const view = (key: HeliosKey) => act(async () => [...container.querySelectorAll<HTMLButtonElement>('.helios-run-center-scope button')].find(button => button.textContent === t(key))!.click())
  const click = async (key: HeliosKey) => {
    if (key === 'pilot.title') {
      if (!container.querySelector('.helios-evaluation-tools')) await view('center.eval.title')
      await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${t(key)}"]`)!.click())
    } else await act(async () => [...panel().querySelectorAll('button')].find(button => button.textContent === t(key))!.click())
  }
  const select = (value: string, key?: HeliosKey) => act(async () => {
    const input = key ? container.querySelector<HTMLSelectElement>(`select[aria-label="${t(key)}"]`)! : panel().querySelector('select')!
    input.value = value
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  return { pilot, driver, render, panel, click, select, view }
}

it('loads only on demand and uses all first submissions, not decisions or runs, as denominator', async () => {
  const { render, pilot, click, panel, driver, view } = center()
  await render()
  expect(pilot).not.toHaveBeenCalled()
  await click('pilot.title')
  expect(pilot).toHaveBeenCalledWith('viewer', { days: 30 })
  const metrics = Object.fromEntries([...panel().querySelector('dl')!.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling?.textContent]))
  expect(metrics).toMatchObject({
    [en['pilot.samples']]: '8', [en['pilot.runs']]: '10', [en['pilot.applyRate']]: '37.5% (3/8)',
    [en['pilot.verifiedRate']]: '12.5% (1/8)', [en['pilot.firstRate']]: '40% (2/5)',
    [en['pilot.median']]: '1m 3s · 2 timed', [en['activity.decisions']]: '15', [en['activity.rework']]: '3',
  })
  expect(panel().textContent).toContain('Applied samples without an acceptance snapshot: 1')
  expect(panel().querySelector('summary')?.textContent).toContain('L4')
  expect(panel().textContent).toContain('missing IDs or workspace: 1')
  await view('center.filters.all')
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!.click())
  expect(driver.inspect).toHaveBeenCalled()
  expect(pilot).toHaveBeenCalledTimes(1)
})

it('shows usage for the full cohort and each risk group with observed call coverage, not sample counts', async () => {
  const { render, pilot, click, panel } = center()
  const usage = { ...emptyUsage(), activations: 2, attempts: 6, measured: 5, priced: 4, totalTokens: 1050,
    inputTokens: 1000, outputTokens: 50, estimatedUsd: 0.03125, missingExecutions: 3 }
  const group = { ...empty, samples: 1, runs: 1, failed: 1 }
  pilot.mockResolvedValueOnce(pilotReportSchema.parse({ ...report(), total: { ...total, usage }, byRisk: [
    { ...group, risk: 'L4', usage: { ...emptyUsage(), missingExecutions: 3 } },
    { ...total, samples: 7, runs: 9, failed: 0, risk: 'L2', usage: { ...usage, missingExecutions: 0 } },
  ] }))
  await render()
  await click('pilot.title')
  const summaries = [...panel().querySelectorAll('summary')].map(el => el.textContent).filter(text => text?.includes('Model usage'))
  expect(summaries).toHaveLength(3)
  expect(summaries[0]).toContain('Measured tokens: 1,050 (5/6 calls)')
  expect(summaries[0]).toContain('Estimated: $0.03125 (4/6 calls)')
  expect(summaries[1]).toContain(en['activity.usage.unknown'])
  expect(summaries[1]).not.toContain('$0')
  expect(summaries[2]).toContain('Measured tokens: 1,050 (5/6 calls)')
  expect(panel().textContent).toContain(en['pilot.usage'])
  await click('pilot.refresh')
  expect(panel().textContent).not.toContain(en['activity.usage.title'])
})

it('separates partial human effort, unknown, and confirmed zero across risk groups', async () => {
  const { render, pilot, click, panel } = center('zh')
  const effort = emptyPilotEffort()
  const group = { ...empty, samples: 1, runs: 1 }
  pilot.mockResolvedValueOnce(pilotReportSchema.parse({ ...report(), total: { ...total,
    effort: { ...effort, recordedSamples: 2, confirmedSamples: 1, seconds: 91, activeTimers: 1, byCategory: { ...effort.byCategory, design: 91 } } },
    byRisk: [
      { ...group, risk: 'L4', effort },
      { ...group, risk: 'L2', verifiedApplied: 1, effort: { ...effort, recordedSamples: 1, confirmedSamples: 1, secondsPerVerifiedApply: 0 } },
      { ...group, risk: 'L1', verifiedApplied: 1, effort: { ...effort, recordedSamples: 1, confirmedSamples: 1, seconds: 91, secondsPerVerifiedApply: 91 } },
    ] }))
  await render()
  await click('pilot.title')
  const efforts = [...panel().querySelectorAll('summary')].filter(el => el.textContent?.startsWith('人工投入')).map(el => el.parentElement?.textContent)
  expect(efforts).toHaveLength(4)
  expect(efforts[0]).toContain('有记录样本 2/8 · 已确认完整 1/8 · 计时中 1 次')
  expect(efforts[0]).toContain('方案决策 · 1 分 31 秒')
  expect(efforts[0]).toContain('每次完整验收后应用的人工投入：—')
  expect(efforts[1]).toContain('人工投入 · —')
  expect(efforts[2]).toContain('每次完整验收后应用的人工投入：0 秒')
  expect(efforts[3]).toContain('每次完整验收后应用的人工投入：1 分 31 秒')
})

it('keeps known repair subtotals even when another application of the only sample is missing costs', async () => {
  const { render, pilot, click, panel } = center('zh')
  const quality = { ...emptyPilotQuality(), reviewed: 1, missingSeconds: 1, missingUsd: 1 }
  const row = { ...empty, runs: 2, samples: 1, applied: 1, quality }
  pilot.mockResolvedValueOnce({ ...report(30, row), byRisk: [{ ...row, risk: 'L1', quality: {
    ...quality, knownSeconds: 1, knownUsd: 1, repairSeconds: 600, repairUsd: 1,
  } }] })
  await render()
  await click('pilot.title')
  expect(panel().textContent).toContain('已知额外修复工时 —（1 个样本缺数据）· 模型费用 —')
  expect(panel().textContent).toContain('已知额外修复工时 10 分')
  expect(panel().textContent).toContain('模型费用 $1.00（1 个样本缺数据）')
})

it('does not reload inactive reports on writes and drops stale estimates on return', async () => {
  const { render, pilot, click, panel, driver, view } = center()
  const usage = { ...emptyUsage(), activations: 1, attempts: 1, measured: 1, priced: 1 }
  const effort = { ...emptyPilotEffort(), seconds: 3600, confirmedSamples: 1, recordedSamples: 1, secondsPerVerifiedApply: 3600 }
  const quality = { ...emptyPilotQuality(), reviewed: 1, cleanVerified: 1, knownSeconds: 1, knownUsd: 1 }
  const row = { ...empty, samples: 1, runs: 1, meteredRuns: 1, verifiedApplied: 1, applied: 1, usage, effort, quality }
  pilot.mockResolvedValueOnce(report(30, row)).mockResolvedValueOnce(report(30, { ...row, quality: { ...emptyPilotQuality(), due: 1 } }))
  driver.inspect = async () => makeRun({ sessionId: 'original', status: 'completed', deliveryState: 'applied' })
  driver.quality = async (_, query) => ({ runId: query.runId, revision: 1, data: emptyQualityData(),
    status: query.action === 'show' ? 'reviewed' : 'due', appliedAt: '2026-12-01T00:00:00Z', dueAt: '2026-12-08T00:00:00Z' })
  await render()
  await click('pilot.title')
  const change = (input: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await change(panel().querySelector('input')!, '60')
  expect(panel().textContent).toContain('$60.00 each')
  await view('center.filters.all')
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!.click())
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-pilot-records button')?.click())
  const section = container.querySelector<HTMLElement>(`section[aria-label="${en['quality.title']}"]`)!
  const review = (key: HeliosKey) => act(async () => [...section.querySelectorAll('button')].find(b => b.textContent === en[key])!.click())
  await review('quality.title')
  await review('quality.correct')
  await change(section.querySelector('input')!, '1')
  expect(pilot).toHaveBeenCalledTimes(1)
  await review('quality.reopen')
  expect(panel()).toBeNull()
  expect(pilot).toHaveBeenCalledTimes(1)
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-run-center-detail-close')!.click())
  await view('center.eval.title')
  expect(pilot).toHaveBeenCalledTimes(2)
  expect(panel().textContent).not.toContain('$60.00 each')
  expect(panel().textContent).toContain('Due 1')
})

it('charges follow-up costs once and excludes affected deliveries only from the denominator', async () => {
  const { render, pilot, click, panel } = center('zh')
  const usage = { ...emptyUsage(), activations: 3, attempts: 3, measured: 3, priced: 3, estimatedUsd: 1.5 }
  const effort = { ...emptyPilotEffort(), seconds: 1800, confirmedSamples: 3, recordedSamples: 3, secondsPerVerifiedApply: 900 }
  const quality = { ...emptyPilotQuality(), reviewed: 2, severe: 1, severeSamples: 1, lowRiskSevere: 1,
    cleanVerified: 1, affected: 1, knownSeconds: 2, knownUsd: 2, repairSeconds: 600, repairUsd: 0.5 }
  quality.byCause.design = 1
  const row = { ...empty, samples: 3, runs: 3, meteredRuns: 3, verifiedApplied: 2, applied: 2, failed: 1, usage, effort, quality }
  pilot.mockResolvedValueOnce({ ...report(30, row), byRisk: [
    { ...row, risk: 'L3', quality: { ...quality, missingUsd: 1 } },
    { ...row, risk: 'L2', quality: { ...quality, cleanVerified: 0 } },
    { ...row, risk: 'L1', quality: { ...quality, reviewed: 1, due: 1 } },
  ] })
  await render()
  await click('pilot.title')
  expect(panel().textContent).toContain('应用时 L1/L2 出现严重缺陷：1 个样本')
  expect(panel().textContent).toContain('方案设计 1')
  expect(panel().textContent).toContain('有缺陷 50% (1/2)')
  await act(async () => {
    const input = panel().querySelector('input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '60')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(panel().textContent).toContain('每个 $15.75')
  expect(panel().textContent).toContain('另计修复 $10.50，除以 1 个完整验收且无缺陷的交付，每个 $42.00')
  for (const key of ['pilot.missingRepair', 'pilot.noClean', 'pilot.incompleteReview'] as const) expect(panel().textContent).toContain(zh[key])
})

it('keeps hourly rates local and refuses costs for missing effort, unmetered runs or partial prices', async () => {
  const { render, pilot, click, panel, select } = center()
  const usage = { ...emptyUsage(), activations: 3, attempts: 3, measured: 3, priced: 3, estimatedUsd: 1.5 }
  const effort = { ...emptyPilotEffort(), seconds: 1800, confirmedSamples: 3, recordedSamples: 3, secondsPerVerifiedApply: 900 }
  const row = { ...empty, samples: 3, runs: 3, meteredRuns: 3, verifiedApplied: 2, applied: 2, failed: 1, usage, effort }
  pilot.mockResolvedValueOnce(report(30, row))
  await render()
  await click('pilot.title')
  const type = (value: string) => act(async () => {
    const input = panel().querySelector('input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await type('-5')
  expect(panel().textContent).toContain(en['pilot.badRate'])
  await type('60')
  expect(panel().textContent).toContain('Labor $30.00 + model $1.50, divided by 2 verified deliveries: $15.75 each')
  expect(pilot).toHaveBeenCalledTimes(1)
  pilot.mockResolvedValueOnce({ ...report(7, { ...row, meteredRuns: 2 }), byRisk: [
    { ...row, risk: 'L1', usage: { ...usage, priced: 2 } }, { ...row, risk: 'L2', effort: { ...effort, confirmedSamples: 1 } },
  ] })
  await select('7')
  expect(panel().querySelector('input')!.value).toBe('')
  await type('60')
  expect(panel().textContent).toContain(en['pilot.costLabor'])
  expect(panel().textContent).toContain(en['pilot.costUsage'])
  expect(panel().textContent).not.toContain('Labor $')
  expect(pilot).toHaveBeenLastCalledWith('viewer', { days: 7 })
})

it('discards stale results across day ranges and uses its own workspace selector', async () => {
  const { render, pilot, click, panel, select } = center()
  await render()
  await click('pilot.title')
  let finish!: (value: PilotReport) => void
  pilot.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await select('7')
  expect(panel().querySelector('progress')).not.toBeNull()
  expect(panel().querySelector('dl')).toBeNull()
  await select('90')
  await act(async () => finish(report(7, empty)))
  expect(panel().querySelector('dl')).not.toBeNull()
  expect(panel().textContent).not.toContain(en['pilot.empty'])
  expect(container.querySelector(`select[aria-label="${en['center.filters.status']}"]`)).toBeNull()
  expect(pilot).toHaveBeenCalledTimes(3)
  pilot.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await select('/work', 'center.eval.workspace')
  expect(pilot).toHaveBeenLastCalledWith('viewer', { days: 90, workspace: '/work' })
  expect(panel().querySelector('dl')).toBeNull()
  await select('', 'center.eval.workspace')
  await act(async () => finish(report(90, empty)))
  expect(panel().textContent).toContain('All workspaces')
  expect(panel().textContent).not.toContain(en['pilot.empty'])
  expect(panel().querySelector('dl')).not.toBeNull()
})

it('supports retry, empty data and manual refresh in Chinese without treating unknown rates as zero', async () => {
  const { render, pilot, click, panel } = center('zh')
  pilot.mockRejectedValueOnce(new Error('private error')).mockResolvedValueOnce(report(30, empty))
  await render()
  await click('pilot.title')
  expect(panel().querySelector('[role=alert]')?.textContent).toBe(zh['pilot.failed'])
  expect(panel().textContent).not.toContain('private error')
  await click('action.retry')
  expect(panel().textContent).toContain(zh['pilot.empty'])
  expect(panel().querySelector('dl')).toBeNull()
  const open = { ...empty, samples: 1, runs: 1, open: 1 }
  pilot.mockResolvedValueOnce({ ...report(30, open), byRisk: [{ ...open, risk: 'unknown' }] })
  await click('pilot.refresh')
  expect(panel().textContent).toContain('0% (0/1)')
  expect(panel().textContent).toContain('首次最终验收通过率—')
  expect(panel().textContent).toContain('— · 计时样本 0')
  expect(panel().textContent).toContain(zh['center.item.unrated'])
  expect(panel().textContent).toContain(zh['pilot.note'])
})

it('isolates old requests on close and session changes, and rejects a mismatched report', async () => {
  const { render, pilot, click, panel } = center()
  let finish!: (value: PilotReport) => void
  pilot.mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValueOnce(report(7))
  await render()
  await click('pilot.title')
  await click('pilot.title')
  await click('pilot.title')
  await act(async () => finish(report()))
  expect(panel().querySelector('[role=alert]')?.textContent).toBe(en['pilot.failed'])
  await click('action.retry')
  expect(panel().querySelector('dl')).not.toBeNull()
  await render('another')
  expect(panel()).toBeNull()
  expect(pilot).toHaveBeenCalledTimes(3)
  await click('pilot.title')
  expect(pilot).toHaveBeenLastCalledWith('another', { days: 30 })
})
