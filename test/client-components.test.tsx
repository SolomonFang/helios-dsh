// @vitest-environment jsdom

import { act, createElement, type ReactElement, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { interfaceEndpointSchema, type ChangeFile } from '../src/domain.js'
import { HeliosRunCard, HeliosRunCardContent } from '../src/client/run-card.js'
import { ArtifactOpen } from '../src/client/artifact-open.js'
import { MarkdownArtifact } from '../src/client/markdown.js'
import { HeliosSettings, type HeliosSettingsValue } from '../src/client/settings.js'
import { HeliosSessionInputs, type SessionInputsProps } from '../src/client/session-inputs.js'
import { DiffBody } from '../src/client/diff-drawer.js'
import { InlineConfirmation } from '../src/client/confirmation.js'
import { DeliveryIntegration } from '../src/client/integration.js'
import { exposedForFocus, RunCenterStore, RunCenterView, type CenterItem, type RunCenterDriver, type RunCenterQuery } from '../src/client/run-center.js'
import { en, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { runCenterItem } from '../src/format.js'
import { clearRunNotificationLedger } from '../src/client/run-center-logic.js'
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
  vi.unstubAllGlobals()
})

async function render(element: ReactElement): Promise<void> {
  await act(async () => root.render(element))
}

function button(text: string): HTMLButtonElement {
  const match = [...container.querySelectorAll('button')].find(item => item.textContent?.includes(text))
  if (!match) throw new Error(`Button not found: ${text}\n${container.textContent}`)
  return match
}

