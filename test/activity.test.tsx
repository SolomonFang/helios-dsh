// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ActivityEntry, ActivityLoader, ActivityPage } from '../src/activity.js'
import { RunActivity } from '../src/client/activity.js'
import { addUsage, emptyUsage } from '../src/usage.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { en, zh, type HeliosKey } from '../src/client/locales/index.js'

const at = '2026-12-23T04:00:01.000Z'
const startedAt = '2026-12-23T04:00:00.000Z'
const stage = { at, stage: 'testing', attempt: 2 }
const revisions = [{ repository: '/backend', revision: 'abc123' }, { repository: '/frontend', revision: 'def456' }]
const page = (ids: number[], before?: number): ActivityPage => ({
  runId: 'A', before,
  metrics: { executionMs: null, approvalWaitMs: null, decisions: 0, reworkRequests: 0, firstAcceptance: 'unknown', stages: [] },
  entries: ids.map(seq => ({ seq, fact: { ...stage, kind: 'approval_requested', final: false } })),
})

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

async function show(load: ActivityLoader, updatedAt = at, runId = 'A', dictionary: Record<HeliosKey, string> = en) {
  const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
    dictionary[key].replace(/\{([^}]+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
  await act(async () => root.render(<RunActivity {...{ runId, updatedAt, load, t }} />))
}

const button = (text: string) => [...container.querySelectorAll('button')].find(item => item.textContent === text)
const click = (text: string) => act(async () => button(text)!.click())
const ids = () => [...container.querySelectorAll('li time')].map(time => Number(time.textContent?.match(/^#(\d+)/)?.[1]))
function pending() {
  let resolve!: (page: ActivityPage) => void
  let reject!: (error: Error) => void
  const promise = new Promise<ActivityPage>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

it('displays aggregate timing, not active human time or a verdict inferred from execution status', async () => {
  const facts: ActivityEntry['fact'][] = [
    { kind: 'delivery', at, state: 'applied', revisions },
    { kind: 'delivery', at, state: 'discarded', revisions: [] },
    { kind: 'accept_rebase', at, repository: '/backend', head: 'new' },
    { kind: 'rebase', at, repository: '/backend', fromHead: 'old', toHead: 'new', requiresChecks: true, contentChanged: true },
    { kind: 'baseline', at, sourcePath: '/frontend', requested: 'release', branch: 'stable', head: 'pinned' },
    { kind: 'approval_interrupted', ...stage },
    { kind: 'approval_requested', ...stage, final: true },
    { kind: 'decision', ...stage, action: 'rejected', target: 'development', outcome: 'passed', feedback: 'Fix issue', approvalBasis: 'basis', revisions },
    { kind: 'execution', ...stage, status: 'completed', startedAt, endedAt: at, outcome: 'failed', summary: 'Not ready', outputHash: 'artifact', revisions,
      checks: [{ name: 'smoke', status: 'failed', repository: '/backend', verification: { tool: 'shell', callId: 'call01', outputHash: 'check01' } }],
      criteria: [{ id: 'AC1', status: 'unmet', references: [{ kind: 'test', repository: '/backend', reference: 'spec.ts:33' }] }],
    },
    { kind: 'execution', ...stage, status: 'failed', startedAt, error: 'timeout', revisions: [] },
  ]
  const load = vi.fn<ActivityLoader>().mockResolvedValue({
    runId: 'A', entries: facts.map((fact, index) => ({ seq: facts.length - index, fact })),
    metrics: {
      executionMs: 62000, approvalWaitMs: 180000, decisions: 12, reworkRequests: 4, firstAcceptance: 'rejected', waitingSince: at,
      stages: [{ stage: 'custom', attempts: 2, executionMs: 520 }],
    },
  })
  await show(load, at, 'A', zh)
  expect(container.querySelector('section')?.getAttribute('aria-label')).toBe('运行指标与证据')
  expect([...container.querySelectorAll('dd')].map(item => item.textContent)).toEqual(['1 分 2 秒', '3 分 0 秒', '12', '4', '已驳回'])
  expect(container.textContent).toContain('custom · 2 次执行 · 520 毫秒')
  expect(container.textContent).toContain('不代表人工实际操作时间')
  expect(container.querySelector('time')?.dateTime).toBe(at)
  const items = container.querySelectorAll('li')
  expect(items[8]?.querySelector('summary')?.textContent).toContain('执行完成 · 结论：未通过 · 1 秒')
  expect(items[9]?.textContent).toContain('执行失败 · —')
  expect(container.textContent).not.toContain('spec.ts:33')
  await act(async () => {
    for (const details of container.querySelectorAll('details')) {
      details.querySelector('summary')!.click()
      details.dispatchEvent(new Event('toggle'))
    }
  })
  expect(items[8]?.querySelector('details')?.open).toBe(true)
  for (const text of ['/backend · abc123', '/frontend · def456', 'AC1', 'spec.ts:33', 'shell · call01', 'check01', 'artifact']) {
    expect(items[8]?.textContent).toContain(text)
  }
  for (const text of ['已应用', '已丢弃', '不代表测试通过', 'old → new', '需重新检查', 'release → stable', '审批中断', '发起最终验收', 'Fix issue', 'basis']) {
    expect(container.textContent).toContain(text)
  }
})

it('ranks stages by measured tokens without reordering execution history, with separate coverage and sub-cent pricing', async () => {
  const first = { ...emptyUsage(), activations: 1, attempts: 2, measured: 1, priced: 1, inputTokens: 1, totalTokens: 1, estimatedUsd: 1e-8 }
  const second = { ...emptyUsage(), activations: 1, attempts: 1, measured: 1, totalTokens: 1200,
    inputTokens: 710, outputTokens: 250, cacheReadTokens: 170, cacheWriteTokens: 20, unclassifiedTokens: 50 }
  const missing = { ...emptyUsage(), activations: 1, unobserved: 1, missingExecutions: 1 }
  const usage = emptyUsage()
  for (const row of [first, second, missing]) addUsage(usage, row)
  const current = page([])
  current.metrics.usage = usage
  current.metrics.stages = [
    { stage: 'custom', agent: 'architect', attempts: 1, executionMs: 700, usage: first },
    { stage: 'review', attempts: 2, executionMs: null, usage: missing },
    { stage: 'development', agent: 'developer', attempts: 1, executionMs: 900, usage: second },
  ]
  current.entries = [{ seq: 1, fact: { ...stage, kind: 'execution', status: 'failed', startedAt, endedAt: at,
    revisions: [], agent: 'architect', usage: first } }]
  await show(async () => current, at, 'A', zh)
  const totals = container.querySelector<HTMLDetailsElement>('section > details')!
  expect(totals.open).toBe(false)
  const text = totals.querySelector('summary')!.textContent
  expect(text).toContain('实测 Token 1,201（2/3 次调用）')
  expect(text).toContain('估价 < $0.000001（1/3 次调用）')
  expect(text).toContain('覆盖不完整')
  await act(async () => totals.querySelector('summary')!.click())
  const stages = [...totals.querySelectorAll(':scope details summary')].map(el => el.textContent)
  expect(stages[0]).toContain('developer')
  expect(stages[0]).toContain('估价 —（0/1 次调用）')
  expect(stages[1]).toContain('custom (architect)')
  expect(stages[2]).toContain(zh['activity.usage.unknown'])
  expect(current.metrics.stages[0]?.stage).toBe('custom')
  for (const expected of ['未缓存输入 711', '缓存读取 170', '缓存写入 20', '未分类输入 50', '输出 250',
    '1 次子 Agent 启动后无调用记录', '1 次阶段执行缺少用量记录', '不含主 Agent 和冲突修复', '不是实际账单']) {
    expect(totals.textContent).toContain(expected)
  }
  const event = container.querySelector('li details')!
  await act(async () => {
    event.querySelector('summary')!.click()
    event.dispatchEvent(new Event('toggle'))
  })
  expect(event.textContent).toContain('执行 Agent：architect')
  expect(event.textContent).toContain('实测 Token 1（1/2 次调用）')
})

it('separates a missing reading, a recorded zero, and no usage activity', async () => {
  const current = page([])
  const load = async () => current
  current.metrics.usage = { ...emptyUsage(), activations: 1, attempts: 1 }
  await show(load)
  expect(container.textContent).toContain('Measured tokens: — (0/1 calls)')
  expect(container.textContent).toContain('Estimated: — (0/1 calls)')
  expect(container.textContent).not.toContain('Uncached input')
  current.metrics.usage = { ...current.metrics.usage, measured: 1, priced: 1 }
  await show(load, 'zero')
  expect(container.textContent).toContain('Measured tokens: 0 (1/1 calls)')
  expect(container.textContent).toContain('Estimated: $0.00 (1/1 calls)')
  expect(container.textContent).not.toContain(en['activity.usage.partial'])
  current.metrics.usage = emptyUsage()
  await show(load, 'inactive')
  expect(container.textContent).not.toContain(en['activity.usage.title'])
})

it('keeps earlier pages across refresh, fills gaps, and deduplicates overlapping entries', async () => {
  const load = vi.fn<ActivityLoader>()
    .mockResolvedValueOnce(page([5, 4], 4))
    .mockResolvedValueOnce(page([3, 2], 2))
    .mockResolvedValueOnce(page([11, 9], 9))
    .mockResolvedValueOnce(page([7, 5], 5))
    .mockResolvedValueOnce(page([1]))
    .mockResolvedValueOnce(page([12, 11], 11))
  await show(load)
  await click('Load older records')
  await show(load, 'update')
  expect(ids()).toEqual([11, 9, 7, 5, 4, 3, 2])
  await click('Load older records')
  await click('Refresh activity')
  expect(ids()).toEqual([12, 11, 9, 7, 5, 4, 3, 2, 1])
  expect(button('Load older records')).toBeUndefined()
  expect(load.mock.calls).toEqual([['A'], ['A', 4], ['A'], ['A', 9], ['A', 2], ['A']])
})

it('does not replace fresh metrics when an older page returns late', async () => {
  const earlier = pending()
  const fresh = page([6, 5], 5)
  fresh.metrics.firstAcceptance = 'approved'
  const load = vi.fn<ActivityLoader>().mockResolvedValueOnce(page([5, 4], 4)).mockReturnValueOnce(earlier.promise).mockResolvedValueOnce(fresh)
  await show(load)
  await click('Load older records')
  expect(button('Load older records')?.disabled).toBe(true)
  await show(load, 'next')
  await act(async () => earlier.resolve(page([3, 2])))
  expect(ids()).toEqual([6, 5, 4, 3, 2])
  expect(container.querySelector('dd')?.textContent).toBe('—')
  expect(container.querySelector('dl')?.textContent).toContain('Approved')
})

it('ignores superseded requests and clears history immediately on run switch', async () => {
  const stale = pending()
  const newer = pending()
  const other = pending()
  const load = vi.fn<ActivityLoader>().mockReturnValueOnce(stale.promise).mockResolvedValueOnce(page([5])).mockReturnValueOnce(newer.promise).mockReturnValueOnce(other.promise)
  await show(load)
  expect(container.querySelector('progress')).not.toBeNull()
  await show(load, 'next')
  await act(async () => stale.resolve(page([4])))
  expect(ids()).toEqual([5])
  await click('Refresh activity')
  await show(load, 'next', 'B')
  expect(ids()).toEqual([])
  await act(async () => other.resolve({ ...page([7]), runId: 'B' }))
  await act(async () => newer.reject(new Error('stale')))
  expect(ids()).toEqual([7])
  expect(container.querySelector('[role=alert]')).toBeNull()
})

it('retries the failed operation, retaining loaded records and rejecting a stuck cursor', async () => {
  const load = vi.fn<ActivityLoader>().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(page([]))
    .mockResolvedValueOnce(page([8], 8)).mockResolvedValueOnce(page([8], 8)).mockResolvedValueOnce(page([3]))
    .mockRejectedValueOnce(new Error()).mockResolvedValueOnce(page([9, 8], 8))
  await show(load)
  expect(container.querySelector('[role=alert]')?.textContent).toBe(en['activity.loadFailed'])
  await click('Retry')
  expect(container.querySelector('[role=status]')?.textContent).toBe(en['activity.empty'])
  await click('Refresh activity')
  await click('Load older records')
  expect(container.querySelector('[role=alert]')?.textContent).toBe(en['activity.earlierFailed'])
  await click('Retry · Load older records')
  expect(load).toHaveBeenLastCalledWith('A', 8)
  await click('Refresh activity')
  expect(container.querySelector('[role=alert]')?.textContent).toBe(en['activity.refreshFailed'])
  expect(ids()).toEqual([8, 3])
  await click('Retry')
  expect(ids()).toEqual([9, 8, 3])
})
