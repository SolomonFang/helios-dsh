import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentResult } from '@deepseek-ai/dsh-subagent'
import { describe, expect, it, vi } from 'vitest'
import { StageExecutor, stageChildName, type ActiveRun } from '../src/core/stage-executor.js'
import type { ResolvedConfig } from '../src/domain.js'
import type { RunStore } from '../src/run-store.js'
import { makeExecution, makeRun } from './helpers.js'

describe('stage activation cancellation', () => {
  it('disposes a published child before finishing an aborted stage', async () => {
    let finishDisposal!: () => void
    const dispose = vi.fn(() => new Promise<void>(resolve => { finishDisposal = resolve }))
    const result = new Promise<SubagentResult>(() => {})
    const ctx = {
      logger: { warn: vi.fn() },
      agents: { get: () => undefined },
      on: () => () => true,
      subagents: { startActivation: vi.fn(async () => ({ childId: 'child-cancel', result, dispose })) },
    } as unknown as Context
    const store = { save: vi.fn() } as unknown as RunStore
    const run = makeRun({ status: 'running', currentStage: 'requirements' })
    const profile = run.agents.requirements!
    const execution = makeExecution(1, { status: 'running', endedAt: undefined })
    const entry: ActiveRun = { parent: { session: { id: run.sessionId } } as Agent, controller: new AbortController(), redrive: false, done: Promise.resolve() }
    const executor = new StageExecutor({
      ctx, store, language: () => 'en', config: () => ({}) as ResolvedConfig, workspaceFor: () => '/repo',
    })
    const pending = executor.executeRepository(entry, run, execution, 'requirements', profile,
      { sourcePath: '/repo', path: '/worktree', isolated: true }, 0, undefined, undefined)
    await vi.waitFor(() => expect(ctx.subagents.startActivation).toHaveBeenCalledTimes(1))

    entry.controller.abort()
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1))
    const beforeDisposal = await Promise.race([
      pending.then(() => 'settled', () => 'settled'),
      new Promise<string>(resolve => setTimeout(() => resolve('pending'), 20)),
    ])
    expect(beforeDisposal).toBe('pending')

    finishDisposal()
    await expect(pending).rejects.toThrow(/interrupted/)
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('bounds child names while retaining stage and batch uniqueness', () => {
    const stageId = 'abcdefghijklmnop'
    const first = stageChildName('abcdef12-0000-0000-0000-000000000000', stageId, 10, 0, 1)
    expect(first.length).toBeLessThanOrEqual(32)
    expect(first).toMatch(/^a-[a-z0-9-]+$/)
    expect(first).not.toBe(stageChildName('abcdef12-0000-0000-0000-000000000000', stageId, 10, 0, 2))
    expect(first).not.toBe(stageChildName('abcdef12-0000-0000-0000-000000000000', stageId, 11, 0, 1))
  })
})
