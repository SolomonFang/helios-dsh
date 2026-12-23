// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeliveryIntegration } from '../src/client/integration.js'
import { en, zh, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { integrationStateSchema, type RunSnapshot } from '../src/domain.js'
import { makeRun } from './helpers.js'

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

function delivery(state: Partial<NonNullable<RunSnapshot['integration']>> = {}) {
  const run = makeRun({ status: 'completed', currentStage: 'development', deliveryState: 'pending', repositoryTargets: [{
    sourcePath: '/work/api', path: '/isolated/api', sourceBranch: 'refs/heads/main', sourceBranches: ['main', 'release'],
    isolated: true, checkpointed: true, deliveryBase: 'a'.repeat(40), deliveryHead: 'b'.repeat(40), deliveryBranch: 'helios/delivery',
  }], integration: integrationStateSchema.parse({ action: 'merge', status: 'failed', attempt: 2, ...state }) })
  run.deliveryToken = 'a'.repeat(64)
  run.workflow.stages.development!.on.completed = '@complete'
  return run
}

function harness(labels: Record<HeliosKey, string> = en) {
  const onSend = vi.fn()
  const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
    labels[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
  const render = (run: RunSnapshot, busy = false) => act(async () => root.render(<DeliveryIntegration {...{ run, busy, t, onSend }} />))
  const button = (key: HeliosKey) => [...container.querySelectorAll('button')].find(item => item.textContent === t(key))!
  const click = (key: HeliosKey) => act(async () => { button(key).focus(); button(key).click() })
  const actions = () => [...container.querySelectorAll('.helios-changes-actions button')].map(item => item.textContent)
  const prompt = () => container.querySelector<HTMLElement>('[role="group"]')
  return { render, onSend, button, click, actions, prompt, t }
}

const journal = {
  action: 'merge' as const, sourcePath: '/work/api', worktree: '/isolated/api', branch: 'refs/heads/main',
  patchState: 'started' as const, copiedFiles: [], recordedAt: '2026-12-01T00:01:00.000Z',
}

it.each(['failed', 'aborted'] as const)('protects a source journal even if the last operation says %s', async status => {
  const run = delivery({ status, stage: 'interrupted', resumePoints: [journal] })
  const { render, onSend, click, actions, prompt, t, button } = harness(zh)
  await render(run)
  expect(actions()).toEqual([t('card.integration.recover')])
  expect(container.textContent).toContain(t('card.integration.reason.recoveryRequired'))
  expect(container.querySelector('select')).toBeNull()
  expect(button('card.integration.refreshBranches')).toBeUndefined()
  await click('card.integration.recover')
  expect(onSend).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(button('card.cancel.dismiss'))
  const description = document.getElementById(prompt()!.getAttribute('aria-describedby')!)!
  for (const text of [t('card.integration.abortSource'), t('card.integration.abortKeep'), '/work/api', 'main', '/isolated/api']) expect(description.textContent).toContain(text)
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  expect(prompt()).toBeNull()
  expect(onSend).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(button('card.integration.recover'))
  await click('card.integration.recover')
  await render(structuredClone(run))
  await click('card.integration.abortConfirm')
  expect(onSend).toHaveBeenCalledExactlyOnceWith(`/helios abort --confirm ${run.deliveryToken}`)
})

it('invalidates an open recovery when the journal advances even without a timestamp change', async () => {
  const run = delivery({ resumePoints: [journal] })
  const { render, onSend, click, prompt, t, button } = harness()
  await render(run)
  await click('card.integration.recover')
  const old = button('card.integration.abortConfirm')
  const updated = structuredClone(run)
  updated.integration!.resumePoints![0]!.patchState = 'reversed'
  await render(updated)
  expect(prompt()).toBeNull()
  expect(container.textContent).toContain(t('apply.expired'))
  await render(run)
  await act(async () => old.click())
  expect(prompt()).toBeNull()
  expect(onSend).not.toHaveBeenCalled()
})

it('does not describe an incomplete rollback as a safe retry even without an attempted flag', async () => {
  const { render, actions, t, onSend } = harness()
  const run = delivery({ rollback: { attempted: false, complete: false, errors: ['branch diverged'] }, rawOutput: 'Git diagnostics' })
  await render(run)
  expect(actions()).toEqual([t('card.integration.recover')])
  expect(container.textContent).toContain(t('card.integration.rollbackIncomplete'))
  expect(container.textContent).not.toContain(t('card.integration.retryApplyGuide'))
  expect(container.querySelector('details ul')?.textContent).toContain('branch diverged')
  expect(container.querySelector('pre')?.textContent).toContain('Git diagnostics')
  expect(onSend).not.toHaveBeenCalled()
})

it.each([true, false])('shows a single retry and distinguishes a completed rollback from a failed precheck (rollback: %s)', async attempted => {
  const { render, actions, t, click, prompt, onSend } = harness()
  const run = delivery({ stage: attempted ? 'apply' : 'precheck', rollback: { attempted, complete: true, errors: [] } })
  await render(run)
  expect(actions()).toEqual([t('card.integration.retryMerge'), t('card.integration.endAttempt')])
  expect(container.textContent).toContain(t(attempted ? 'card.integration.rollbackComplete' : 'card.integration.precheckOnly'))
  expect(container.textContent).not.toContain(t(attempted ? 'card.integration.precheckOnly' : 'card.integration.rollbackComplete'))
  await click('card.integration.endAttempt')
  expect(prompt()?.textContent).toContain(t('card.integration.abortAttempt'))
  await click('card.cancel.dismiss')
  await click('card.integration.retryMerge')
  expect(prompt()?.textContent).toContain(t('apply.scope'))
  expect(onSend).not.toHaveBeenCalled()
  await click('card.integration.mergeConfirm')
  expect(onSend).toHaveBeenCalledExactlyOnceWith(`/helios merge --confirm ${run.deliveryToken}`)
})

it('keeps branch selection for rebase retry but does not offer apply or discard', async () => {
  const run = delivery({ action: 'rebase' })
  const { render, actions, t, click, prompt, onSend } = harness()
  await render(run)
  expect(actions()).toEqual([t('card.integration.retryRebase'), t('card.integration.abortRebase')])
  const select = container.querySelector('select')!
  await act(async () => { select.value = 'release'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await click('card.integration.retryRebase')
  expect(prompt()?.textContent).toContain('/work/api → release')
  expect(onSend).not.toHaveBeenCalled()
  await click('card.integration.rebaseConfirm')
  expect(onSend).toHaveBeenCalledExactlyOnceWith(`/helios rebase release --confirm ${run.deliveryToken}`)
})

it('scopes AI repair to active conflicts, expires old recovery after a fix and respects the fix limit', async () => {
  const run = delivery({ action: 'rebase', status: 'conflict', conflicts: [{ sourcePath: '/work/api', path: 'src/orders.ts' }] })
  const { render, actions, t, click, prompt, onSend, button } = harness()
  await render(run)
  expect(actions()).toEqual([t('card.integration.aiFix'), t('card.integration.abortRebase')])
  expect(container.querySelector('select')).toBeNull()
  expect(container.textContent).toContain('src/orders.ts')
  await click('card.integration.aiFix')
  expect(onSend).toHaveBeenCalledExactlyOnceWith(`/helios fix --confirm ${run.deliveryToken}`)
  await click('card.integration.abortRebase')
  expect(prompt()?.textContent).toContain(t('card.integration.abortWorktree'))
  expect(button('card.integration.aiFix').disabled).toBe(true)
  run.integration!.fixAttempts = Array.from({ length: 3 }, () => ({ status: 'failed', startedAt: run.updatedAt, error: 'merge markers remain' }))
  await render(run)
  expect(prompt()).toBeNull()
  expect(actions()).toEqual([t('card.integration.abortRebase')])
  expect(container.textContent).toContain(t('card.integration.reason.fixLimitReached'))
  expect(container.textContent).toContain('merge markers remain')
  await click('card.integration.abortRebase')
  await click('card.integration.abortConfirm')
  expect(onSend).toHaveBeenLastCalledWith(`/helios abort --confirm ${run.deliveryToken}`)
})

it('prioritizes revalidation over retry for incomplete evidence after a failure', async () => {
  const { render, actions, t, click, prompt, onSend } = harness()
  const run = delivery()
  run.workflow.stages.development!.on.completed = 'review'
  await render(run)
  expect(actions()).toEqual([t('card.integration.retryChecks'), t('card.integration.endAttempt')])
  expect(container.textContent).toContain(t('card.integration.reason.verificationRequired'))
  await click('card.integration.retryChecks')
  expect(prompt()?.textContent).toContain(t('card.integration.retryChecksExplain'))
  expect(onSend).not.toHaveBeenCalled()
  await click('card.integration.retryChecksConfirm')
  expect(onSend).toHaveBeenCalledExactlyOnceWith(`/helios revalidate --confirm ${run.deliveryToken}`)
})

it('keeps revalidation guidance above the collapsed change list and removes actions during integration', async () => {
  const { render, actions, t, click, button, onSend } = harness()
  const run = delivery({ action: 'rebase', status: 'succeeded' })
  run.repositoryTargets[0]!.deliveryRebase = { fromHead: 'c'.repeat(40), toHead: 'b'.repeat(40), contentChanged: false, requiresChecks: true, recordedAt: run.updatedAt }
  await render(run)
  await act(async () => container.querySelector<HTMLButtonElement>('.helios-changes-toggle')!.click())
  expect(container.querySelector('[role="status"]')?.textContent).toContain(t('card.integration.reason.reapprovalRequired'))
  expect(button('card.integration.fastForward').disabled).toBe(true)
  await click('card.integration.revalidate')
  run.integration!.status = 'rebasing'
  await render(run)
  expect(actions()).toEqual([])
  expect(container.textContent).toContain(t('card.integration.progress.rebase'))
  expect(button('card.integration.revalidateConfirm')).toBeUndefined()
  expect(onSend).not.toHaveBeenCalled()
})

it('allows abandoning a delivery that needs revalidation', async () => {
  const { render, actions, t, click, onSend } = harness()
  const run = delivery({ action: 'rebase', status: 'succeeded' })
  run.repositoryTargets[0]!.deliveryRebase = { fromHead: 'c'.repeat(40), toHead: 'b'.repeat(40), contentChanged: true, requiresChecks: true, recordedAt: run.updatedAt }
  await render(run)
  expect(actions()).toContain(t('card.integration.revalidate'))
  expect(actions()).toContain(t('card.integration.discard'))
  expect(t('card.integration.discard')).toBeTruthy()
  await click('card.integration.discard')
  await click('card.integration.discardConfirm')
  expect(onSend).toHaveBeenCalledExactlyOnceWith(`/helios discard --confirm ${run.deliveryToken}`)
})
