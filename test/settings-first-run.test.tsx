// @vitest-environment jsdom

import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HeliosSettings, type HeliosSettingsValue } from '../src/client/settings.js'
import { en, zh, type HeliosKey } from '../src/client/locales/index.js'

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

const click = (element: HTMLElement) => act(async () => element.click())
const choose = (select: HTMLSelectElement, value: string) => act(async () => {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
})

async function setup(labels: Record<HeliosKey, string>, overrides: Partial<HeliosSettingsValue> = {}) {
  type Props = ComponentProps<typeof HeliosSettings>
  const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
    labels[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as Props['t']
  const value = {
    autoDispatch: false, worktreeIsolation: true, requireWorktreeIsolation: false,
    language: 'auto', maxConcurrentRuns: 2, projectRegistry: '', ...overrides,
  }
  const snapshot = { status: 'ready', writable: true, value }
  const set = vi.fn(async (field: string, next: unknown) => Reflect.set(value, field, next))
  const unset = vi.fn(async (field: string) => Reflect.deleteProperty(value, field))
  const form = { getSnapshot: () => snapshot, subscribe: () => () => {}, set, unset } as unknown as Props['form']
  await act(async () => root.render(<HeliosSettings form={form} t={t} />))
  const button = (key: HeliosKey) => [...container.querySelectorAll('button')].find(item => item.textContent === t(key))!
  const panel = () => container.querySelector<HTMLElement>('[role=tabpanel]')!
  const safety = () => panel().querySelector('aside')!
  return { t, button, panel, safety, set, unset }
}

it('guides the first task without enabling dispatch or certifying unchecked repositories', async () => {
  const { button, panel, safety, set } = await setup(zh)
  expect(button('settings.tabs.guide').getAttribute('aria-selected')).toBe('true')
  const steps = [...panel().querySelectorAll('ol > li')].map(item => item.textContent)
  expect(steps).toEqual([expect.stringContaining('Helios 开发链'), expect.stringContaining('本地基线分支'),
    expect.stringContaining('目标、范围和验收条件'), expect.stringContaining('应用只更新本地 Git')])
  expect(panel().querySelector('blockquote')?.textContent).toContain('补充测试')
  expect(panel().textContent).toContain('本页尚未检查仓库')
  expect(panel().textContent).not.toContain('已确认')
  expect(container.textContent).toContain('无需开启自动派工')
  expect(safety().textContent).toContain(zh['settings.guide.quality.check-yaml'])
  expect(safety().textContent).toContain(zh['settings.guide.safety.optional'])
  expect(safety().textContent).toContain('Shell 修改文件')
  await click(button('settings.guide.repositories.title'))
  expect(document.activeElement).toBe(button('settings.tabs.repositories'))
  expect(set).not.toHaveBeenCalled()
})

it('prioritizes role and language, preserves advanced settings and keeps risks outside collapsed groups', async () => {
  const { button, panel, t, safety, set, unset } = await setup(en, { requireWorktreeIsolation: true, testingEnabled: true })
  await click(button('settings.guide.action'))
  expect(document.activeElement).toBe(button('settings.tabs.workflow'))
  expect([...panel().querySelectorAll(':scope > div > select')].map(select => select.getAttribute('aria-label')))
    .toEqual([t('settings.defaultRole.aria'), t('settings.language.selectLabel')])
  const group = (key: HeliosKey) => [...panel().querySelectorAll('summary')].find(item => item.textContent === t(key))!
  const execution = group('settings.workflow.execution')
  const stages = group('settings.workflow.stages')
  expect(execution.closest('details')!.open).toBe(false)
  expect(stages.closest('details')!.open).toBe(false)
  expect(safety().textContent).toContain(t('settings.guide.quality.ready'))
  expect(safety().textContent).toContain(t('settings.guide.safety.ready'))
  await click(execution)
  await choose(panel().querySelector(`select[aria-label="${t('settings.concurrency.selectLabel')}"]`)!, '4')
  await choose(panel().querySelector(`select[aria-label="${t('settings.concurrency.workspaceSelectLabel')}"]`)!, '2')
  await choose(panel().querySelector(`select[aria-label="${t('settings.concurrency.integrationSelectLabel')}"]`)!, '2')
  await choose(panel().querySelector(`select[aria-label="${t('settings.concurrency.bootstrapSelectLabel')}"]`)!, '3')
  await click(panel().querySelector(`input[aria-label="${t('settings.worktree.title')}"]`)!)
  await click(execution)
  await click(stages)
  const testing = panel().querySelector<HTMLSelectElement>(`select[aria-label="${t('settings.agents.nodeSetting', { agent: t('settings.agents.testing.label') })}"]`)!
  await choose(testing, 'false')
  await click(stages)
  expect(set.mock.calls).toEqual([
    ['maxConcurrentRuns', 4],
    ['maxConcurrentRunsPerWorkspace', 2],
    ['maxConcurrentIntegrations', 2],
    ['maxConcurrentBootstraps', 3],
    ['worktreeIsolation', false],
    ['testingEnabled', false],
  ])
  expect(safety().closest('details')).toBeNull()
  expect(safety().textContent).toContain(t('settings.warning.testing'))
  expect(safety().textContent).toContain(t('settings.guide.safety.off'))
  expect(safety().textContent).toContain('not a sandbox')
  await click(stages)
  await choose(testing, 'inherit')
  expect(unset).toHaveBeenCalledWith('testingEnabled')
  expect(safety().textContent).toContain(t('settings.guide.quality.check-yaml'))
  expect(safety().textContent).not.toContain(t('settings.warning.testing'))
})

it('keeps pilot tools hidden by default and saves the display preference', async () => {
  const { button, panel, t, set } = await setup(zh)
  await click(button('settings.guide.action'))
  const toggle = panel().querySelector<HTMLInputElement>(`input[aria-label="${t('settings.evaluation.title')}"]`)!
  expect(toggle.checked).toBe(false)
  await click(toggle)
  expect(set).toHaveBeenCalledWith('evaluationTools', true)
})

it('keeps warnings available on both tabs and restores keyboard focus when navigating by arrow', async () => {
  const { button, safety, set } = await setup(en, { testingEnabled: false, worktreeIsolation: false })
  const guide = button('settings.tabs.guide')
  const before = safety().textContent
  expect(before).toContain(en['settings.warning.testing'])
  expect(before).toContain(en['settings.guide.safety.off'])
  guide.focus()
  await act(async () => { guide.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
  expect(document.activeElement).toBe(button('settings.tabs.workflow'))
  expect(safety().textContent).toBe(before)
  expect(set).not.toHaveBeenCalled()
})
