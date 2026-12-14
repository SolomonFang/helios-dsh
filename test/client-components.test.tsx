// @vitest-environment jsdom

import { createElement, type ReactElement, type RefObject } from 'react'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChangeFile } from '../src/domain.js'
import { HeliosRunCardContent } from '../src/client/run-card.js'
import { HeliosSettings, type HeliosSettingsValue } from '../src/client/settings.js'
import { DiffBody } from '../src/client/diff-drawer.js'
import { InlineConfirmation } from '../src/client/confirmation.js'
import { en, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { makeExecution, makeRun } from './helpers.js'

const t = ((key: HeliosKey, params: Record<string, unknown> = {}) => {
  const template = en[key] ?? key
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`))
}) as HeliosTranslate

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  window.sessionStorage.clear()
  vi.restoreAllMocks()
})

async function render(element: ReactElement): Promise<void> {
  await act(async () => root.render(element))
}

function button(text: string): HTMLButtonElement {
  const match = [...container.querySelectorAll('button')].find(item => item.textContent?.includes(text))
  if (!match) throw new Error(`Button not found: ${text}\n${container.textContent}`)
  return match
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => element.click())
}

async function change(element: HTMLTextAreaElement | HTMLSelectElement, value: string): Promise<void> {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(element, value)
  await act(async () => {
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

function waitingRun() {
  const run = makeRun({ status: 'waiting_approval', currentStage: 'design' })
  run.stages.design!.status = 'waiting_approval'
  run.stages.design!.visits = 1
  run.stages.design!.history = [makeExecution(1, {
    output: { outcome: 'completed', summary: 'Design ready', artifact: '# Approved design', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
  })]
  return run
}

describe('run card DOM interactions', () => {
  it('approves the pinned run and requires feedback before rejection', async () => {
    const run = waitingRun()
    const execute = vi.fn(async () => {})
    await render(createElement(HeliosRunCardContent, { run, execute, t }))
    const reject = button(t('card.action.rejectRework'))
    expect(reject.disabled).toBe(true)

    await click(button(t('card.approve.continue')))
    expect(execute).toHaveBeenNthCalledWith(1, run.sessionId, `/helios approve --run ${run.id}`)

    const feedback = container.querySelector('textarea')!
    await change(feedback, 'Revise the error handling')
    expect(reject.disabled).toBe(false)
    await click(reject)
    expect(execute).toHaveBeenNthCalledWith(2, run.sessionId, `/helios reject --run ${run.id} Revise the error handling`)
  })

  it('surfaces command failures instead of clearing the feedback', async () => {
    const run = waitingRun()
    const execute = vi.fn(async () => { throw new Error('remote approval failed') })
    await render(createElement(HeliosRunCardContent, { run, execute, t, initialFeedback: 'Keep this feedback' }))
    await click(button(t('card.approve.continue')))
    expect(container.textContent).toContain('remote approval failed')
    expect(container.querySelector('textarea')?.value).toBe('Keep this feedback')
  })
})

function settingsHarness() {
  const value: HeliosSettingsValue = {
    autoDispatch: false,
    defaultMode: 'standard',
    worktreeIsolation: true,
    requireWorktreeIsolation: false,
    maxConcurrentRuns: 2,
    language: 'auto',
    repositoryRoots: '',
    requirementsPrompt: '',
    designPrompt: '',
    developmentPrompt: '',
    reviewPrompt: '',
    testingPrompt: '',
    conflictFixPrompt: '',
    requirementsEnabled: undefined,
    designEnabled: undefined,
    developmentEnabled: undefined,
    reviewEnabled: undefined,
    testingEnabled: undefined,
  }
  const snapshot = { status: 'ready', writable: true, value }
  const form = {
    subscribe: vi.fn(() => () => {}),
    getSnapshot: () => snapshot,
    set: vi.fn(async () => true),
    unset: vi.fn(async () => true),
    mutate: vi.fn(async () => true),
  } as unknown as ConfigForm<HeliosSettingsValue>
  return { form, set: form.set, mutate: form.mutate }
}

describe('settings DOM interactions', () => {
  it('saves auto dispatch and validates repository roots before saving', async () => {
    const { form, set } = settingsHarness()
    await render(createElement(HeliosSettings, { form, t }))
    const dispatch = container.querySelector<HTMLInputElement>(`input[aria-label="${t('settings.autoDispatch.label')}"]`)!
    await click(dispatch)
    expect(set).toHaveBeenCalledWith('autoDispatch', true)

    await click(button(t('settings.tabs.repositories')))
    const roots = container.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${t('settings.repositories.scanLabel')}"]`)!
    await change(roots, 'relative/path')
    expect(container.textContent).toContain('relative/path')
    expect(button(t('settings.repositories.save')).disabled).toBe(true)
    expect(set).not.toHaveBeenCalledWith('repositoryRoots', 'relative/path')

    await change(roots, '/srv/repos')
    await click(button(t('settings.repositories.save')))
    expect(set).toHaveBeenCalledWith('repositoryRoots', '/srv/repos')
  })

  it('saves only the changed agent prompt', async () => {
    const { form, mutate } = settingsHarness()
    await render(createElement(HeliosSettings, { form, t }))
    await click(button(t('settings.tabs.agents')))
    const label = t('settings.prompts.aria', { agent: t('settings.agents.requirements.label') })
    const prompt = container.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!
    await change(prompt, 'Preserve every acceptance criterion')
    await click(button(t('settings.prompts.save')))
    expect(mutate).toHaveBeenCalledWith([{ op: 'set', path: ['requirementsPrompt'], value: 'Preserve every acceptance criterion' }])
  })
})

