import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeliosService } from '../src/runner.js'

describe('stage failure reporting', () => {
  let root = ''
  let workspace = ''
  let previousHome: string | undefined
  let service: HeliosService | undefined
  let prompts: string[] = []

  const setup = (structured: unknown): Agent => {
    const agent = { session: { id: 'session-failure', header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('subagents', {
      rootOf: () => agent,
      startActivation: async (options: { prompt: Array<{ text: string }> } & Record<string, unknown>) => {
        prompts.push(options.prompt.map(part => part.text).join('\n'))
        return {
          childId: 'child-1',
          result: Promise.resolve({
            stopReason: 'error',
            output: [{ type: 'text', text: '# 需求规格\n\n完整产物正文' }],
            ...(structured === undefined ? {} : { structured }),
          }),
          dispose: async () => {},
        }
      },
    } as unknown as Context['subagents'])
    service = new HeliosService(ctx, { isolationEnabled: () => false })
    return agent
  }

  const waitForPaused = async (agent: Agent, runId: string) => {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const run = await service!.get(agent, runId)
      if (run?.status !== 'running') return run
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    return service!.get(agent, runId)
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-failure-'))
    workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
    prompts = []
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    service?.store.close()
    service = undefined
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('explains a text-only reply and keeps the text', async () => {
    const agent = setup(undefined)
    const run = await service!.start(agent, 'er-210869【270115】【中控】城市显示错误')
    const paused = await waitForPaused(agent, run.id)
    expect(paused?.status).toBe('paused')
    expect(paused?.error).toContain('without calling the structured output tool')
    const saved = join(root, 'home', 'helios-artifacts', run.id, 'requirements-1-text-only.md')
    expect(paused?.error).toContain(saved)
    expect(existsSync(saved)).toBe(true)
    expect(readFileSync(saved, 'utf8')).toContain('完整产物正文')
  })

  it('asks every stage to submit through the structured output tool', async () => {
    const agent = setup({ outcome: 'needs_clarification', summary: 'need info', artifact: '# need info' })
    const run = await service!.start(agent, 'er-210869【270115】【中控】城市显示错误')
    await waitForPaused(agent, run.id)
    expect(prompts[0]).toContain('提交方式')
    expect(prompts[0]).toContain('结构化输出工具')
  })
})
