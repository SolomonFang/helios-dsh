// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeliveryIntegration } from '../src/client/integration.js'
import { en, zh, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import type { RunSnapshot } from '../src/domain.js'
import { makeRun } from './helpers.js'

let container: HTMLElement
let root: Root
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

function delivery() {
  const run = makeRun({ status: 'completed', currentStage: 'development', deliveryState: 'pending', repositoryTargets: [{
    sourcePath: '/work/api', path: '/isolated/api', sourceBranch: 'refs/heads/main', sourceBranches: ['main', 'candidate'],
    isolated: true, checkpointed: true, deliveryBase: 'a'.repeat(40), deliveryHead: 'b'.repeat(40), deliveryBranch: 'helios/delivery',
  }] })
  run.workflow.stages.development!.on.completed = '@complete'
  run.deliveryToken = 'a'.repeat(64)
  return run
}

function harness(labels: Record<HeliosKey, string> = en) {
  const onSend = vi.fn()
  const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
    labels[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
  const render = (run: RunSnapshot) => act(async () => root.render(<DeliveryIntegration run={run} busy={false} t={t} onSend={onSend} />))
  const button = (key: HeliosKey) => [...container.querySelectorAll('button')].find(item => item.textContent === t(key))!
  const click = (key: HeliosKey) => act(async () => button(key).click())
  const choose = (name: string) => act(async () => {
    const selector = container.querySelector('select')!
    selector.value = name
    selector.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const confirm = () => container.querySelector<HTMLElement>('[role="group"]')
  return { render, click, button, choose, confirm, onSend, t }
}

it('separates rebase selection from actual apply targets and per-repository consequences', async () => {
  const { render, choose, click, confirm, onSend, t } = harness(zh)
  const run = delivery()
  run.repositoryTargets.push({ ...run.repositoryTargets[0]!, path: '/isolated/web', sourcePath: '/work/web',
    sourceBranch: 'refs/heads/release/2026', checkedOutBranch: 'refs/heads/feature/local', deliveryHead: 'c'.repeat(40) },
  { sourcePath: '/work/docs', path: '/work/docs', isolated: false })
  await render(run)
  await choose('candidate')
  await click('card.integration.fastForward')
  const prompt = confirm()!
  const description = document.getElementById(prompt.getAttribute('aria-describedby')!)!
  expect(description.textContent).toContain(t('apply.targets', { count: 2 }))
  expect(description.querySelector('[role="list"]')?.getAttribute('tabindex')).toBe('0')
  expect(description.querySelectorAll('[role="listitem"]')).toHaveLength(3)
  for (const text of ['/work/api', '/work/web', '/work/docs', 'main', 'release/2026', 'feature/local', 'a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12),
    t('apply.checkout'), t('apply.refOnly', { checkout: 'feature/local' }), t('apply.direct'), t('apply.rebaseOnly'), t('apply.scope')]) {
    expect(description.textContent).toContain(text)
  }
  expect(description.textContent).not.toContain('candidate')
  expect(description.textContent).not.toContain('helios/delivery')
  expect(onSend).not.toHaveBeenCalled()
  await render(structuredClone(run))
  expect(confirm()).toBe(prompt)
  await click('card.integration.mergeConfirm')
  expect(onSend).toHaveBeenCalledExactlyOnceWith(`/helios merge --confirm ${run.deliveryToken}`)
})

it('does not substitute the originally requested branch or commit for an unknown delivery', async () => {
  const { render, click, confirm, onSend, t } = harness()
  const run = delivery()
  const target = run.repositoryTargets[0]!
  delete target.sourceBranch
  delete target.deliveryHead
  target.baseBranch = 'not-the-target'
  await render(run)
  await click('card.integration.fastForward')
  expect(confirm()?.textContent).toContain(t('apply.noBranch'))
  expect(confirm()?.textContent).toContain(t('apply.unknown'))
  expect(confirm()?.textContent).not.toContain('not-the-target')
  await click('card.cancel.dismiss')
  target.checkpointed = false
  await render(run)
  await click('card.integration.merge')
  expect(confirm()?.textContent).toContain(t('apply.patch'))
  expect(confirm()?.textContent).toContain(t('apply.scope'))
  expect(confirm()?.textContent).not.toContain(t('apply.checkout'))
  expect(onSend).not.toHaveBeenCalled()
})

it.each([
  ['revision', (run: RunSnapshot) => { run.updatedAt = '2026-12-02T00:00:00.000Z' }],
  ['commit with identical short SHA', (run: RunSnapshot) => { run.repositoryTargets[0]!.deliveryHead = 'b'.repeat(39) + 'c' }],
  ['branch', (run: RunSnapshot) => { run.repositoryTargets[0]!.sourceBranch = 'refs/heads/release' }],
  ['checkout', (run: RunSnapshot) => { run.repositoryTargets[0]!.checkedOutBranch = 'detached' }],
  ['path', (run: RunSnapshot) => { run.repositoryTargets[0]!.sourcePath = '/different/api' }],
  ['gate', (run: RunSnapshot) => { run.workflow.stages.development!.on.completed = 'review' }],
] as const)('invalidates a pending apply after a %s change, even when an old snapshot returns', async (reason, change) => {
  const { render, click, confirm, button, onSend, t } = harness()
  const run = delivery()
  const original = structuredClone(run)
  await render(run)
  await click('card.integration.fastForward')
  const oldButton = button('card.integration.mergeConfirm')
  change(run)
  await render(run)
  expect(confirm()).toBeNull()
  expect(container.textContent).toContain(t('apply.expired'))
  if (reason === 'gate') expect(button('card.integration.fastForward').disabled).toBe(true)
  await render(original)
  expect(confirm()).toBeNull()
  await act(async () => oldButton.click())
  expect(onSend).not.toHaveBeenCalled()
  await click('card.integration.fastForward')
  await click('card.integration.mergeConfirm')
  expect(onSend).toHaveBeenCalledExactlyOnceWith(`/helios merge --confirm ${original.deliveryToken}`)
})

it('requires a new rebase confirmation after editing a pending selection', async () => {
  const { render, click, choose, confirm, onSend } = harness()
  await render(delivery())
  await click('card.integration.rebase')
  await choose('candidate')
  expect(confirm()).toBeNull()
  expect(onSend).not.toHaveBeenCalled()
  await click('card.integration.rebase')
  expect(confirm()?.textContent).toContain('candidate')
  await click('card.integration.rebaseConfirm')
  expect(onSend).toHaveBeenCalledExactlyOnceWith(`/helios rebase candidate --confirm ${'a'.repeat(64)}`)
})
