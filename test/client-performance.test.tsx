// @vitest-environment jsdom

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RunCenterList } from '../src/client/run-center-list.js'
import { groupRuns } from '../src/client/run-center-logic.js'
import { runCenterItem } from '../src/format.js'
import { en, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { makeRun } from './helpers.js'

const t = ((key: HeliosKey, params: Record<string, unknown> = {}) => en[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate
let root: Root
let container: HTMLElement
let formatterDescriptor: PropertyDescriptor | undefined
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  if (formatterDescriptor) Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', formatterDescriptor)
  formatterDescriptor = undefined
  vi.unstubAllGlobals()
})

it('does not rerender the list subtree for unrelated input, but does for new results', async () => {
  const runs = Array.from({ length: 500 }, (_, index) => runCenterItem(makeRun({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    task: `Task ${index}`, status: index % 2 ? 'failed' : 'completed', deliveryState: 'discarded',
  })))
  const format = vi.fn()
  formatterDescriptor = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'format')
  Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', {
    ...formatterDescriptor,
    get() {
      return function (this: Intl.DateTimeFormat, ...args: Parameters<Intl.DateTimeFormat['format']>) {
        format(...args)
        return formatterDescriptor!.get!.call(this)(...args)
      }
    },
  })
  const inspect = vi.fn()
  const remove = vi.fn()
  const groups = groupRuns(runs)
  const actions = new Map()
  function Fixture() {
    const [value, setValue] = useState('')
    return <>
      <input aria-label="search" value={value} onChange={event => setValue(event.target.value)} />
      <RunCenterList groups={groups} actions={actions} inspecting="" now={1} loading={false} onInspect={inspect} onDelete={remove} openSession={undefined} t={t} />
    </>
  }
  await act(async () => root.render(<Fixture />))
  format.mockClear()
  const input = container.querySelector('input')!
  for (let index = 0; index < 100; index++) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, String(index))
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  expect(format).not.toHaveBeenCalled()
  await act(async () => root.render(<RunCenterList groups={groupRuns(runs.slice(0, 1))} actions={actions} inspecting="" now={1} loading={false} onInspect={inspect} onDelete={remove} openSession={undefined} t={t} />))
  expect(format).toHaveBeenCalled()
})

it('updates only attention rows for the clock and only the changed row for a version', async () => {
  const attention = { ...runCenterItem(makeRun({ id: '00000000-0000-4000-8000-000000000001', status: 'failed', writeVersion: 1 })), attentionSince: '2026-12-01T00:00:00.000Z', writeVersion: 1 }
  const active = runCenterItem(makeRun({ id: '00000000-0000-4000-8000-000000000002', status: 'running', writeVersion: 1 }))
  const groups = groupRuns([attention, active])
  const actions = new Map()
  const inspect = vi.fn()
  const remove = vi.fn()
  const format = vi.fn()
  formatterDescriptor = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'format')
  Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', {
    ...formatterDescriptor,
    get() {
      return function (this: Intl.DateTimeFormat, ...args: Parameters<Intl.DateTimeFormat['format']>) {
        format(...args)
        return formatterDescriptor!.get!.call(this)(...args)
      }
    },
  })
  const render = (nextGroups: typeof groups, now: number) => act(async () => root.render(<RunCenterList groups={nextGroups} actions={actions} inspecting="" now={now} loading={false} onInspect={inspect} onDelete={remove} openSession={undefined} t={t} />))
  const start = Date.parse(attention.attentionSince!)
  await render(groups, start + 1000)
  format.mockClear()
  await render(groups, start + 2000)
  expect(format).toHaveBeenCalledTimes(1)
  expect(container.textContent).toContain(t('center.item.elapsed', { duration: t('duration.seconds', { seconds: 2 }) }))
  format.mockClear()
  await render(groupRuns([{ ...attention, writeVersion: 2 }, active]), start + 2000)
  expect(format).toHaveBeenCalledTimes(1)
})
