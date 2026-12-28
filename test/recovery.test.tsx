// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeliosRunCardContent } from '../src/client/run-card.js'
import { en, zh, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { cardRecordOf } from '../src/run-projection.js'
import { renderRun } from '../src/format.js'
import { stageRecovery } from '../src/stage-recovery.js'
import { makeExecution, makeRun } from './helpers.js'
import type { RunSnapshot, StageOutput } from '../src/domain.js'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots/client'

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

const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
  en[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
const output = (overrides: Partial<StageOutput> = {}): StageOutput => ({
  outcome: 'completed', summary: 'Requirement recorded', artifact: 'Selected /work/web', findings: [], checks: [],
  repositoryPaths: ['/work/web'], acceptanceCriteria: [], ...overrides,
})
function stopped(overrides: Partial<RunSnapshot> = {}, attempt: Partial<Parameters<typeof makeExecution>[1]> = {}) {
  const run = makeRun({ status: 'paused', currentStage: 'requirements', error: 'Model timed out', ...overrides })
  run.stages[run.currentStage]!.visits = 1
  run.stages[run.currentStage]!.history = [makeExecution(1, { output: output(), ...attempt })]
  return run
}
function buttons(label: string) {
  return [...container.querySelectorAll('button')].filter(button => button.textContent === label)
}
async function render(run: RunSnapshot, execute = vi.fn(), renderFactorySlot?: RenderFactorySlot) {
  await act(async () => root.render(<HeliosRunCardContent {...{ run, t, execute, renderFactorySlot }} />))
  return execute
}

describe('structured workflow recovery', () => {
  it('shows the actual questions before history and requires an answer', async () => {
    const question = 'Which repository owns this change?\nWhat must stay compatible?'
    const run = stopped({ feedback: question }, { output: output({ outcome: 'needs_clarification', artifact: question }) })
    expect(stageRecovery(run)).toMatchObject({ kind: 'questions', command: 'resume', feedback: 'required' })
    const execute = await render(run)
    const panel = container.querySelector<HTMLElement>(`section[aria-label="${t('recovery.questions.title')}"]`)!
    expect(panel.textContent).toContain(question)
    expect(panel.compareDocumentPosition(container.querySelector('textarea')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(container.querySelector('.helios-output')).toBeNull()
    const submit = buttons(t('recovery.action.submit'))[0]!
    expect(submit.disabled).toBe(true)
    expect(execute).not.toHaveBeenCalled()
    const field = container.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '/work/web; keep the API')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(submit.disabled).toBe(false)
    await act(async () => submit.click())
    expect(execute).toHaveBeenCalledExactlyOnceWith(run.sessionId, `/helios resume --run ${run.id} /work/web; keep the API`)
    await act(async () => buttons(t('card.plan'))[0]!.click())
    expect(container.querySelector('.helios-output')).not.toBeNull()
  })

  it('renders Markdown recovery questions through the host Factory', async () => {
    const question = '## Repository\n\n# Delivery title\n\n### GAP-001\n\n- [ ] Confirm the contract'
    const run = stopped({ feedback: question }, { output: output({ outcome: 'needs_clarification', artifact: question }) })
    const factory = vi.fn((_name: string, props: { text: string }) => <div className="host-recovery"><h2>Repository</h2><code>{props.text}</code></div>)
    await render(run, vi.fn(), factory as unknown as RenderFactorySlot)
    expect(factory).toHaveBeenCalledWith('conversation.chat.reasoning.content', { text: question, running: false }, { fallback: expect.anything() })
    expect(container.querySelector('.helios-notice .host-recovery h2')?.textContent).toBe('Repository')
    expect(container.querySelector('.helios-notice .helios-markdown')?.getAttribute('aria-label')).toBe(t('recovery.questionsLabel'))
  })

  it('recognizes a clarification even when card replay clips its large artifact', () => {
    const question = 'x'.repeat(9000)
    const run = stopped({ feedback: question }, { output: output({ outcome: 'needs_clarification', artifact: question }) })
    const card = cardRecordOf(run)
    expect(card.stages.requirements!.history[0]!.output!.artifact.length).toBeLessThan(question.length)
    expect(stageRecovery(card)?.kind).toBe('questions')
  })

  it('moves focus to the recovery input when a compact card is expanded', async () => {
    const question = 'Which repository should change?'
    const run = stopped({ feedback: question }, { output: output({ outcome: 'needs_clarification', artifact: question }) })
    await act(async () => root.render(<HeliosRunCardContent run={run} compact t={t} execute={vi.fn()} />))
    await act(async () => buttons(t('card.inspectBlock'))[0]!.click())
    expect(container.querySelector('.helios-output')).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('textarea'))
    await act(async () => buttons(t('card.plan'))[0]!.click())
    expect(container.querySelector('.helios-output')).not.toBeNull()
  })

  it('requires a change target rather than issuing a blind resume', async () => {
    const run = stopped({}, { output: output({ repositoryRoles: [{ path: '/work/web', role: 'baseline' }] }) })
    run.stages.requirements!.status = 'pending'
    expect(stageRecovery(run)).toMatchObject({ kind: 'target', feedback: 'required' })
    const execute = await render(run)
    expect(container.textContent).toContain(t('recovery.target.body'))
    expect(container.querySelector<HTMLTextAreaElement>('textarea')!.placeholder).toBe(t('recovery.target.placeholder'))
    expect(buttons(t('recovery.action.submit'))[0]!.disabled).toBe(true)
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([
    ['completed', 'carry', 'recovery.action.resume'],
    ['waiting_approval', 'approval', 'recovery.approval.action'],
  ] as const)('does not rerun a %s stage after an interruption', async (status, kind, label) => {
    const run = stopped()
    run.stages.requirements!.status = status
    expect(stageRecovery(run)).toMatchObject({ kind, command: 'resume' })
    const execute = await render(run)
    expect(container.querySelector('textarea')).toBeNull()
    expect(container.textContent).toContain(t(`recovery.${kind}.body`))
    await act(async () => buttons(t(label))[0]!.click())
    expect(execute).toHaveBeenCalledExactlyOnceWith(run.sessionId, `/helios resume --run ${run.id}`)
  })

  it('keeps retry scoped to the failed stage and shows actual retained paths and batches', async () => {
    const run = stopped({ status: 'failed', currentStage: 'development', repositoryTargets: [{
      sourcePath: '/work/api', path: '/isolated/api', isolated: true, checkpointed: true,
    }] }, {
      status: 'failed', output: undefined,
      repositoryExecutions: [{ sourcePath: '/work/api', path: '/isolated/api', isolated: true, status: 'completed', revision: 'abc', reusedFromAttempt: 1, startedAt: '2026-12-01T00:01:00.000Z' }],
      batches: [{ index: 2, repository: '/work/api', taskIds: ['T002'], status: 'reused', reusedFromAttempt: 1 }],
    })
    expect(stageRecovery(run)).toMatchObject({ kind: 'retry', command: 'retry' })
    const execute = await render(run)
    expect(container.textContent).toContain('/work/api')
    expect(container.textContent).toContain('/isolated/api')
    expect(container.textContent).toContain('T002')
    expect(container.textContent).toContain(t('recovery.reuseConditional'))
    expect(container.querySelector('.helios-recovery-error-summary')?.textContent).toContain('Model timed out')
    const recoveryPanel = container.querySelector(`section[aria-label="${t('recovery.retry.title')}"]`)!
    const retainedTargets = recoveryPanel.querySelector('.helios-recovery-context > .helios-details-body > ul')!
    expect(retainedTargets.textContent?.match(/\/work\/api/g)).toHaveLength(1)
    expect(container.querySelector<HTMLDetailsElement>('.helios-recovery-context')?.open).toBe(false)
    await act(async () => buttons(t('card.action.retryStage'))[0]!.click())
    expect(execute).toHaveBeenCalledExactlyOnceWith(run.sessionId, `/helios retry --run ${run.id}`)
  })

  it('does not offer retry after the hard attempt limit or a skipped-stage cycle', async () => {
    const limit = stopped({ status: 'failed' }, { status: 'failed', output: undefined })
    limit.stages.requirements!.visits = 100
    limit.stages.requirements!.history = [makeExecution(100, { status: 'failed', output: undefined })]
    expect(stageRecovery(limit)?.kind).toBe('limit')
    expect(renderRun(limit)).not.toContain('/helios retry')
    await render(limit)
    expect(buttons(t('card.action.retryStage'))).toHaveLength(0)
    expect(container.textContent).toContain(t('recovery.limit.title'))
    const cycle = stopped({ status: 'failed', currentStage: 'testing' }, { status: 'failed', output: undefined })
    cycle.stages.testing!.skip = { target: 'development', at: '2026-12-01T00:02:00.000Z', reason: 'no environment' }
    expect(stageRecovery(cycle)?.kind).toBe('cycle')
    expect(renderRun(cycle)).not.toContain('/helios retry')
    expect(renderRun(cycle)).not.toContain('/helios skip')
    cycle.risk = { level: 'L4', reasons: ['access'] }
    expect(stageRecovery(cycle)).toMatchObject({ kind: 'retry', command: 'retry', skipTarget: undefined })
  })

  it('offers testing skip only for the actual testing stage and its valid route', async () => {
    const testing = stopped({ status: 'failed', currentStage: 'testing' }, { status: 'failed', output: undefined })
    expect(stageRecovery(testing)?.skipTarget).toBe('@complete')
    await render(testing)
    expect(buttons(t('card.action.skipTesting'))).toHaveLength(1)
    testing.risk = { level: 'L4', reasons: ['access'] }
    await render(testing)
    expect(buttons(t('card.action.skipTesting'))).toHaveLength(0)
    const design = stopped({ status: 'failed', currentStage: 'design' }, { status: 'failed', output: undefined })
    expect(stageRecovery(design)?.skipTarget).toBeUndefined()
  })

  it('describes a custom skip route and never offers retry at the testing limit', async () => {
    const run = stopped({ status: 'failed', currentStage: 'testing' }, { status: 'failed', output: undefined })
    run.workflow.stages.testing!.skipTo = 'review'
    expect(stageRecovery(run)?.skipTarget).toBe('review')
    await render(run)
    await act(async () => buttons(t('card.action.skipTesting'))[0]!.click())
    expect(container.textContent).toContain(t('recovery.skip.confirmExplain', { target: t('stage.review') }))
    expect(buttons(t('recovery.skip.confirm'))).toHaveLength(1)
    run.stages.testing!.visits = 100
    run.stages.testing!.history = [makeExecution(100, { status: 'failed', output: undefined })]
    await render(run)
    expect(buttons(t('card.action.retryStage'))).toHaveLength(0)
    expect(buttons(t('card.action.skipTesting'))).toHaveLength(1)
    expect(container.textContent).toContain(t('recovery.limit.body', { count: 100 }))
    run.risk = { level: 'L4', reasons: ['access'] }
    await render(run)
    expect(buttons(t('card.action.skipTesting'))).toHaveLength(0)
    expect(container.textContent).toContain(t('recovery.skip.noRecovery'))
  })

  it('keeps baseline and isolation recovery on their bound controls', async () => {
    const baseline = stopped({ baselineBlock: { id: '00000000-0000-4000-8000-000000000012', sourcePath: '/work/web', requested: 'main', reason: 'missing', choices: [] } })
    expect(stageRecovery(baseline)?.kind).toBe('baseline')
    await render(baseline)
    expect(buttons(t('card.baseline.refresh'))).toHaveLength(1)
    expect(buttons(t('card.action.retryContinue'))).toHaveLength(0)
    const isolation = stopped({ isolationBlockId: '00000000-0000-4000-8000-000000000013', isolationBlockedPaths: ['/work/web'] })
    expect(stageRecovery(isolation)?.kind).toBe('isolation')
    await render(isolation)
    expect(buttons(t('card.isolation.retry'))).toHaveLength(1)
    expect(container.textContent).toContain(t('recovery.isolation.body'))
  })

  it('provides the same recovery vocabulary in Chinese', () => {
    for (const key of Object.keys(en).filter(key => key.startsWith('recovery.')) as HeliosKey[]) {
      expect(zh[key], key).toBeTruthy()
    }
  })
})
