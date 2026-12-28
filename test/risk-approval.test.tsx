// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ActivityPage } from '../src/activity.js'
import type { RunSnapshot } from '../src/domain.js'
import { RunActivity } from '../src/client/activity.js'
import { DeliveryOverview } from '../src/client/delivery-overview.js'
import { HeliosRunCardContent } from '../src/client/run-card.js'
import { getActiveLocale, setActiveLocale, type HeliosTranslate } from '../src/client/copy.js'
import { en, zh, type HeliosKey } from '../src/client/locales/index.js'
import { makeExecution, makeRun } from './helpers.js'

const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
  (getActiveLocale() === 'zh' ? zh : en)[key].replace(/\{([^}]+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
let root: Root
let container: HTMLElement
let locale: string
const execute = vi.fn(async () => {})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  locale = getActiveLocale()
  setActiveLocale('en')
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  execute.mockClear()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  setActiveLocale(locale)
  vi.unstubAllGlobals()
})

function waiting() {
  const run = makeRun({ status: 'waiting_approval', currentStage: 'testing', approvalToken: 'token', risk: { level: 'L4', reasons: ['access', 'money'] } })
  run.stages.testing = { status: 'waiting_approval', visits: 2, history: [1, 2].map(attempt => makeExecution(attempt, { output: {
    outcome: 'passed', summary: 'done', artifact: 'ok', findings: [], repositoryPaths: [], acceptanceCriteria: [],
    checks: run.risk!.reasons.map(key => ({ name: `[risk:${key}] case`, status: 'passed', command: 'test', verification: { tool: 'shell', callId: `call-${key}` } })),
  } })) }
  return run
}

const render = async (run: RunSnapshot, initialFeedback = '') => act(async () => root.render(<HeliosRunCardContent {...{ run, t, execute, initialFeedback }} />))
const boxes = () => [...container.querySelectorAll<HTMLInputElement>('fieldset input[type=checkbox]')]
const button = (key: HeliosKey) => [...container.querySelectorAll('button')].find(item => item.textContent === t(key))!
const stage = (key: HeliosKey) => [...container.querySelectorAll('.helios-stage')].find(item => item.textContent?.includes(t(key)))! as HTMLElement
const click = (item: HTMLElement) => act(async () => item.click())
const approve = () => button('card.approve.complete')

it('requires every L4 risk and sends the Host order, not the checkbox order', async () => {
  const run = waiting()
  await render(run, '  verified  ')
  expect(container.querySelector('fieldset')?.textContent).toContain(en['card.riskConfirm.access'])
  expect(container.querySelector('fieldset')?.textContent).toContain(en['card.riskConfirm.money'])
  expect(approve().disabled).toBe(true)
  expect(container.querySelector('details[open] .helios-check-list')).toBeNull()
  await click(button('card.acceptance'))
  expect(container.querySelector('details[open] .helios-check-list')?.textContent).toContain('call-access')
  await click(button('card.workspace.decision'))
  await click(boxes()[1]!)
  await click(button('card.code'))
  await click(stage('stage.development'))
  await click(button('card.output.backToCurrent'))
  expect(boxes()[1]?.checked).toBe(true)
  await click(button('card.riskConfirm.goto'))
  expect(document.activeElement).toBe(boxes()[0])
  await click(approve())
  expect(execute).not.toHaveBeenCalled()
  await click(boxes()[0]!)
  expect(approve().disabled).toBe(false)
  await click(boxes()[1]!)
  expect(approve().disabled).toBe(true)
  await click(boxes()[1]!)
  await click(approve())
  expect(execute).toHaveBeenCalledWith(run.sessionId, `/helios approve --run ${run.id} --ack-risk access,money --confirm token verified`)
})

it('allows rejection without acknowledgements and keeps ordinary approval commands unchanged', async () => {
  const run = waiting()
  await render(run, 'Needs rollback coverage')
  await click(button('card.action.rejectRework'))
  expect(execute).toHaveBeenCalledWith(run.sessionId, `/helios reject --run ${run.id} --confirm token Needs rollback coverage`)
  await render({ ...run, risk: { level: 'L2', reasons: ['local'] } })
  expect(boxes()).toHaveLength(0)
  await click(approve())
  expect(execute).toHaveBeenLastCalledWith(run.sessionId, `/helios approve --run ${run.id} --confirm token`)
})

