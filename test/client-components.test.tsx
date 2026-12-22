// @vitest-environment jsdom

import { createElement, type ReactElement, type RefObject } from 'react'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChangeFile } from '../src/domain.js'
import { HeliosRunCardContent } from '../src/client/run-card.js'
import { HeliosSettings, type HeliosSettingsValue } from '../src/client/settings.js'
import { HeliosAttentionBadge, HeliosSessionInputs, type SessionAttentionProps, type SessionInputsProps } from '../src/client/session-inputs.js'
import { DiffBody } from '../src/client/diff-drawer.js'
import { InlineConfirmation } from '../src/client/confirmation.js'
import { DeliveryIntegration } from '../src/client/integration.js'
import { RunCenterStore, RunCenterView, type CenterItem, type RunCenterDriver, type RunCenterQuery } from '../src/client/run-center.js'
import { en, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { runCenterItem } from '../src/format.js'
import { makeExecution, makeRun } from './helpers.js'

const t = ((key: HeliosKey, params: Record<string, unknown> = {}) => {
  const template = en[key] ?? key
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`))
}) as HeliosTranslate

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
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

async function change(element: HTMLTextAreaElement | HTMLSelectElement | HTMLInputElement, value: string): Promise<void> {
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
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

  it('offers a confirmed testing skip for a paused testing stage', async () => {
    const run = makeRun({ status: 'paused', currentStage: 'testing' })
    run.error = 'provider exploded'
    run.stages.testing!.status = 'running'
    run.stages.testing!.visits = 1
    run.stages.testing!.history = [makeExecution(1, { status: 'failed' })]
    const execute = vi.fn(async () => {})
    await render(createElement(HeliosRunCardContent, { run, execute, t }))

    await click(button(t('card.action.skipTesting')))
    expect(container.textContent).toContain(t('card.skip.explain'))
    await click(button(t('card.skip.confirm')))
    expect(execute).toHaveBeenCalledWith(run.sessionId, `/helios skip --run ${run.id}`)
  })

  it('shows the confirmed user role, base branch and target base branch', async () => {
    const run = waitingRun()
    run.role = 'frontend'
    run.baseBranch = 'release/260100'
    run.preflight = {
      workspace: '/repo', stages: [], repositoryCount: 1, repositoryScanComplete: true,
      hasGitBaseline: true, warnings: [], checkedAt: run.updatedAt,
    }
    run.repositoryTargets = [{
      sourcePath: '/repo', path: '/worktree', isolated: true, baseBranch: 'release/260100',
      checkpointed: true, baseHead: '1'.repeat(40), deliveryBase: '1'.repeat(40), deliveryHead: '2'.repeat(40),
      deliveryBranch: 'helios-demo', sourceBranch: 'refs/heads/release/260100',
    }]
    await render(createElement(HeliosRunCardContent, { run, execute: vi.fn(async () => {}), t }))
    const text = container.textContent ?? ''
    expect(text).toContain('User role')
    expect(text).toContain('Frontend')
    expect(text).toContain('Base branch')
    expect(text).toContain('release/260100')
    expect(text).toContain('Based on branch release/260100')
  })

  it('shows repository preparation results on the run card', async () => {
    const run = waitingRun()
    run.repositoryTargets = [{
      sourcePath: '/repo',
      path: '/worktree',
      isolated: true,
      setup: {
        copied: [{ pattern: '.env.local', path: '.env.local', bytes: 12 }],
        skipped: [],
        init: { command: ['npm', 'ci'], status: 'passed', durationMs: 1000 },
        warnings: [],
      },
    }]
    await render(createElement(HeliosRunCardContent, { run, execute: vi.fn(async () => {}), t }))
    const text = container.textContent ?? ''
    expect(text).toContain('1 ignored files copied')
    expect(text).toContain('initialization passed')
  })
})

function settingsHarness(overrides: Partial<HeliosSettingsValue> = {}) {
  const value: HeliosSettingsValue = {
    autoDispatch: false,
    defaultRole: '',
    worktreeIsolation: true,
    requireWorktreeIsolation: false,
    maxConcurrentRuns: 2,
    language: 'auto',
    repositoryRoots: '',
    projectRegistry: '',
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
    ...overrides,
  }
  const snapshot = { status: 'ready', writable: true, value }
  const form = {
    subscribe: vi.fn(() => () => {}),
    getSnapshot: () => snapshot,
    set: vi.fn(async (field: string, next: unknown) => { (value as Record<string, unknown>)[field] = next; return true }),
    unset: vi.fn(async () => true),
    mutate: vi.fn(async () => true),
  } as unknown as ConfigForm<HeliosSettingsValue>
  return { form, set: form.set, mutate: form.mutate }
}

describe('settings DOM interactions', () => {
  it('saves auto dispatch and a flat repository profile', async () => {
    const { form, set } = settingsHarness()
    await render(createElement(HeliosSettings, { form, t }))
    const dispatch = container.querySelector<HTMLInputElement>(`input[aria-label="${t('settings.autoDispatch.label')}"]`)!
    await click(dispatch)
    expect(set).toHaveBeenCalledWith('autoDispatch', true)

    await click(button(t('settings.tabs.repositories')))
    await click(button(t('settings.repositories.addRepository')))
    await change(container.querySelector<HTMLInputElement>(`input[aria-label="${t('settings.repositories.name')}"]`)!, 'order-api')
    await change(container.querySelector<HTMLInputElement>(`input[aria-label="${t('settings.repositories.path')}"]`)!, '/work/order-api')
    await change(container.querySelector<HTMLInputElement>(`input[aria-label="${t('settings.repositories.copyIgnored')}"]`)!, '.env.local, config/*.yml')
    await change(container.querySelector<HTMLInputElement>(`input[aria-label="${t('settings.repositories.init')}"]`)!, 'npm ci')
    await click(button(t('settings.repositories.apply')))
    expect(container.textContent).toContain('order-api')
    await click(button(t('settings.repositories.save')))

    const saved = (set as unknown as { mock: { calls: Array<[string, string]> } }).mock.calls.find(([field]) => field === 'projectRegistry')
    expect(saved?.[1]).toContain('"version": 2')
    expect(saved?.[1]).toContain('"path": "/work/order-api"')
    expect(saved?.[1]).toContain('"pattern": ".env.local"')
    expect(saved?.[1]).not.toContain('"preview"')
  })

  it('saves the default operator role from the workflow tab', async () => {
    const { form, set } = settingsHarness({ defaultRole: '' })
    await render(createElement(HeliosSettings, { form, t }))
    await click(button(t('settings.tabs.workflow')))
    const select = container.querySelector<HTMLSelectElement>(`select[aria-label="${t('settings.defaultRole.aria')}"]`)
    expect(select).not.toBeNull()
    await change(select!, 'backend')
    expect(set).toHaveBeenCalledWith('defaultRole', 'backend')
    await change(select!, '')
    expect(form.unset).toHaveBeenCalledWith('defaultRole')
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

  it('preserves a quoted repository command when the editor text is unchanged', async () => {
    const projectRegistry = JSON.stringify({
      version: 2,
      repositories: [{
        id: 'repo-quoted',
        name: 'order-api',
        path: '/work/order-api',
        kind: 'git',
        description: '',
        tags: [],
        profile: {
          copyIgnored: [],
          init: { command: ['sh', '-c', 'npm ci && npm run build'], cwd: 'worktree', timeoutMs: 600_000, shell: false },
        },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      }],
    })
    const { form, set } = settingsHarness({ projectRegistry })
    await render(createElement(HeliosSettings, { form, t }))
    await click(button(t('settings.tabs.repositories')))
    await click(button(t('settings.repositories.edit')))
    await click(button(t('settings.repositories.apply')))
    await click(button(t('settings.repositories.save')))

    const saved = (set as unknown as { mock: { calls: Array<[string, string]> } }).mock.calls.find(([field]) => field === 'projectRegistry')
    expect(saved?.[1]).toContain('"sh",')
    expect(saved?.[1]).toContain('"npm ci && npm run build"')
  })

  it('discovers a recent Git repository and uses it in the editor', async () => {
    const { form, set } = settingsHarness()
    const pickDirectory = vi.fn(async () => '/work')
    const discoverRepositories = vi.fn(async () => ({
      repositories: [{ name: 'order-api', path: '/work/order-api', primary: false, updatedAt: '2026-12-21T00:00:00.000Z' }],
      warnings: [],
    }))
    await render(createElement(HeliosSettings, { form, t, pickDirectory, discoverRepositories }))
    await click(button(t('settings.tabs.repositories')))
    await click(button(t('settings.repositories.addRepository')))
    await click(button(t('settings.repositories.choose')))
    await act(async () => { await Promise.resolve() })
    expect(pickDirectory).toHaveBeenCalled()
    await click(button(t('settings.repositories.scan')))
    await act(async () => { await Promise.resolve() })
    expect(discoverRepositories).toHaveBeenCalledWith('/work')
    await click(button(t('settings.repositories.use')))
    expect(container.querySelector<HTMLInputElement>(`input[aria-label="${t('settings.repositories.path')}"]`)?.value).toBe('/work/order-api')
    await click(button(t('settings.repositories.apply')))
    await click(button(t('settings.repositories.save')))

    const saved = (set as unknown as { mock: { calls: Array<[string, string]> } }).mock.calls.find(([field]) => field === 'projectRegistry')
    expect(saved?.[1]).toContain('"name": "order-api"')
    expect(saved?.[1]).toContain('"path": "/work/order-api"')
  })
})

function sessionInputsHarness(options: {
  sessionId?: string
  preset?: string | null
  role?: 'frontend' | 'backend' | 'fullstack' | null
  baseBranch?: string | null
  defaultRole?: 'frontend' | 'backend' | 'fullstack' | null
} = {}) {
  const sessionId = options.sessionId ?? 'session-1'
  const state = {
    role: options.role ?? null,
    baseBranch: options.baseBranch === undefined ? 'main' : options.baseBranch,
    defaultRole: options.defaultRole ?? 'frontend',
  }
  const sessions = {
    byId: {
      [sessionId]: {
        projectionValues: {
          agentPreset: options.preset === undefined ? 'helios' : options.preset,
        },
      },
    },
  }
  const useSessions: NonNullable<SessionInputsProps['useSessions']> = selector => selector(sessions)
  const load = vi.fn(async () => ({ ...state }))
  const save = vi.fn(async (_sessionId: string, patch: { role?: 'frontend' | 'backend' | 'fullstack' | null; baseBranch?: string | null }) => {
    if (patch.role !== undefined) state.role = patch.role
    if (patch.baseBranch !== undefined) state.baseBranch = patch.baseBranch
    return { ...state }
  })
  const branches = vi.fn(async () => ({ currentBranch: 'main', branches: ['main', 'release/260100'] }))
  const props: SessionInputsProps = {
    sessionId,
    useSessions,
    load,
    save,
    branches,
    t,
  }
  return { props, load, save, state }
}

function attentionHarness(options: {
  sessionId?: string
  preset?: string | null
  attention?: number
} = {}) {
  const sessionId = options.sessionId ?? 'session-1'
  const sessions = {
    byId: {
      [sessionId]: {
        projectionValues: {
          agentPreset: options.preset === undefined ? 'helios' : options.preset,
        },
      },
    },
  }
  const useSessions: NonNullable<SessionAttentionProps['useSessions']> = selector => selector(sessions)
  const attentionCount = vi.fn(async () => options.attention ?? 0)
  const props: SessionAttentionProps = { sessionId, useSessions, attentionCount, t }
  return { props, attentionCount }
}

async function settleSessionMode(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

describe('session start inputs bar', () => {
  it('renders in Helios sessions including after the session has started, and hides in other presets', async () => {
    const standard = sessionInputsHarness({ preset: 'standard' })
    await render(createElement(HeliosSessionInputs, standard.props))
    await settleSessionMode()
    expect(container.querySelector('select')).toBeNull()
    expect(standard.load).not.toHaveBeenCalled()

    const helios = sessionInputsHarness()
    await render(createElement(HeliosSessionInputs, helios.props))
    await settleSessionMode()
    const selects = container.querySelectorAll('select')
    expect(selects).toHaveLength(2)
    expect(selects[0]?.value).toBe('')
    expect(selects[0]?.options[0]?.textContent).toBe(t('startInputs.roleDefault', { role: t('card.role.frontend') }))
    expect(selects[1]?.value).toBe('main')
    expect(container.textContent).toContain(t('startInputs.currentBranch'))
  })

  it('saves role and base branch edits immediately, including clearing back to fallback', async () => {
    const { props, save } = sessionInputsHarness()
    await render(createElement(HeliosSessionInputs, props))
    await settleSessionMode()
    const [roleSelect, branchSelect] = container.querySelectorAll('select')!

    await change(roleSelect!, 'backend')
    await settleSessionMode()
    expect(save).toHaveBeenCalledWith('session-1', { role: 'backend' })
    expect(roleSelect!.value).toBe('backend')

    await change(roleSelect!, '')
    await settleSessionMode()
    expect(save).toHaveBeenLastCalledWith('session-1', { role: null })

    await change(branchSelect!, 'release/260100')
    await settleSessionMode()
    expect(save).toHaveBeenLastCalledWith('session-1', { baseBranch: 'release/260100' })

    await change(branchSelect!, '')
    await settleSessionMode()
    expect(save).toHaveBeenLastCalledWith('session-1', { baseBranch: null })
  })

  it('reports load failures with retry and save failures inline', async () => {
    const failedLoad = sessionInputsHarness()
    failedLoad.load.mockRejectedValueOnce(new Error('remote unavailable'))
    await render(createElement(HeliosSessionInputs, failedLoad.props))
    await settleSessionMode()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('remote unavailable')
    await click(button(t('startInputs.retry')))
    await settleSessionMode()
    expect(container.querySelectorAll('select')[0]?.disabled).toBe(false)

    const saveFail = sessionInputsHarness({ role: 'frontend' })
    await render(createElement(HeliosSessionInputs, saveFail.props))
    await settleSessionMode()
    saveFail.save.mockRejectedValueOnce(new Error('write failed'))
    await change(container.querySelectorAll('select')[0]!, 'backend')
    await settleSessionMode()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('write failed')
    expect(container.querySelectorAll('select')[0]?.value).toBe('frontend')
  })

  it('shows the waiting count as a status badge only for Helios sessions', async () => {
    const stacked = attentionHarness({ preset: 'standard', attention: 3 })
    await render(createElement(HeliosAttentionBadge, stacked.props))
    await settleSessionMode()
    expect(container.textContent).toBe('')
    expect(stacked.attentionCount).not.toHaveBeenCalled()

    const idle = attentionHarness({ attention: 0 })
    await render(createElement(HeliosAttentionBadge, idle.props))
    await settleSessionMode()
    expect(container.querySelector('[role="status"]')).toBeNull()

    const busy = attentionHarness({ attention: 3 })
    await render(createElement(HeliosAttentionBadge, busy.props))
    await settleSessionMode()
    const badge = container.querySelector('[role="status"]')
    expect(badge?.textContent).toContain(t('startInputs.attention', { count: 3 }))
    expect(badge?.getAttribute('title')).toBe(t('startInputs.attentionHint'))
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


function deliveryRun() {
  const base = '1'.repeat(40)
  const head = '2'.repeat(40)
  const run = makeRun({
    status: 'completed',
    currentStage: 'testing',
    deliveryState: 'pending',
    repositoryTargets: [{
      sourcePath: '/repo',
      path: '/worktree',
      isolated: true,
      checkpointed: true,
      baseHead: base,
      deliveryBase: base,
      deliveryHead: head,
      deliveryBranch: 'helios/test-delivery',
      sourceBranch: 'refs/heads/main',
    }],
  })
  run.changes = {
    capturedAt: run.updatedAt,
    preview: false,
    truncated: false,
    sets: [{
      sourcePath: '/repo',
      path: '/worktree',
      isolated: true,
      base,
      head,
      files: [{ path: 'src/a.ts', changeType: 'modified', additions: 1, deletions: 1, diffPreview: { text: '@@ -1 +1 @@\n-old\n+new' } }],
      fileCount: 1,
      additions: 1,
      deletions: 1,
      binaryFiles: 0,
      truncated: false,
      warnings: [],
    }],
    totalFiles: 1,
    totalAdditions: 1,
    totalDeletions: 1,
    warnings: [],
  }
  return run
}

describe('delivery integration DOM interactions', () => {
  it('requires confirmation before applying or discarding a delivery', async () => {
    const run = deliveryRun()
    const onSend = vi.fn()
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend, t }))

    await click(button(t('card.integration.fastForward')))
    expect(onSend).not.toHaveBeenCalled()
    await click(button(t('card.integration.mergeConfirm')))
    expect(onSend).toHaveBeenNthCalledWith(1, '/helios merge')

    await click(button(t('card.integration.discard')))
    await click(button(t('card.cancel.dismiss')))
    expect(onSend).toHaveBeenCalledTimes(1)
    await click(button(t('card.integration.discard')))
    await click(button(t('card.integration.discardConfirm')))
    expect(onSend).toHaveBeenNthCalledWith(2, '/helios discard')
  })

  it('collapses an applied delivery and keeps its change list behind the header', async () => {
    const run = deliveryRun()
    run.deliveryState = 'applied'
    run.integration = { action: 'merge', status: 'succeeded', attempt: 1, conflicts: [], fixAttempts: [] }
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend: vi.fn(), t }))

    const toggle = container.querySelector<HTMLButtonElement>('.helios-changes-toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).toContain(t('card.status.applied'))
    expect(container.querySelector('.helios-integration-notice')).toBeNull()
    expect([...container.querySelectorAll('button')].some(item => item.textContent?.includes('src/a.ts'))).toBe(false)

    await click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect([...container.querySelectorAll('button')].some(item => item.textContent?.includes('src/a.ts'))).toBe(true)
  })

  it('shows the pending-apply state while the isolated delivery is still open', async () => {
    const run = deliveryRun()
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend: vi.fn(), t }))
    expect(container.textContent).toContain(t('card.changes.status.pending'))
    expect(container.querySelector<HTMLButtonElement>('.helios-changes-toggle')!.getAttribute('aria-expanded')).toBe('true')

    run.integration = { action: 'rebase', status: 'succeeded', attempt: 1, conflicts: [], fixAttempts: [] }
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend: vi.fn(), t }))
    expect(container.textContent).toContain(t('card.changes.status.rebasedPending'))
  })

  it('opens and closes a changed-file diff without losing focus', async () => {
    const run = deliveryRun()
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend: vi.fn(), t }))
    const fileButton = button('src/a.ts')
    fileButton.focus()
    await click(fileButton)
    const dialog = container.querySelector('dialog')!
    expect(dialog.open).toBe(true)
    expect(dialog.textContent).toContain('+new')
    await click(dialog.querySelector('button')!)
    expect(container.querySelector('dialog')).toBeNull()
    expect(document.activeElement).toBe(fileButton)
  })

  it('lets the user pick a source branch and rebase an approved delivery', async () => {
    const run = deliveryRun()
    run.repositoryTargets[0]!.sourceBranches = ['main', 'release']
    const onSend = vi.fn()
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend, t }))

    const select = container.querySelector('select')!
    await change(select, 'release')
    await click(button(t('card.integration.rebase')))
    await click(button(t('card.integration.rebaseConfirm')))
    expect(onSend).toHaveBeenCalledWith('/helios rebase release')

    await click(button(t('card.integration.refreshBranches')))
    expect(onSend).toHaveBeenLastCalledWith('/helios branches')
  })

  it('asks the user to confirm a rebase that changed the approved content', async () => {
    const run = deliveryRun()
    const head = run.repositoryTargets[0]!.deliveryHead!
    run.repositoryTargets[0]!.deliveryRebase = {
      fromHead: '3'.repeat(40),
      toHead: head,
      contentChanged: true,
      recordedAt: run.updatedAt,
    }
    const onSend = vi.fn()
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend, t }))

    await click(button(t('card.integration.revalidate')))
    await click(button(t('card.integration.revalidateConfirm')))
    expect(onSend).toHaveBeenCalledWith('/helios revalidate')
  })
})


function centerHarness(run = waitingRun()) {
  run.preflight = {
    workspace: '/workspace',
    stages: [],
    repositoryCount: 1,
    repositoryScanComplete: true,
    hasGitBaseline: true,
    warnings: [],
    checkedAt: run.createdAt,
  }
  run.identity = { requirementId: 'er-1002', iterationId: '260100', title: run.task, baselineCandidates: [], warnings: [] }
  const item = runCenterItem(run)
  const query = vi.fn(async (_sessionId: string, filters: RunCenterQuery): Promise<{ runs: CenterItem[]; attentionCount: number }> => ({
    runs: filters.requirementId === 'er-missing' ? [] : [item],
    attentionCount: filters.requirementId === 'er-missing' ? 0 : 1,
  }))
  const driver: RunCenterDriver = {
    query,
    attentionCount: vi.fn(async () => 1),
    inspect: vi.fn(async () => run),
    execute: vi.fn(async () => ''),
    openSession: vi.fn(),
  }
  return { run, item, driver, query, store: new RunCenterStore() }
}

describe('run center DOM interactions', () => {
  it('opens the selected session through the host navigation callback', async () => {
    const { run, driver, store } = centerHarness()
    await render(createElement(RunCenterView, { sessionId: run.sessionId, driver, store, t }))

    await click(button(t('center.actions.backToSession')))
    expect(driver.openSession).toHaveBeenCalledWith(run.sessionId)

    const open = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.item.openSessionAria', { task: run.task })}"]`)!
    await click(open)
    expect(driver.openSession).toHaveBeenCalledTimes(2)
  })

  it('queries filters and opens and closes the inspected run detail', async () => {
    const { run, driver, query, store } = centerHarness()
    await render(createElement(RunCenterView, { sessionId: run.sessionId, driver, store, t }))
    expect(container.textContent).toContain(run.task)

    const requirement = container.querySelector<HTMLInputElement>(`input[aria-label="${t('center.filters.requirementId')}"]`)!
    await change(requirement, 'er-missing')
    expect(query).toHaveBeenCalledWith(run.sessionId, { requirementId: 'er-missing' }, false)
    expect(container.textContent).toContain(t('center.empty.filteredTitle'))
    await click(button(t('center.actions.clearFilters')))
    expect(container.textContent).toContain(run.task)

    const detailButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.item.detailAria', { task: run.task })}"]`)!
    await click(detailButton)
    expect(driver.inspect).toHaveBeenCalledWith(run.sessionId, run.id)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain(run.task)

    const close = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.detail.close')}"]`)!
    await click(close)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(detailButton)
  })

  it('deletes a terminal run only after confirmation', async () => {
    const completed = makeRun({ status: 'completed', currentStage: 'testing', deliveryState: 'discarded' })
    const { driver, store } = centerHarness(completed)
    await render(createElement(RunCenterView, { sessionId: completed.sessionId, driver, store, t }))
    const remove = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.item.deleteAria', { task: completed.task })}"]`)!
    expect(remove.disabled).toBe(false)
    await click(remove)
    expect(driver.execute).not.toHaveBeenCalled()

    const confirmation = container.querySelector<HTMLElement>('[role="group"]')!
    await click(confirmation.querySelector('button')!)
    expect(driver.execute).toHaveBeenCalledWith(completed.sessionId, `/helios delete --run ${completed.id}`)
  })
})
