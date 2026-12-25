// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HeliosRunCardContent } from '../src/client/run-card.js'
import { en, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { makeExecution, makeRun } from './helpers.js'

const t = ((key: HeliosKey, params: Record<string, unknown> = {}) => en[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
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

function button(key: HeliosKey) {
  return [...container.querySelectorAll('button')].find(item => item.textContent?.includes(t(key)))!
}

it('locks every write entry while command readback is unconfirmed', async () => {
  const execute = vi.fn()
  const baseline = makeRun({ status: 'paused', baselineBlock: { id: '00000000-0000-4000-8000-000000000012', sourcePath: '/repo', requested: 'main', reason: 'missing', choices: [] } })
  await act(async () => root.render(createElement(HeliosRunCardContent, { run: baseline, refreshPending: true, execute, t })))
  expect(button('card.baseline.refresh').disabled).toBe(true)

  const isolation = makeRun({ status: 'paused', isolationBlockId: '00000000-0000-4000-8000-000000000013', isolationBlockedPaths: ['/repo'] })
  await act(async () => root.render(createElement(HeliosRunCardContent, { run: isolation, refreshPending: true, execute, t })))
  expect(button('card.isolation.retry').disabled).toBe(true)
  expect(button('card.isolation.allow').disabled).toBe(true)

  const approval = makeRun({ status: 'waiting_approval', currentStage: 'design', approvalToken: 'v1' })
  approval.workflow.stages.design!.approval = true
  approval.stages.design!.status = 'waiting_approval'
  approval.stages.design!.visits = 1
  approval.stages.design!.history = [makeExecution(1, { output: { outcome: 'completed', summary: 'design', artifact: 'design', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] } })]
  approval.clarifications = [{ id: 'CL-1', question: 'Which?', options: ['a', 'b'], default: 'a', status: 'assumed', answer: '' }]
  await act(async () => root.render(createElement(HeliosRunCardContent, { run: approval, refreshPending: true, execute, t })))
  expect(container.querySelector<HTMLSelectElement>('section.helios-preflight select')!.disabled).toBe(true)

  const delivery = makeRun({ status: 'completed', deliveryState: 'pending', repositoryTargets: [{ sourcePath: '/repo', path: '/tree', isolated: true, checkpointed: true, deliveryHead: 'b'.repeat(40) }] })
  delivery.deliveryToken = 'a'.repeat(64)
  await act(async () => root.render(createElement(HeliosRunCardContent, { run: delivery, refreshPending: true, execute, t })))
  expect(button('card.integration.fastForward').disabled).toBe(true)
  expect(button('card.integration.discard').disabled).toBe(true)
  expect(execute).not.toHaveBeenCalled()
})