describe('diff and confirmation DOM interactions', () => {
  it('renders real diff lines and loads a historical diff', async () => {
    const file: ChangeFile = { path: 'src/a.ts', changeType: 'modified', diffPreview: { text: '@@ -1 +1 @@\n-old\n+new' } }
    await render(createElement(DiffBody, { file, sourcePath: '/repo', t }))
    expect(container.querySelector('[data-kind="del"]')?.textContent).toBe('-old')
    expect(container.querySelector('[data-kind="add"]')?.textContent).toBe('+new')

    const historical: ChangeFile = { path: 'src/large.ts', changeType: 'modified' }
    const getHistoricalDiff = vi.fn(async () => '@@ -1 +1 @@\n-before\n+after')
    await render(createElement(DiffBody, { file: historical, sourcePath: '/repo', getHistoricalDiff, t }))
    expect(container.textContent).toContain('+after')
    expect(getHistoricalDiff).toHaveBeenCalledWith('/repo', 'src/large.ts')
  })

  it('retries a failed historical diff load', async () => {
    const file: ChangeFile = { path: 'src/large.ts', changeType: 'modified' }
    const getHistoricalDiff = vi.fn()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce('+recovered')
    await render(createElement(DiffBody, { file, sourcePath: '/repo', getHistoricalDiff, t }))
    expect(container.textContent).toContain(t('card.diff.loadFailed'))
    await click(button(t('card.diff.retry')))
    expect(container.textContent).toContain('+recovered')
    expect(getHistoricalDiff).toHaveBeenCalledTimes(2)
  })

  it('handles Escape and restores focus after confirmation closes', async () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    const onDismiss = vi.fn()
    const returnFocusRef: RefObject<HTMLElement | null> = { current: trigger }
    await render(createElement(InlineConfirmation, {
      label: 'Cancel run',
      description: 'Keep the worktree',
      confirmLabel: 'Confirm',
      dismissLabel: 'Dismiss',
      kind: 'danger',
      busy: false,
      returnFocusRef,
      onConfirm: vi.fn(),
      onDismiss,
    }))
    expect((document.activeElement as HTMLElement).textContent).toBe('Dismiss')
    const group = container.querySelector<HTMLElement>('[role="group"]')!
    await act(async () => {
      group.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onDismiss).toHaveBeenCalledOnce()
    await act(async () => root.unmount())
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })
})