it('keeps progress on refresh but never carries it to history, a new basis, a different risk set or run', async () => {
  const run = waiting()
  await render(run)
  await click(boxes()[0]!)
  await render(structuredClone(run))
  expect(boxes()[0]?.checked).toBe(true)
  await click(button('card.acceptance'))
  const select = container.querySelector<HTMLSelectElement>(`select[aria-label="${t('card.output.selectAttempt')}"]`)!
  await act(async () => { select.value = '1'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(approve()).toBeUndefined()
  expect(boxes()).toHaveLength(0)
  await click(button('card.output.backToLatest'))
  expect(boxes()[0]?.checked).toBe(false)
  await click(boxes()[0]!)
  const updated = { ...run, approvalToken: 'new' }
  await render(updated)
  expect(approve()).toBeUndefined()
  await click(button('card.output.backToLatest'))
  expect(boxes()[0]?.checked).toBe(false)
  await click(boxes()[0]!)
  const changed = { ...updated, risk: { level: 'L4' as const, reasons: ['access'] } }
  await render(changed)
  expect(approve().disabled).toBe(true)
  await click(boxes()[0]!)
  await render({ ...changed, id: '00000000-0000-4000-8000-000000000012' })
  expect(approve().disabled).toBe(true)
  expect(execute).not.toHaveBeenCalled()
})

it('removes even an in-flight skip prompt when paused testing becomes L4', async () => {
  const run = waiting()
  run.status = 'paused'
  run.stages.testing = { status: 'pending', visits: 1, history: [makeExecution(1, { status: 'failed' })] }
  await render({ ...run, risk: { level: 'L3', reasons: ['contract'] } })
  await click(button('card.action.skipTesting'))
  expect(button('recovery.skip.confirm')).toBeDefined()
  await render(run)
  expect(button('recovery.skip.confirm')).toBeUndefined()
  expect(button('card.action.skipTesting')).toBeUndefined()
  expect(container.textContent).toContain(en['recovery.skip.unavailable'])
})

it('requires confirmation even if the last enabled stage is review, without declaring a test pass', async () => {
  setActiveLocale('zh')
  const run = waiting()
  run.currentStage = 'review'
  run.workflow.stages.testing!.enabled = false
  run.stages.testing = { status: 'pending', visits: 0, history: [] }
  run.stages.review = { status: 'waiting_approval', visits: 1, history: [makeExecution(1, { output: {
    outcome: 'approved', summary: 'ok', artifact: 'ok', findings: [], repositoryPaths: [], checks: [], acceptanceCriteria: [],
  } })] }
  run.risk = { level: 'L4', reasons: ['sensitive', 'migration'] }
  await render(run)
  expect(container.textContent).toContain(zh['card.riskConfirm.noPass'])
  expect(container.textContent).toContain(zh['card.riskConfirm.sensitive'])
  expect(container.textContent).toContain(zh['card.riskConfirm.migration'])
  expect(approve().disabled).toBe(true)
})

it('distinguishes higher compatibility work from evidence gaps, without waiving required checks', async () => {
  const run = makeRun()
  const show = (risk: RunSnapshot['risk']) => act(async () => root.render(<DeliveryOverview run={{ ...run, risk }} t={t} compact={false} />))
  await show({ level: 'L1', reasons: ['presentation'] })
  expect(container.textContent).toContain(en['card.riskPolicy.L1'])
  expect(container.textContent).toContain(en['card.riskPolicy.required'])
  await show({ level: 'L2', reasons: ['local'] })
  expect(container.textContent).toContain(en['card.riskPolicy.L2'])
  await show({ level: 'L3', reasons: ['incomplete'] })
  expect(container.textContent).toContain(en['card.riskPolicy.incomplete'])
  expect(container.textContent).not.toContain(en['card.riskPolicy.L3'])
  await show({ level: 'L3', reasons: ['contract', 'incomplete'] })
  expect(container.textContent).toContain(en['card.riskPolicy.incomplete'])
  expect(container.textContent).toContain(en['card.riskPolicy.L3'])
})

it('shows the policy captured at execution and recorded human confirmations, not a later estimate', async () => {
  const run = waiting()
  const stage = { stage: 'testing', at: run.updatedAt, attempt: 2, revisions: [], outcome: 'passed' }
  const page: ActivityPage = {
    runId: run.id, metrics: { decisions: 1, reworkRequests: 0, firstAcceptance: 'approved', executionMs: null, approvalWaitMs: null, stages: [] },
    entries: [
      { seq: 2, fact: { ...stage, kind: 'decision', action: 'approved', target: '@complete', riskAcknowledgements: ['access', 'money'] } },
      { seq: 1, fact: { ...stage, kind: 'execution', startedAt: run.createdAt, status: 'completed', risk: { level: 'L3', reasons: ['repositories'] } } },
    ],
  }
  await act(async () => root.render(<RunActivity runId={run.id} updatedAt={run.updatedAt} load={async () => page} t={t} />))
  await act(async () => {
    for (const details of container.querySelectorAll('details')) {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    }
  })
  expect(container.textContent).toContain('Policy at execution · L3')
  expect(container.textContent).toContain(en['card.riskPolicy.L3'])
  expect(container.textContent).toContain(en['activity.riskConfirmed'])
  expect(container.textContent).toContain('Access control or authentication')
  expect(container.textContent).toContain('Monetary amounts or payments')
  expect(boxes()).toHaveLength(0)
})
