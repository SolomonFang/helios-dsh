// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CompactRunProgress } from '../src/client/run-card-compact.js'
import { en, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { makeExecution, makeRun } from './helpers.js'

const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
  en[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate

let root: Root
let container: HTMLDivElement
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

describe('compact run progress', () => {
  it('prioritizes the rework stage over historical completion and reports its position', async () => {
    const run = makeRun({ status: 'paused', currentStage: 'development' })
    for (const id of ['requirements', 'design', 'development', 'review']) run.stages[id]!.status = 'completed'
    await act(async () => root.render(<CompactRunProgress run={run} currentStatus="Awaiting details" t={t} />))
    expect(container.querySelector('.helios-compact-progress-meta')?.textContent).toContain(t('card.progress.position', { current: 3, total: 5 }))
    expect(container.querySelector('li[data-state="current"]')?.textContent).toBe('3Development')
    expect(container.querySelector('li[data-state="current"]')?.getAttribute('aria-label')).toContain('Awaiting details')
    expect(container.querySelector('li[data-state="current"]')?.textContent).not.toContain('✓')
    expect(container.textContent).not.toContain('4/5 complete')
  })

  it('marks disabled completed stages as skipped rather than done', async () => {
    const run = makeRun()
    run.workflow.stages.design!.enabled = false
    run.stages.design!.status = 'completed'
    await act(async () => root.render(<CompactRunProgress run={run} currentStatus="Running" t={t} />))
    const design = [...container.querySelectorAll('li')].find(item => item.textContent?.includes('Design'))!
    expect(design.getAttribute('data-state')).toBe('disabled')
    expect(design.textContent).toBe('—Design')
    expect(design.getAttribute('aria-label')).toContain(t('card.stage.skipped'))
    expect(design.getAttribute('aria-label')).not.toContain(t('status.completed'))
  })

  it('uses a failure mark instead of a step number for the failed current stage', async () => {
    const run = makeRun({ status: 'failed', currentStage: 'review', error: 'Review failed' })
    await act(async () => root.render(<CompactRunProgress run={run} currentStatus="Failed" t={t} />))
    expect(container.querySelector('li[data-state="current"]')?.textContent).toBe('!Review')
  })

  it('reports earlier attempts instead of calling an unfinished stage unstarted', async () => {
    const run = makeRun({ status: 'failed', currentStage: 'review', error: 'Review failed' })
    run.stages.testing!.visits = 3
    run.stages.testing!.history = [makeExecution(1, { status: 'failed' })]
    await act(async () => root.render(<CompactRunProgress run={run} currentStatus="Failed" t={t} />))
    const testing = [...container.querySelectorAll('li')].find(item => item.textContent?.includes('Testing'))!
    expect(testing.getAttribute('aria-label')).toContain(t('card.stage.executions', { visits: 3, max: run.workflow.stages.testing!.maxVisits }))
    expect(testing.getAttribute('aria-label')).not.toContain(t('card.stage.notStarted'))
  })
})
