// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApprovalComparison } from '../src/client/approval-comparison.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { zh, type HeliosKey } from '../src/client/locales/index.js'
import { stageOutputSchema } from '../src/domain.js'
import { makeExecution, makeRun } from './helpers.js'

const t = ((key: HeliosKey, params: Record<string, unknown> = {}) => zh[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate

function design(...versions: string[]) {
  const run = makeRun({ status: 'waiting_approval', currentStage: 'design', approvalToken: 'latest' })
  run.stages.design!.history = versions.map((artifact, i) => makeExecution(i + 1, {
    output: stageOutputSchema.parse({ outcome: 'completed', summary: '摘要相同', artifact }),
  }))
  return run
}

describe('design approval comparison', () => {
  let root: Root
  let container: HTMLDivElement
  const back = vi.fn()
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    root = createRoot(container)
    back.mockClear()
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })

  async function show(run: ReturnType<typeof design>, attempt: number | null, stage = 'design') {
    await act(async () => root.render(<ApprovalComparison run={run} selectedStageId={stage} selectedAttempt={attempt} onBackToCurrent={back} t={t} />))
  }

  it('defaults to the previous available output and switches the comparison basis without selecting a different approval target', async () => {
    const run = design('first', 'a\nb\na\nc', 'a\nbeta\na\nc')
    run.stages.design!.history.splice(2, 0, makeExecution(3, { status: 'failed' }))
    run.stages.design!.history.at(-1)!.attempt = 4
    await show(run, null)
    const toggle = container.querySelector('button')!
    expect(toggle.textContent).toContain('第 2 版 → 第 4 版')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await act(async () => toggle.click())
    expect(container.querySelector('del')?.textContent).toBe('−2b')
    expect(container.querySelector('ins')?.textContent).toBe('+2beta')
    const select = container.querySelector('select')!
    expect(select.options).toHaveLength(2)
    await act(async () => {
      select.value = '1'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(container.querySelector('del')?.textContent).toContain('first')
    expect(container.textContent).toContain('待审批的是第 4 版')
    expect(back).not.toHaveBeenCalled()
  })

  it('compares selected history to the pending version, with a return action but no approval action', async () => {
    const run = design('A\r\nB\nC\nE', 'unused', 'A\nC\nD\nE')
    run.stages.design!.history.at(-1)!.output!.repositoryPaths = ['frontend']
    await show(run, 1)
    expect(container.textContent).toContain('第 1 版 → 第 3 版')
    expect(container.textContent).toContain('仓库范围')
    expect(container.textContent).toContain('新增 1 行 · 删除 1 行')
    expect(container.querySelector('del')?.textContent).toBe('−2B')
    expect(container.querySelector('ins')?.textContent).toBe('+3D')
    expect(container.querySelector('select')).toBeNull()
    const buttons = container.querySelectorAll('button')
    expect(buttons).toHaveLength(2)
    expect(buttons[1]?.textContent).toBe('返回第 3 版核对')
    await act(async () => buttons[1]!.click())
    expect(back).toHaveBeenCalledOnce()
  })

  it.each(['…[truncated]', '...[truncated 420 characters]'])('warns even for identical clipped previews ending in %s', async suffix => {
    await show(design(`old${suffix}`, `old${suffix}`), 1)
    expect(container.textContent).toContain(zh['comparison.clipped'])
    expect(container.querySelector('ins,del')).toBeNull()
  })

  it.each([['a'.repeat(50_000), 'x'], ['a\n'.repeat(800), 'b\n'.repeat(800)], ['a\n'.repeat(201), 'b']])('falls back rather than showing a partial edit list', async (a, b) => {
    await show(design(a, b), 1)
    expect(container.textContent).toContain('超出行对比上限')
    expect(container.querySelector('ins,del')).toBeNull()
  })

  it('does not compare unrelated stages, missing attempts or completed runs', async () => {
    await show(design('single'), null)
    expect(container.childElementCount).toBe(0)
    const run = design('a', 'b')
    await show(run, 40)
    expect(container.childElementCount).toBe(0)
    await show(run, 1, 'review')
    expect(container.childElementCount).toBe(0)
    run.status = 'completed'
    await show(run, 1)
    expect(container.childElementCount).toBe(0)
  })
})