function summary(text: string): HTMLElement {
  const match = [...container.querySelectorAll('summary')].find(item => item.textContent?.includes(text))
  if (!match) throw new Error(`Summary not found: ${text}\n${container.textContent}`)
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
  const run = makeRun({ status: 'waiting_approval', currentStage: 'design', approvalToken: 'design-v1' })
  run.workflow.stages.design!.approval = true
  run.workflow.stages.design!.rejectTo = 'design'
  run.stages.design!.status = 'waiting_approval'
  run.stages.design!.visits = 1
  run.stages.design!.history = [makeExecution(1, {
    output: { outcome: 'completed', summary: 'Design ready', artifact: '# Approved design', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
  })]
  return run
}

describe('run card DOM interactions', () => {
  it('loads a new run reference through the public Remote API', async () => {
    const run = makeRun()
    const inspect = vi.fn(async () => run)
    await render(createElement(HeliosRunCard, {
      node: { data: { runId: run.id } },
      execute: vi.fn(), inspect, sessionId: run.sessionId, t,
    } as never))
    await act(async () => { await Promise.resolve() })
    expect(inspect).toHaveBeenCalledWith(run.sessionId, run.id)
    expect(container.textContent).toContain(run.task)
  })

  it('forces a Remote readback after a successful control command', async () => {
    let current = makeRun({ status: 'running' })
    const inspect = vi.fn(async () => current)
    const execute = vi.fn(async () => {
      current = { ...current, status: 'completed', updatedAt: '2026-12-25T00:00:00.000Z' }
    })
    await render(createElement(HeliosRunCard, {
      node: { data: { runId: current.id } }, execute, inspect, sessionId: current.sessionId, t,
    } as never))
    await act(async () => { await Promise.resolve() })
    await click(button(t('card.inspect')))
    await click(button(t('card.action.cancelRun')))
    await click(button(t('card.cancel.confirm')))
    await act(async () => { await Promise.resolve() })
    expect(execute).toHaveBeenCalledWith(current.sessionId, `/helios cancel --run ${current.id}`)
    expect(inspect.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(container.textContent).toContain(t('status.completed'))
  })

  it('keeps feedback enabled and focused during background snapshot refreshes', async () => {
    vi.useFakeTimers()
    try {
      const run = waitingRun()
      let finishRefresh!: (value: typeof run) => void
      const inspect = vi.fn()
        .mockResolvedValueOnce(run)
        .mockImplementationOnce(() => new Promise<typeof run>(resolve => { finishRefresh = resolve }))
      await render(createElement(HeliosRunCard, {
        node: { data: { runId: run.id } }, execute: vi.fn(), inspect, sessionId: run.sessionId, t,
      } as never))
      await act(async () => { await Promise.resolve() })
      await click(button(t('card.decide')))
      const field = container.querySelector<HTMLTextAreaElement>('textarea')!
      await change(field, 'Keep editing')
      field.focus()

      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })

      expect(inspect).toHaveBeenCalledTimes(2)
      expect(field.disabled).toBe(false)
      expect(document.activeElement).toBe(field)
      await act(async () => {
        finishRefresh({ ...run, updatedAt: '2026-12-25T00:00:00.000Z' })
        await Promise.resolve()
      })
      expect(field.value).toBe('Keep editing')
      expect(document.activeElement).toBe(field)
    } finally {
      vi.useRealTimers()
    }
  })

  it('surfaces a stale refresh failure and disables further actions', async () => {
    const run = makeRun({ status: 'running' })
    const inspect = vi.fn()
      .mockResolvedValueOnce(run)
      .mockRejectedValue(new Error('offline'))
    await render(createElement(HeliosRunCard, {
      node: { data: { runId: run.id } }, execute: vi.fn(), inspect, sessionId: run.sessionId, t,
    } as never))
    await act(async () => { await Promise.resolve() })
    await click(button(t('card.inspect')))
    await click(button(t('card.action.cancelRun')))
    await click(button(t('card.cancel.confirm')))
    await act(async () => { await Promise.resolve() })
    const alert = container.querySelector<HTMLElement>('.helios-notice[role="alert"]')!
    expect(alert.textContent).toContain('offline')
    expect(button(t('card.action.cancelRun')).disabled).toBe(true)
  })

  it('does not fabricate a card when the Remote API is unavailable', async () => {
    await render(createElement(HeliosRunCard, {
      node: { data: { runId: 'run-missing' } }, execute: vi.fn(), sessionId: 'session-1', t,
    } as never))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(t('center.error.remoteUnavailable'))
  })

  it('uses one named workspace at a time while keeping stage artifacts selectable', async () => {
    const run = makeRun({ status: 'running', currentStage: 'development' })
    await render(createElement(HeliosRunCardContent, { run, execute: vi.fn(), t }))

    expect(container.querySelector('.helios-run-workspace')).not.toBeNull()
    expect(container.querySelector('.helios-delivery-overview')).not.toBeNull()
    expect(container.querySelector('.helios-stage-list')).toBeNull()
    await click(button(t('card.plan')))
    expect(container.querySelector('.helios-delivery-overview')).toBeNull()
    expect(container.querySelector('.helios-stage-list')).not.toBeNull()

    const design = [...container.querySelectorAll<HTMLButtonElement>('.helios-stage')]
      .find(item => item.getAttribute('aria-label')?.startsWith(`${t('stage.design')} `))!
    await click(design)

    expect(design.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector('.helios-output')?.getAttribute('aria-label')).toBe(t('card.output.aria', { stage: t('stage.design') }))
  })

  it('renders Markdown through the host Factory and displays finding code excerpts', async () => {
    const run = waitingRun()
    const output = run.stages.design!.history[0]!.output!
    output.artifact = '# Approved design\n\n```ts\nconst ready = true\n```'
    output.findings = [{ severity: 'high', message: 'Zero divisor returns NaN', file: 'src/a.ts', line: 42, code: 'return total / count' }]
    const factory = vi.fn((_name: string, props: { text: string }) => <div className="host-markdown"><h1>Approved design</h1><code>{props.text}</code></div>)
    await render(<HeliosRunCardContent run={run} t={t} execute={vi.fn()} renderFactorySlot={factory as unknown as RenderFactorySlot} />)
    await click(button(t('card.plan')))
    expect(container.querySelector('.helios-output')).not.toBeNull()
    expect(factory).toHaveBeenCalledWith('conversation.chat.reasoning.content', { text: output.artifact, running: false }, { fallback: expect.anything() })
    expect(container.querySelector('.helios-markdown .host-markdown h1')?.textContent).toBe('Approved design')
    expect(container.querySelector('.helios-markdown')?.getAttribute('role')).toBe('region')
    expect(container.querySelector('.helios-finding-code')?.textContent).toBe('return total / count')
    expect(container.querySelector('.helios-finding-content')?.textContent).toContain('src/a.ts:42')
  })

  it('renders the completed delivery summary as Markdown without changing its source', async () => {
    const run = deliveryRun()
    const factory = vi.fn((_name: string, props: { text: string }) => <div className="host-summary"><h1>Rendered summary</h1><code>{props.text}</code></div>)
    await render(<HeliosRunCardContent run={run} t={t} execute={vi.fn()} renderFactorySlot={factory as unknown as RenderFactorySlot} />)
    await click(button(t('card.overview')))
    expect(factory).toHaveBeenCalledWith('conversation.chat.reasoning.content', expect.objectContaining({ text: expect.stringContaining('# Run result summary'), running: false }), { fallback: expect.anything() })
    expect(container.querySelector('.helios-delivery-summary .host-summary h1')?.textContent).toBe('Rendered summary')
    expect(container.querySelector('.helios-delivery-summary .helios-markdown')?.getAttribute('aria-label')).toBe(t('card.summary.content'))
  })

  it('keeps a readable plain-text fallback when the host Markdown Factory is unavailable', async () => {
    await render(<MarkdownArtifact text="# Fallback" ariaLabel="Fallback artifact" />)
    expect(container.querySelector('.helios-markdown-fallback')?.textContent).toBe('# Fallback')
    expect(container.querySelector('[aria-label="Fallback artifact"]')).not.toBeNull()
  })

  it('keeps an independent plaintext fallback beside a crashed host Factory', async () => {
    const factory = vi.fn(() => <div data-factory-error="conversation.chat.reasoning.content" />)
    await render(<MarkdownArtifact text="# Still readable" ariaLabel="Recovered artifact" renderFactorySlot={factory as unknown as RenderFactorySlot} />)
    expect(container.querySelector('[data-factory-error]')).not.toBeNull()
    expect(container.querySelector('.helios-markdown > .helios-markdown-fallback')?.textContent).toBe('# Still readable')
  })

  it('promotes severe findings and reports how many severe items are collapsed', async () => {
    const run = waitingRun()
    run.stages.design!.history[0]!.output!.findings = [
      { severity: 'medium', message: 'medium first', file: 'src/m.ts', code: 'medium()' },
      { severity: 'high', message: 'high second', file: 'src/h.ts', line: 2, code: 'high()' },
      { severity: 'critical', message: 'critical third', file: 'src/c.ts', line: 3, code: 'critical()' },
      { severity: 'high', message: 'high fourth', file: 'src/h2.ts', line: 4, code: 'high2()' },
    ]
    await render(<HeliosRunCardContent run={run} t={t} execute={vi.fn()} />)
    await click(button(t('card.plan')))
    const visibleList = [...container.querySelectorAll('.helios-finding-list')].find(list => !list.classList.contains('helios-details-body'))!
    const visible = [...visibleList.children]
    expect(visible[0]?.textContent).toContain('critical third')
    expect(visible[1]?.textContent).toContain('high second')
    expect(container.textContent).toContain(t('card.output.moreFindingsWithSeverity', { count: 2, critical: 1 }))
  })

  it('previews design side effects and the enabled route, not a nonexistent rejection path', async () => {
    const run = waitingRun()
    delete run.workflow.stages.design!.rejectTo
    run.workflow.stages.development!.enabled = false
    run.spec = { sources: [{ kind: 'interface-doc', ref: 'doc-42', title: '', status: 'ok', reason: '', revision: '' }],
      metadata: {}, sections: [], blankSections: [], decisionTables: 0, findings: [], checkedAt: run.updatedAt }
    run.stages.design!.history[0]!.output!.interfaces = [interfaceEndpointSchema.parse({ name: 'list', method: 'GET', path: '/orders' })]
    const execute = vi.fn()
    await render(<HeliosRunCardContent {...{ run, t, execute }} />)
    const decision = container.querySelector('.helios-decision')!
    expect(decision.textContent).toContain(t('decision.design'))
    expect(decision.textContent).toContain(t('decision.publish', { count: 1, target: 'doc-42' }))
    expect(decision.textContent).toContain('GET /orders')
    expect(decision.textContent).toContain(t('decision.next', { stage: t('stage.review') }))
    expect(decision.textContent).toContain(t('decision.unavailable'))
    expect(decision.querySelector('.helios-decision-sections')).toBeNull()
    expect([...container.querySelectorAll('button')].some(item => item.textContent === t('card.action.rejectRework'))).toBe(false)
    expect(execute).not.toHaveBeenCalled()
  })

  it('groups approval summary, risk, tasks and next steps into scannable regions', async () => {
    const run = waitingRun()
    run.risk = { level: 'L4', reasons: ['access'] }
    run.tasks = [{ id: 'T001', title: 'Implement the V2 request', detail: '', acceptance: ['AC-001'], ends: ['service'], dependsOn: [] }]
    await render(<HeliosRunCardContent {...{ run, t, execute: vi.fn() }} />)
    const decision = container.querySelector('.helios-decision')!
    expect(decision.querySelector('.helios-decision-hero-copy')?.textContent).toContain(t('decision.design'))
    expect(decision.querySelector('.helios-decision-risk')?.getAttribute('data-level')).toBe('L4')
    expect(decision.querySelector('.helios-decision-task-list li')?.textContent).toContain('Implement the V2 request')
    expect(decision.querySelector('.helios-decision-task-list li')?.textContent).toContain('AC-001')
    expect(decision.querySelector('.helios-decision-after')).not.toBeNull()
    expect(container.querySelector('.helios-run-workspace')).not.toBeNull()
    expect(container.querySelector('.helios-output')).toBeNull()
    expect(container.querySelector('.helios-stage-list')).toBeNull()
    const expand = decision.querySelector<HTMLDetailsElement>('.helios-decision-expand')!
    expect(expand.open).toBe(false)
    expect(expand.querySelector('summary')?.textContent).toBe(t('decision.details', { count: 1 }))
    expect(decision.querySelector<HTMLDetailsElement>('.helios-decision-risk')?.open).toBe(false)
    await click(expand.querySelector('summary')!)
    expect(expand.open).toBe(true)
    await click(button(t('card.plan')))
    expect(container.querySelector('.helios-stage-list')).not.toBeNull()
    expect(container.querySelector('.helios-output')?.textContent).toContain(t('card.output.previewArtifact'))
  })

  it('opens the current stage document from the plan workspace without approval actions', async () => {
    const run = waitingRun()
    const open = vi.fn(async () => {})
    await render(<ArtifactOpen.Provider value={open}><HeliosRunCardContent {...{ run, t, execute: vi.fn() }} /></ArtifactOpen.Provider>)

    await click(button(t('card.plan')))
    const trigger = container.querySelector<HTMLButtonElement>('.helios-artifact-open')!
    expect(container.querySelector('.helios-run-approval')).toBeNull()
    await click(trigger)
    expect(open).toHaveBeenCalledWith(run.sessionId, run.id, 'design', 1)
  })

  it('keeps severe findings and deferred acceptance visible outside the collapsed details', async () => {
    const run = waitingRun()
    const output = run.stages.design!.history[0]!.output!
    output.findings = [{ severity: 'high', message: 'Unsafe request', file: 'src/api.ts', line: 7, code: 'fetch(url)' }]
    output.acceptanceCriteria = [{ id: 'AC-001', text: 'Verify in the browser', status: 'deferred', evidence: [] }]
    await render(<HeliosRunCardContent {...{ run, t, execute: vi.fn() }} />)
    const decision = container.querySelector('.helios-decision')!
    expect(decision.querySelector('.helios-decision-urgent')?.textContent).toContain(t('card.approval.highFindings', { count: 1 }))
    expect(decision.querySelector('.helios-decision-urgent')?.textContent).toContain(t('card.approval.deferred', { criteria: 'AC-001' }))
    expect(decision.querySelector('.helios-decision-expand')).toBeNull()
  })

  it('does not approve past changed clarification choices or carry them across versions', async () => {
    const run = waitingRun()
    run.clarifications = [{ id: 'CL-1', question: 'Which?', options: ['a', 'b'], default: 'a', status: 'assumed', answer: '' }]
    const execute = vi.fn()
    await render(<HeliosRunCardContent {...{ run, t, execute }} />)
    const questions = container.querySelector('section.helios-preflight')!
    const feedback = container.querySelector('textarea')!
    expect(questions.compareDocumentPosition(feedback) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await change(container.querySelector('section.helios-preflight select')!, 'b')
    expect(container.textContent).toContain(t('decision.unsaved'))
    expect(button(t('card.approve.continue')).disabled).toBe(true)
    await click(button(t('stage.testing')))
    expect([...container.querySelectorAll('button')].some(item => item.textContent === t('card.approve.continue'))).toBe(false)
    await click(button(t('card.output.backToCurrent')))
    expect(button(t('card.approve.continue')).disabled).toBe(true)
    await render(<HeliosRunCardContent run={{ ...run, approvalToken: 'next' }} t={t} execute={execute} />)
    expect(container.textContent).toContain(t('card.approval.reviewAgain'))
    await click(button(t('card.output.backToLatest')))
    expect(button(t('card.approve.continue')).disabled).toBe(false)
    expect(execute).not.toHaveBeenCalled()
  })

  it('labels clarification regeneration explicitly and preserves the versioned Host command', async () => {
    const run = waitingRun()
    run.clarifications = [{ id: 'CL-1', question: 'Which?', options: ['a', 'b'], default: 'a', status: 'assumed', answer: '' }]
    const execute = vi.fn(async () => {})
    const onRefresh = vi.fn(async () => {})
    await render(<HeliosRunCardContent {...{ run, t, execute, onRefresh }} />)
    expect(button(t('card.clarify.confirm')).textContent).toBe(t('card.clarify.confirm'))
    await change(container.querySelector('section.helios-preflight select')!, 'b')
    expect(button(t('card.approve.continue')).disabled).toBe(true)
    await click(button(t('card.clarify.rework')))
    expect(execute).toHaveBeenCalledWith(run.sessionId, `/helios clarify --run ${run.id} --confirm design-v1 --rework {"CL-1":"b"}`)
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(container.querySelector('.helios-decision-workspace'))
  })

  it('links to actual checks and change evidence, then restores the same approval without submitting', async () => {
    const run = deliveryRun()
    run.status = 'waiting_approval'
    run.approvalToken = 'v2'
    run.workflow.stages.development!.on.completed = 'review'
    const output = waitingRun().stages.design!.history[0]!.output!
    const repositoryRevisions = { '/repo': run.repositoryTargets[0]!.deliveryHead! }
    run.stages.review!.history = [makeExecution(1, { repositoryRevisions, output: { ...output, outcome: 'approved' } })]
    run.stages.testing!.history = [1, 2].map(attempt => makeExecution(attempt, { repositoryRevisions, output: {
      ...output, outcome: 'passed', artifact: `version ${attempt}`, coverage: { cells: [{ end: 'service', decision: 'change', reason: 'API' }] },
      checks: [{ name: 'API smoke', status: 'passed', command: 'npm test' }],
    } }))
    const execute = vi.fn()
    await render(<HeliosRunCardContent {...{ run, t, execute }} />)
    const decision = container.querySelector('.helios-decision')!
    expect(decision.textContent).toContain(t('decision.final'))
    expect(decision.textContent).toContain(t('decision.match'))
    expect(decision.textContent).toContain(t('decision.pending'))
    expect(decision.textContent).toContain('+1 −1')
    expect(container.textContent).not.toContain(t('card.integration.fastForward'))
    expect(button(t('card.approve.complete'))).toBeDefined()
    expect(container.querySelector('.helios-output')).toBeNull()
    await click(button(t('decision.compare', { from: 1, to: 2 })))
    expect(decision.querySelector('ins')?.textContent).toContain('version 2')
    await click(button(t('stage.testing')))
    expect(container.querySelector('.helios-output')).not.toBeNull()
    expect(document.activeElement?.closest('details[open]')?.textContent, document.activeElement?.outerHTML).toContain('npm test')
    await click(button(t('stage.development')))
    expect(container.querySelector('.helios-changes')).not.toBeNull()
    expect(container.textContent).not.toContain(t('card.approve.complete'))
    await click(button(t('card.output.backToCurrent')))
    expect(document.activeElement).toBe(container.querySelector('.helios-decision-workspace'))
    expect(button(t('card.approve.complete')).disabled).toBe(false)
    expect(execute).not.toHaveBeenCalled()
  })

  it('distinguishes per-repository version gaps and does not claim an isolated handoff for unchanged or direct work', async () => {
    const run = deliveryRun()
    run.status = 'waiting_approval'
    run.approvalToken = 'v2'
    const output = waitingRun().stages.design!.history[0]!.output!
    const first = run.repositoryTargets[0]!
    first.deliveryHead = first.deliveryBase!
    run.repositoryTargets.push({ ...first, sourcePath: '/api', path: '/api-tree', deliveryHead: '3'.repeat(40), deliveryBase: '3'.repeat(40) })
    const review = { '/repo': first.deliveryHead, '/api': '3'.repeat(40) }
    const tests: Record<string, string> = { ...review, '/api': '4'.repeat(40) }
    run.stages.review!.history = [makeExecution(1, { repositoryRevisions: review, output: { ...output, outcome: 'approved' } })]
    run.stages.testing!.history = [makeExecution(1, { repositoryRevisions: tests, output: { ...output, outcome: 'passed' } })]
    const show = async () => {
      await render(<HeliosRunCardContent run={structuredClone(run)} t={t} execute={vi.fn()} />)
      return container.querySelector('.helios-decision')!.textContent!
    }
    const stale = await show()
    expect(stale).toContain(t('decision.stale'))
    expect(stale).toContain(t('verification.stale'))
    expect(stale).toContain(t('decision.partial'))
    expect(stale).not.toContain(t('decision.pending'))
    delete tests['/api']
    expect(await show()).toContain(t('decision.unknown'))
    tests['/api'] = review['/api']
    expect(await show()).toContain(t('decision.match'))
    run.repositoryTargets = [{ sourcePath: '/repo', path: '/repo', isolated: false }]
    delete run.changes
    const direct = await show()
    expect(direct).toContain(t('decision.original'))
    expect(direct).toContain(t('card.scopePending'))
    expect(direct).not.toContain(t('decision.match'))
  })

  it('starts with a single inspection action, compares design versions and guards historical decisions', async () => {
    const run = waitingRun()
    run.risk = { level: 'L4', reasons: ['access'] }
    const first = run.stages.design!.history[0]!
    run.stages.design!.history.push({ ...first, attempt: 2, output: { ...first.output!, artifact: 'New design' } })
    const execute = vi.fn()
    await render(createElement(HeliosRunCardContent, { run, execute, compact: true, t }))
    expect(container.querySelector('.helios-compact-progress')).not.toBeNull()
    expect(container.querySelector('.helios-delivery-overview')).toBeNull()
    expect(container.querySelector('.helios-compact-footer-meta')?.textContent).toContain(t('card.risk'))
    expect(container.querySelector('.helios-output')).toBeNull()
    expect(container.querySelector('.helios-action-bar')).toBeNull()
    await click(button(t('card.decide')))
    expect(container.textContent).toContain('L4')
    await click(button(t('comparison.title', { from: 1, to: 2 })))
    expect(container.querySelector('ins')?.textContent).toContain('New design')
    await click(button(t('stage.testing')))
    expect(container.textContent).not.toContain(t('card.approve.continue'))
    expect(container.textContent).toContain(t('card.noSteps'))
    await click(button(t('card.output.backToCurrent')))
    expect(button(t('card.approve.continue')).disabled).toBe(false)
    await click(button(t('stage.testing')))
    await click(button(t('card.output.backToCurrent')))
    expect(document.activeElement).toBe(container.querySelector('.helios-decision-workspace'))
    await click(button(t('card.log')))
    expect(container.querySelector('details[tabindex="-1"]')?.hasAttribute('open')).toBe(true)
    await click(button(t('card.hideDetails')))
    expect(container.querySelector('.helios-output')).toBeNull()
    expect(execute).not.toHaveBeenCalled()
  })

  it('offers revalidation, not apply, after a skipped test and shows the real destination', async () => {
    const run = deliveryRun()
    run.workflow.stages.development!.on.completed = 'review'
    run.stages.testing!.skip = { at: run.updatedAt, target: '@complete' }
    run.repositoryTargets[0]!.baseBranch = 'old-base'
    run.stages.requirements!.history.push(makeExecution(1, { output: {
      ...waitingRun().stages.design!.history[0]!.output!,
      acceptanceCriteria: [{ id: 'AC-001', text: 'Open the changed page', status: 'pending', evidence: [] }],
    } }))
    const execute = vi.fn()
    await render(createElement(HeliosRunCardContent, { run, execute, compact: true, t }))
    expect(container.querySelector('.helios-compact-progress')).not.toBeNull()
    expect(container.querySelector('.helios-delivery-overview')).toBeNull()
    expect(container.textContent).not.toContain('old-base')
    expect(container.textContent).toContain(t('status.needsVerification'))
    expect(runCenterItem(run).attentionKind).toBe('verify')
    await click(button(t('card.inspectChecks')))
    expect(container.querySelector('.helios-changes')).not.toBeNull()
    expect(container.querySelector('.helios-delivery-overview')).toBeNull()
    expect(container.textContent).toContain('main')
    expect(container.textContent).toContain('Open the changed page')
    expect(button(t('card.integration.fastForward')).disabled).toBe(true)
    await click(button(t('card.integration.retryChecks')))
    expect(execute).not.toHaveBeenCalled()
    await click(button(t('card.integration.retryChecksConfirm')))
    expect(execute).toHaveBeenCalledWith(run.sessionId, `/helios revalidate --run ${run.id} --confirm ${run.deliveryToken}`)
  })

  it('keeps verification visible and opens the collapsed summary if copying fails', async () => {
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    await render(createElement(HeliosRunCardContent, { run, execute: vi.fn(), t }))
    const summary = container.querySelector('.helios-delivery-summary')!
    const details = summary.querySelector('details')!
    expect(details.open).toBe(false)
    expect(summary.querySelector('[role="status"]')?.textContent).toContain(t('verification.not_run'))
    await click(button(t('card.summary.copy')))
    expect(details.open).toBe(true)
    expect(summary.querySelector('[role="alert"]')?.textContent).toContain(t('card.summary.copyFailed'))
    expect(summary.querySelector('.helios-summary-source pre')?.textContent).toContain('# Run result summary')
    expect(summary.querySelector('.helios-summary-source pre')?.getAttribute('aria-label')).toBe(t('card.summary.sourceAria'))
  })

  it('directs users to full details instead of offering decisions on a truncated card', async () => {
    const run = waitingRun()
    delete run.approvalToken
    await render(createElement(HeliosRunCardContent, { run, execute: vi.fn(), t }))
    expect(container.textContent).toContain(t('card.approval.noToken'))
    expect(container.querySelector('textarea')).toBeNull()
    expect(container.textContent).not.toContain(t('card.approve.continue'))
    expect([...container.querySelectorAll('button')].some(item => item.textContent === t('card.action.rejectRework'))).toBe(false)
  })

  it('approves the pinned run and requires feedback before rejection', async () => {
    const run = waitingRun()
    const execute = vi.fn(async () => {})
    await render(createElement(HeliosRunCardContent, { run, execute, t }))
    const reject = button(t('card.action.rejectRework'))
    expect(reject.disabled).toBe(true)

    await click(button(t('card.approve.continue')))
    expect(execute).toHaveBeenNthCalledWith(1, run.sessionId, `/helios approve --run ${run.id} --confirm design-v1`)

    const feedback = container.querySelector('textarea')!
    await change(feedback, 'Revise the error handling')
    expect(reject.disabled).toBe(false)
    await click(reject)
    expect(execute).toHaveBeenNthCalledWith(2, run.sessionId, `/helios reject --run ${run.id} --confirm design-v1 Revise the error handling`)
  })

  it('hides both decisions on history and requires a separate review after a version update', async () => {
    const run = waitingRun()
    const execute = vi.fn(async () => {})
    run.stages.design!.history.push({ ...run.stages.design!.history[0]!, attempt: 2 })
    await render(createElement(HeliosRunCardContent, { run, execute, t }))
    await change(container.querySelector('textarea')!, 'old draft')
    await click(button(t('card.plan')))
    await change(container.querySelector<HTMLSelectElement>(`select[aria-label="${t('card.output.selectAttempt')}"]`)!, '1')
    expect(container.textContent).not.toContain(t('card.approve.continue'))
    expect([...container.querySelectorAll('button')].some(item => item.textContent === t('card.action.rejectRework'))).toBe(false)
    await click(button(t('card.output.backToLatest')))
    expect(button(t('card.approve.continue')).disabled).toBe(false)
    expect(container.querySelector('textarea')?.value).toBe('old draft')
    await render(createElement(HeliosRunCardContent, { run: { ...run, approvalToken: 'new-version' }, execute, t }))
    expect(container.textContent).toContain(t('card.approval.reviewAgain'))
    expect(container.querySelector('textarea')?.value).toBe('')
    await click(button(t('card.output.backToLatest')))
    expect(execute).not.toHaveBeenCalled()
    await click(button(t('card.approve.continue')))
    expect(execute).toHaveBeenCalledWith(run.sessionId, `/helios approve --run ${run.id} --confirm new-version`)
  })

  it('surfaces command failures instead of clearing the feedback', async () => {
    const run = waitingRun()
    const execute = vi.fn(async () => { throw new Error('remote approval failed') })
    await render(createElement(HeliosRunCardContent, { run, execute, t, initialFeedback: 'Keep this feedback' }))
    await click(button(t('card.approve.continue')))
    expect(container.textContent).toContain('remote approval failed')
    expect(container.querySelector('textarea')?.value).toBe('Keep this feedback')
  })

  it('keeps cancellation diagnostics in run history instead of presenting them as a new error', async () => {
    const run = makeRun({ status: 'cancelled', currentStage: 'design' })
    run.error = 'Agent stopped with aborted: the run was cancelled'
    await render(createElement(HeliosRunCardContent, { run, execute: vi.fn(), t }))

    expect(container.querySelector('.helios-notice[role="alert"]')?.textContent ?? '').not.toContain('Agent stopped')
    await click(button(t('card.log')))
    expect(container.querySelector('.helios-run-diagnostic')?.textContent).toBe(run.error)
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
    expect(container.textContent).toContain(t('recovery.skip.confirmExplain', { target: t('card.target.complete') }))
    await click(button(t('recovery.skip.confirm')))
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
    await click(button(t('card.log')))
    const text = container.textContent ?? ''
    expect(text).toContain('User role')
    expect(text).toContain('Frontend')
    expect(text).toContain('Base branch')
    expect(text).toContain('release/260100')
    await click(button(t('card.code')))
    expect(container.textContent).toContain('Based on branch release/260100')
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
      bootstrap: {
        protocolVersion: 1,
        status: 'passed',
        profileDigest: 'a'.repeat(64),
        plannedAt: run.updatedAt,
        copyRules: [{ pattern: '.env.local', required: true, mode: 'missing' }],
        initPlan: {
          commandDigest: 'b'.repeat(64),
          envKeys: ['API_TOKEN'],
          cwd: 'worktree',
          timeoutMs: 1000,
          shell: false,
        },
        copiedFiles: [{ pattern: '.env.local', path: '.env.local', bytes: 12, sha256: 'c'.repeat(64) }],
        skipped: [],
        initResult: { command: ['npm', 'ci'], status: 'passed', durationMs: 1000 },
        warnings: [],
        startedAt: run.updatedAt,
        endedAt: run.updatedAt,
      },
    }]
    await render(createElement(HeliosRunCardContent, { run, execute: vi.fn(async () => {}), t }))
    await click(button(t('card.code')))
    const text = container.textContent ?? ''
    expect(text).toContain('1 ignored files copied')
    expect(text).toContain('initialization passed')
    expect(text).toContain(t('card.repository.bootstrap', { digest: 'a'.repeat(12), status: 'pinned' }))
    expect(text).toContain('API_TOKEN')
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
    set: vi.fn(async (field: string, next: unknown) => Reflect.set(value, field, next)),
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

  it('supports keyboard navigation and linked panels for repository add modes', async () => {
    const { form } = settingsHarness()
    const discoverRepositories = vi.fn(async () => ({ repositories: [], warnings: [] }))
    await render(createElement(HeliosSettings, { form, t, discoverRepositories }))
    await click(button(t('settings.tabs.repositories')))
    await click(button(t('settings.repositories.addRepository')))
    const tablist = container.querySelector<HTMLElement>(`[role="tablist"][aria-label="${t('settings.repositories.addMode')}"]`)!
    const discoverTab = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === t('settings.repositories.discover'))!
    const manualTab = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === t('settings.repositories.manual'))!
    expect(discoverTab.tabIndex).toBe(0)
    expect(manualTab.tabIndex).toBe(-1)
    expect(document.getElementById(discoverTab.getAttribute('aria-controls')!)?.getAttribute('role')).toBe('tabpanel')
    expect(container.querySelector(`input[aria-label="${t('settings.repositories.name')}"]`)).toBeNull()

    await act(async () => { tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(manualTab.tabIndex).toBe(0)
    expect(manualTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(manualTab)
    expect(document.getElementById(manualTab.getAttribute('aria-controls')!)?.getAttribute('role')).toBe('tabpanel')
    expect(container.querySelector(`input[aria-label="${t('settings.repositories.name')}"]`)).not.toBeNull()

    await act(async () => { tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
    expect(discoverTab.getAttribute('aria-selected')).toBe('true')
    await act(async () => { tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    expect(manualTab.getAttribute('aria-selected')).toBe('true')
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
    defaultRole: options.defaultRole === undefined ? 'frontend' as const : options.defaultRole,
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
  const branches = vi.fn<SessionInputsProps['branches']>(async () => ({
    currentBranch: 'main', branches: ['main', 'release/260100'], repository: '/app', workspace: '/app/web',
    checkedBranch: state.baseBranch, baseline: state.baseBranch ? 'verified' : 'unknown', configuration: 'valid', isolation: 'required', truncated: false,
    diagnostics: {
      node: 'v24.9.0', dshRemote: 'ready', sandbox: 'unverified', untrustedCount: 1,
      integrations: [
        { id: 'requirementsPackage', state: 'review' },
        { id: 'interfacePublish', state: 'preview' },
      ],
    },
  }))
  const props: SessionInputsProps = {
    sessionId,
    useSessions,
    load,
    save,
    branches,
    t,
  }
  return { props, load, save, state, branches }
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

  it('guides a first run without silently picking the current checkout or saving on inspect', async () => {
    const { props, save, branches } = sessionInputsHarness({ defaultRole: null, baseBranch: null })
    await render(createElement(HeliosSessionInputs, props))
    const [role, branch] = container.querySelectorAll('select')
    const check = button(t('startInputs.chooseRole'))
    await click(check)
    const dialog = container.querySelector('dialog')!
    expect(dialog.open).toBe(true)
    expect(dialog.textContent).toContain('/app/web')
    expect(dialog.textContent).toContain(t('startInputs.roleHint'))
    expect(dialog.textContent).toContain(t('startInputs.branchHint'))
    expect(dialog.textContent).toContain(t('startInputs.example'))
    expect(dialog.textContent).toContain(t('startInputs.diagnostics.title'))
    expect(dialog.textContent).toContain('v24.9.0')
    expect(dialog.textContent).toContain(t('startInputs.diagnostics.dshReady'))
    expect(dialog.textContent).toContain(t('startInputs.diagnostics.state.review'))
    expect(dialog.textContent).toContain(t('startInputs.diagnostics.state.preview'))
    expect(dialog.textContent).toContain(t('startInputs.diagnostics.sandboxUnverified'))
    expect(dialog.textContent).toContain(t('startInputs.diagnostics.note'))
    expect(branch!.value).toBe('')
    expect(save).not.toHaveBeenCalled()
    await act(async () => { dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(document.activeElement).toBe(check)
    await change(role!, 'backend')
    expect(check.textContent).toContain(t('startInputs.chooseBranch'))
    await change(branch!, 'release/260100')
    expect(branches).toHaveBeenCalledTimes(3)
    expect(check.textContent).toContain(t('startInputs.verified'))
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('keeps a missing branch identifiable, never treats a failed or unrelated check as proof', async () => {
    const { props, save, branches } = sessionInputsHarness({ baseBranch: 'gone' })
    const initial = await branches('session-1')
    branches.mockResolvedValueOnce({ ...initial, baseline: 'missing' }).mockRejectedValueOnce(new Error('private path'))
      .mockResolvedValueOnce({ ...initial, checkedBranch: 'main' }).mockResolvedValueOnce({ ...initial, truncated: true })
    await render(createElement(HeliosSessionInputs, props))
    const select = container.querySelectorAll('select')[1]!
    expect(select.value).toBe('gone')
    expect(select.selectedOptions[0]?.disabled).toBe(true)
    expect(select.selectedOptions[0]?.textContent).toContain(t('startInputs.missing'))
    await click(button(t('startInputs.missing')))
    expect(container.textContent).not.toContain('private path')
    expect(container.querySelector('dialog')?.textContent).toContain(t('startInputs.readHint'))
    expect(select.selectedOptions[0]?.textContent).toContain(t('startInputs.unknown'))
    await click(button(t('startInputs.refreshBranches')))
    expect(container.querySelector('dialog')?.textContent).toContain(t('startInputs.tip.unknown'))
    await click(button(t('startInputs.refreshBranches')))
    expect(container.querySelector('dialog')?.textContent).toContain(t('startInputs.limit'))
    expect(container.querySelector('dialog')?.textContent).toContain(t('startInputs.tip.verified'))
    expect(save).not.toHaveBeenCalled()
  })

  it.each([
    [{ isolation: 'off' }, 'startInputs.direct', 'startInputs.mode.off'],
    [{ isolation: 'optional' }, 'startInputs.optional', 'startInputs.mode.optional'],
    [{ isolation: 'off', baseline: 'mismatch' }, 'startInputs.mismatch', 'startInputs.tip.mismatch'],
    [{ repository: null, branches: [] }, 'startInputs.noRepo', 'startInputs.repoHint'],
    [{ configuration: 'invalid' }, 'startInputs.configError', 'startInputs.config.invalid'],
    [{ configuration: 'review' }, 'startInputs.reviewConfig', 'startInputs.config.review'],
  ] as const)('shows the warning before opening the guide: %s', async (patch, status, hint) => {
    const { props, branches } = sessionInputsHarness()
    const initial = await branches('session-1')
    branches.mockResolvedValue({ ...initial, ...patch, branches: 'branches' in patch ? [] : initial.branches })
    await render(createElement(HeliosSessionInputs, props))
    const trigger = button(t(status))
    expect(trigger.getAttribute('aria-label')).toContain(t('startInputs.guide'))
    expect(trigger.dataset.warning).toBe('true')
    await click(trigger)
    expect(container.querySelector('dialog')?.textContent).toContain(t(hint))
  })

  it('does not leak a late save across sessions or keep its dialog open', async () => {
    const first = sessionInputsHarness()
    const second = sessionInputsHarness({ sessionId: 'two', baseBranch: null })
    let resolve!: (value: typeof first.state) => void
    first.save.mockReturnValueOnce(new Promise(done => { resolve = done }))
    await render(createElement(HeliosSessionInputs, first.props))
    await change(container.querySelectorAll('select')[1]!, 'release/260100')
    await click(button(t('startInputs.saving')))
    await render(createElement(HeliosSessionInputs, second.props))
    await act(async () => resolve({ ...first.state, baseBranch: 'release/260100' }))
    expect(container.querySelector('dialog')).toBeNull()
    expect(container.querySelectorAll('select')[1]?.value).toBe('')
    expect(second.save).not.toHaveBeenCalled()
    expect(first.branches).toHaveBeenCalledTimes(1)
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
    await click(button(t('startInputs.back')))

    const saveFail = sessionInputsHarness({ role: 'frontend' })
    await render(createElement(HeliosSessionInputs, saveFail.props))
    await settleSessionMode()
    saveFail.save.mockRejectedValueOnce(new Error('write failed'))
    await change(container.querySelectorAll('select')[0]!, 'backend')
    await settleSessionMode()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('write failed')
    expect(container.querySelectorAll('select')[0]?.value).toBe('frontend')
    expect(container.querySelectorAll('select')[0]?.disabled).toBe(true)
    await click(button(t('startInputs.retry')))
    expect(saveFail.save).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll('select')[0]?.disabled).toBe(false)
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
  run.workflow.stages.development!.on.completed = '@complete'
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
  run.deliveryToken = 'a'.repeat(64)
  return run
}

describe('delivery integration DOM interactions', () => {
  it.each(['merge', 'rebase'] as const)('reuses branch-aware confirmation to retry a failed %s', async action => {
    const run = deliveryRun()
    run.integration = { status: 'failed', action, attempt: 1, conflicts: [], fixAttempts: [] }
    const onSend = vi.fn()
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend, t }))
    await click(button(t(action === 'merge' ? 'card.integration.retryMerge' : 'card.integration.retryRebase')))
    expect(onSend).not.toHaveBeenCalled()
    await click(button(t(action === 'merge' ? 'card.integration.mergeConfirm' : 'card.integration.rebaseConfirm')))
    expect(onSend).toHaveBeenCalledWith(action === 'merge' ? `/helios merge --confirm ${run.deliveryToken}` : `/helios rebase main --confirm ${run.deliveryToken}`)
  })

  it('keeps rollback material until explicit recovery, without a retry shortcut', async () => {
    const run = deliveryRun()
    run.integration = { status: 'failed', action: 'merge', attempt: 1, conflicts: [], fixAttempts: [],
      rollback: { attempted: true, complete: false, errors: ['interrupted'] } }
    const onSend = vi.fn()
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend, t }))
    expect(container.textContent).not.toContain(t('card.integration.retryMerge'))
    expect([...container.querySelectorAll('button')].some(item => item.textContent === t('card.integration.discard'))).toBe(false)
    await click(button(t('card.integration.recover')))
    expect(onSend).not.toHaveBeenCalled()
    await click(button(t('card.integration.abortConfirm')))
    expect(onSend).toHaveBeenCalledWith(`/helios abort --confirm ${run.deliveryToken}`)
  })

  it('offers discard but not apply for cancelled delivery previews', async () => {
    const run = deliveryRun()
    run.status = 'cancelled'
    const onSend = vi.fn()
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend, t }))
    expect(container.textContent).not.toContain(t('card.integration.fastForward'))
    await click(button(t('card.integration.discard')))
    await click(button(t('card.integration.discardConfirm')))
    expect(onSend).toHaveBeenCalledWith(`/helios discard --confirm ${run.deliveryToken}`)
  })

  it('requires confirmation before applying or discarding a delivery', async () => {
    const run = deliveryRun()
    const onSend = vi.fn()
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend, t }))

    await click(button(t('card.integration.fastForward')))
    expect(onSend).not.toHaveBeenCalled()
    await click(button(t('card.integration.mergeConfirm')))
    expect(onSend).toHaveBeenNthCalledWith(1, `/helios merge --confirm ${run.deliveryToken}`)

    await click(button(t('card.integration.discard')))
    await click(button(t('card.cancel.dismiss')))
    expect(onSend).toHaveBeenCalledTimes(1)
    await click(button(t('card.integration.discard')))
    await click(button(t('card.integration.discardConfirm')))
    expect(onSend).toHaveBeenNthCalledWith(2, `/helios discard --confirm ${run.deliveryToken}`)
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
    expect(onSend).toHaveBeenCalledWith(`/helios rebase release --confirm ${run.deliveryToken}`)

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
      requiresChecks: true,
      recordedAt: run.updatedAt,
    }
    const onSend = vi.fn()
    await render(createElement(DeliveryIntegration, { run, busy: false, onSend, t }))

    await click(button(t('card.integration.revalidate')))
    await click(button(t('card.integration.revalidateConfirm')))
    expect(onSend).toHaveBeenCalledWith(`/helios revalidate --confirm ${run.deliveryToken}`)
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
  it('retains drafts separately by run and approval version across dialog reopen', async () => {
    const { run, driver, store } = centerHarness()
    await render(createElement(RunCenterView, { sessionId: run.sessionId, driver, store, t }))
    const open = async (version: string) => {
      vi.mocked(driver.inspect).mockResolvedValue({ ...run, approvalToken: version })
      await click(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.item.detailAria', { task: run.task })}"]`)!)
      return container.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!
    }
    const close = () => click(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.detail.close')}"]`)!)
    await change(await open('v1'), 'draft for v1')
    await close()
    const second = await open('v2')
    expect(second.value).toBe('')
    await change(second, 'draft for v2')
    await close()
    expect((await open('v1')).value).toBe('draft for v1')
    await close()
    expect((await open('v2')).value).toBe('draft for v2')
  })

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

    expect(container.querySelector('.helios-extra-filters')).toBeNull()
    await click(button(t('center.filters.more')))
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

  it('excludes summaries nested inside closed details from the dialog focus sequence', () => {
    const dialog = document.createElement('div')
    const outer = document.createElement('details')
    const inner = document.createElement('details')
    const summary = document.createElement('summary')
    const button = document.createElement('button')
    summary.textContent = 'Nested preflight'
    inner.append(summary, button)
    outer.append(inner)
    dialog.append(outer)

    expect(exposedForFocus(summary, dialog)).toBe(false)
    expect(exposedForFocus(button, dialog)).toBe(false)
    outer.open = true
    expect(exposedForFocus(summary, dialog)).toBe(true)
    inner.open = true
    expect(exposedForFocus(button, dialog)).toBe(true)
  })

  it('wraps Shift+Tab from the close button to the last visible action', async () => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    const { run, driver, store } = centerHarness()
    await render(createElement(RunCenterView, { sessionId: run.sessionId, driver, store, t }))
    await click(container.querySelector<HTMLButtonElement>('.helios-primary-action')!)

    const close = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.detail.close')}"]`)!
    const last = button(t('card.action.cancelRun'))
    close.focus()
    await act(async () => close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })))
    expect(document.activeElement).toBe(last)
  })

  it('keeps requirement content out of operating-system notifications', async () => {
    const notifications: Array<{ title: string; options: NotificationOptions }> = []
    vi.stubGlobal('Notification', class {
      static permission: NotificationPermission = 'granted'
      constructor(title: string, options: NotificationOptions) { notifications.push({ title, options }) }
    })
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const run = waitingRun()
    clearRunNotificationLedger()
    await render(<HeliosRunCardContent run={{ ...run, status: 'running' }} execute={vi.fn()} t={t} />)
    await render(<HeliosRunCardContent run={run} execute={vi.fn()} t={t} />)

    expect(notifications).toHaveLength(1)
    expect(notifications[0]!.options.body).toBe(t(`stage.${run.currentStage}` as HeliosKey))
    expect(notifications[0]!.options.body).not.toContain(run.task)
  })

  it('deep-links delivery actions to the code workspace and moves initial focus there', async () => {
    const completed = deliveryRun()
    const { driver, store } = centerHarness(completed)
    await render(createElement(RunCenterView, { sessionId: completed.sessionId, driver, store, t }))

    const trigger = container.querySelector<HTMLButtonElement>('.helios-primary-action')!
    await click(trigger)
    expect(container.querySelector('.helios-run-workspace [aria-pressed="true"]')?.textContent).toBe(t('card.code'))
    expect(container.querySelector('.helios-changes')).not.toBeNull()
    expect(container.querySelector('.helios-decision')).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('[data-helios-initial-focus="true"]'))

    await click(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.detail.close')}"]`)!)
    expect(document.activeElement).toBe(trigger)
  })

  it('collapses earlier runs of the same requirement and removes terminal diagnostic summaries', async () => {
    const latest = makeRun({ id: '00000000-0000-4000-8000-000000000101', status: 'cancelled', task: 'Repeated requirement' })
    const older = makeRun({ id: '00000000-0000-4000-8000-000000000102', status: 'cancelled', task: latest.task })
    const other = makeRun({ id: '00000000-0000-4000-8000-000000000103', status: 'cancelled', task: 'Different requirement' })
    const { driver, store } = centerHarness(latest)
    older.identity = latest.identity
    older.preflight = latest.preflight
    other.identity = { ...latest.identity!, requirementId: 'er-other' }
    other.preflight = latest.preflight
    const runs = [latest, older, other].map((run, index) => ({ ...runCenterItem(run), summary: `raw terminal diagnostic ${index}` }))
    driver.query = vi.fn(async () => ({ runs, total: runs.length, truncated: false, workspaces: [], repositories: [] }))
    await render(createElement(RunCenterView, { sessionId: latest.sessionId, driver, store, t }))

    expect(container.querySelectorAll('.helios-run-related')).toHaveLength(2)
    expect(container.textContent).toContain(t('center.item.latestRun'))
    expect(container.textContent).not.toContain('raw terminal diagnostic')
    const disclosure = container.querySelector<HTMLDetailsElement>('.helios-run-related-history')!
    expect(disclosure.open).toBe(false)
    expect(disclosure.querySelector('summary')?.textContent).toBe(t('center.item.olderRuns', { count: 1 }))

    await click(disclosure.querySelector('summary')!)
    expect(disclosure.open).toBe(true)
    expect(disclosure.querySelectorAll('.helios-run-center-card')).toHaveLength(1)
  })

  it('marks an unreadable projected run as a retryable detail failure instead of an unknown delivery', async () => {
    const { run, driver, store } = centerHarness()
    vi.mocked(driver.inspect).mockRejectedValueOnce(new Error(`gateway/internal: Unreadable run snapshot: ${run.id}`))
    await render(createElement(RunCenterView, { sessionId: run.sessionId, driver, store, t }))

    await click(container.querySelector<HTMLButtonElement>('.helios-primary-action')!)
    expect(container.textContent).toContain(t('center.error.unreadable'))
    expect(container.querySelector('.helios-run-center-card-error')?.textContent).toBe(t('center.item.detailFailed'))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    const retry = container.querySelector<HTMLButtonElement>('.helios-primary-action')!
    expect(retry.textContent).toBe(t('action.retry'))

    await click(retry)
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    expect(container.textContent).not.toContain(t('center.error.unreadable'))
  })

  it('localizes an unknown run and blocks blind delivery repetition', async () => {
    const { run, driver, store } = centerHarness()
    vi.mocked(driver.inspect).mockRejectedValueOnce(new Error(`gateway/internal: Unknown run: ${run.id}`))
    await render(createElement(RunCenterView, { sessionId: run.sessionId, driver, store, t }))

    await click(container.querySelector<HTMLButtonElement>('.helios-primary-action')!)
    expect(container.textContent).toContain(t('center.error.notFound'))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('.helios-primary-action')?.textContent).toBe(t('action.retry'))
    expect(driver.execute).not.toHaveBeenCalled()
  })

  it('deletes a terminal run only after confirmation', async () => {
    const completed = makeRun({ status: 'completed', currentStage: 'testing', deliveryState: 'discarded' })
    const { driver, store } = centerHarness(completed)
    const token = 'a'.repeat(64)
    driver.deletionImpact = vi.fn(async () => ({ runId: completed.id, sessionId: completed.sessionId, updatedAt: completed.updatedAt, codes: ['B01', 'B02'], token }))
    await render(createElement(RunCenterView, { sessionId: completed.sessionId, driver, store, t }))
    const more = container.querySelector<HTMLDetailsElement>('.helios-run-more')!
    expect(more.open).toBe(false)
    await click(more.querySelector('summary')!)
    expect(more.open).toBe(true)
    const remove = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.item.deleteAria', { task: completed.task })}"]`)!
    expect(remove.disabled).toBe(false)
    await click(remove)
    expect(driver.execute).not.toHaveBeenCalled()

    const confirmation = container.querySelector<HTMLElement>(`[role="dialog"][aria-label="${t('center.confirm.deleteTitle')}"]`)!
    expect(confirmation.textContent).toContain(t('center.confirm.delete'))
    expect(confirmation.textContent).toContain('B01')
    expect(confirmation.textContent).toContain('B02')
    expect(document.activeElement).toBe(button(t('card.cancel.dismiss')))
    expect(container.querySelector('.helios-run-center-workbench')!.getAttribute('inert')).not.toBeNull()
    expect(document.body.style.overflow).toBe('hidden')
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })))
    expect(confirmation.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(remove)
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })))
    expect(document.activeElement).toBe(button(t('card.cancel.dismiss')))
    await click(confirmation.querySelector('button')!)
    expect(driver.execute).toHaveBeenCalledWith(completed.sessionId, `/helios delete --run ${completed.id} --confirm ${token}`)
    expect(container.querySelector('.helios-run-center-workbench')!.getAttribute('inert')).toBeNull()
    expect(document.body.style.overflow).not.toBe('hidden')
  })

  it('keeps drafts and locks a run when an accepted command cannot be read back', async () => {
    const run = makeRun({ status: 'paused', currentStage: 'requirements', error: 'model timed out', writeVersion: 7 })
    run.stages.requirements!.visits = 1
    run.stages.requirements!.history = [makeExecution(1, { status: 'failed', output: undefined })]
    const { driver, store, item } = centerHarness(run)
    item.writeVersion = 7
    vi.mocked(driver.inspect).mockResolvedValueOnce(run).mockRejectedValueOnce(new Error('read failed'))
    await render(createElement(RunCenterView, { sessionId: run.sessionId, driver, store, t }))
    await click(container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!)
    await change(container.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!, 'keep this draft')
    const resume = button(t('card.action.retryContinue'))
    await click(resume)
    expect(driver.execute).toHaveBeenCalledExactlyOnceWith(run.sessionId, `/helios resume --run ${run.id} keep this draft`)
    expect(container.textContent).toContain(t('center.error.acceptedRefresh'))
    expect(container.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!.value).toBe('keep this draft')
    expect(container.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!.disabled).toBe(true)
    expect(button(t('card.action.retryContinue')).disabled).toBe(true)
    await click(button(t('card.action.retryContinue')))
    expect(driver.execute).toHaveBeenCalledTimes(1)
    vi.mocked(driver.inspect).mockResolvedValue(run)
    await click(button(t('action.refresh')))
    expect(container.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!.disabled).toBe(false)
    expect(button(t('card.action.retryContinue')).disabled).toBe(false)
  })

  it('keeps the run locked and draft intact when detail closes before a failed readback', async () => {
    const run = makeRun({ status: 'paused', currentStage: 'requirements', error: 'model timed out', writeVersion: 7 })
    run.stages.requirements!.visits = 1
    run.stages.requirements!.history = [makeExecution(1, { status: 'failed', output: undefined })]
    const { driver, store, item } = centerHarness(run)
    item.writeVersion = 7
    let acceptCommand!: () => void
    const command = new Promise<string>(resolve => { acceptCommand = () => resolve('') })
    vi.mocked(driver.execute).mockReturnValue(command)
    let finishReadback!: (value: typeof run) => void
    const readback = new Promise<typeof run>(resolve => { finishReadback = resolve })
    vi.mocked(driver.inspect)
      .mockResolvedValueOnce(run)
      .mockRejectedValueOnce(new Error('read failed'))
      .mockReturnValueOnce(readback)
    await render(createElement(RunCenterView, { sessionId: run.sessionId, driver, store, t }))
    await click(container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!)
    await change(container.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!, 'keep this draft')
    await click(button(t('card.action.retryContinue')))
    await click(container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.detail.close')}"]`)!)
    await act(async () => acceptCommand())

    expect(vi.mocked(driver.inspect)).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain(t('center.error.acceptedRefresh'))
    expect(container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!.disabled).toBe(false)
    expect(container.querySelector<HTMLButtonElement>('.helios-primary-action')!.disabled).toBe(true)
    expect(driver.execute).toHaveBeenCalledTimes(1)

    await click(button(t('action.refresh')))
    expect(vi.mocked(driver.inspect)).toHaveBeenCalledTimes(3)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    await act(async () => finishReadback(run))
    expect(container.textContent).not.toContain(t('center.error.acceptedRefresh'))

    await click(container.querySelector<HTMLButtonElement>('.helios-run-center-card-title')!)
    expect(container.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!.value).toBe('keep this draft')
    expect(button(t('card.action.retryContinue')).disabled).toBe(false)
    expect(driver.execute).toHaveBeenCalledTimes(1)
  })

  it('never confirms deletion without a current readable impact', async () => {
    const completed = makeRun({ status: 'completed', currentStage: 'testing', deliveryState: 'discarded' })
    const { driver, store } = centerHarness(completed)
    const token = 'b'.repeat(64)
    driver.deletionImpact = vi.fn()
      .mockRejectedValueOnce(new Error('private database detail'))
      .mockResolvedValueOnce({ runId: completed.id, sessionId: completed.sessionId, updatedAt: '2026-12-02T00:00:00.000Z', codes: [], token })
      .mockResolvedValue({ runId: completed.id, sessionId: completed.sessionId, updatedAt: completed.updatedAt, codes: [], token })
    await render(createElement(RunCenterView, { sessionId: completed.sessionId, driver, store, t }))
    const remove = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('center.item.deleteAria', { task: completed.task })}"]`)!
    await click(remove)
    const confirm = () => button(t('action.delete'))
    expect(confirm().disabled).toBe(true)
    expect(container.textContent).toContain(t('center.delete.failed'))
    expect(container.textContent).not.toContain('private database detail')
    await click(button(t('center.delete.retry')))
    expect(confirm().disabled).toBe(true)
    expect(container.textContent).toContain(t('center.delete.stale'))
    await click(button(t('card.cancel.dismiss')))
    expect(document.activeElement).toBe(remove)
    await click(remove)
    expect(confirm().disabled).toBe(false)
    await click(confirm())
    expect(driver.execute).toHaveBeenCalledExactlyOnceWith(completed.sessionId, `/helios delete --run ${completed.id} --confirm ${token}`)
  })
})
