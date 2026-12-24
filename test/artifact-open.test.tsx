// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArtifactOpen, ArtifactOpenButton, sessionFileAddress } from '../src/client/artifact-open.js'
import { en, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { makeRun } from './helpers.js'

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

describe('native artifact opening', () => {
  it('builds the same Session file resource grammar as DSH', () => {
    expect(sessionFileAddress('session 1', '/tmp/a b#c.md')).toBe('dsh-resource://file/session/session%201//tmp/a%20b%23c.md')
    expect(sessionFileAddress('session-1', 'C:\\work\\design.md')).toBe('dsh-resource://file/session/session-1/C:/work/design.md')
  })

  it('opens the selected stage and attempt through the provided native action', async () => {
    const open = vi.fn(async () => {})
    const run = makeRun({ currentStage: 'design' })
    await act(async () => root.render(<ArtifactOpen.Provider value={open}>
      <ArtifactOpenButton run={run} stageId="design" attempt={2} t={t} />
    </ArtifactOpen.Provider>))
    await act(async () => container.querySelector('button')!.click())
    expect(open).toHaveBeenCalledExactlyOnceWith(run.sessionId, run.id, 'design', 2)
    expect(container.textContent).not.toContain(t('card.output.openArtifactFailed'))
  })

  it('keeps the in-card fallback discoverable when native opening fails', async () => {
    const open = vi.fn(async () => { throw new Error('missing') })
    await act(async () => root.render(<ArtifactOpen.Provider value={open}>
      <ArtifactOpenButton run={makeRun()} stageId="requirements" attempt={1} t={t} />
    </ArtifactOpen.Provider>))
    await act(async () => container.querySelector('button')!.click())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(t('card.output.openArtifactFailed'))
    await act(async () => root.render(<ArtifactOpen.Provider value={open}>
      <ArtifactOpenButton run={makeRun()} stageId="design" attempt={2} t={t} />
    </ArtifactOpen.Provider>))
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
})
