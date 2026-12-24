import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeliosService } from '../src/runner.js'
import { startTestRun } from './helpers.js'

type Hooks = Record<string, unknown[]>

function hookCount(ctx: Context): number {
  const hooks = (ctx.events as unknown as { _hooks?: Hooks })._hooks?.['session/event']
  return hooks?.length ?? 0
}

/** One child activation scripted to behave like DSH's real local backend. */
interface ActivationScript {
  /** Final assistant output; empty means the child produced no committed text. */
  output?: ReadonlyArray<Record<string, unknown>>
  structured?: unknown
  stopReason?: string
  diagnostic?: string
  /** Events the child emits while alive, dispatched before the result settles. */
  dispatch?: (ctx: Context, childId: string) => void | Promise<void>
  /** A readable session handle for backfill / fork-seed tests. */
  session?: Record<string, unknown>
  startError?: Error
  resultError?: Error
}

const malformedTurn = (seq = 9): Record<string, unknown> => ({
  type: 'turn/end',
  seq,
  data: { turn: 1, reason: { kind: 'error', error: { code: 'MALFORMED_RESPONSE', message: 'DeepSeek Messages stream: tool input is invalid JSON' } } },
})

const completedTurn = (seq: number): Record<string, unknown> => ({ type: 'turn/end', seq, data: { turn: 1, reason: { kind: 'completed' } } })

describe('stage failure reporting', () => {
  let root = ''
  let workspace = ''
  let previousHome: string | undefined
  let service: HeliosService | undefined
  let prompts: string[] = []
  let hooksDuringActivation = 0
  let activationCount = 0
  let ctx: Context

  const setup = (script: ActivationScript = {}): Agent => {
    const agent = { session: { id: 'session-failure', header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    ctx = new Context()
    if (script.session) ctx.provide('agents', { get: () => ({ session: script.session }) } as unknown as Context['agents'])
    ctx.provide('subagents', {
      rootOf: () => agent,
      // DSH settles the result only after the child is disposed, so the fake
      // child dispatches its events first and resolves while still 'alive'.
      startActivation: async (options: { prompt: Array<{ text: string }> } & Record<string, unknown>) => {
        prompts.push(options.prompt.map(part => part.text).join('\n'))
        if (script.startError) throw script.startError
        activationCount += 1
        const childId = `child-${activationCount}`
        return {
          childId,
          result: new Promise((resolve, reject) => {
            setTimeout(async () => {
              hooksDuringActivation = hookCount(ctx)
              await script.dispatch?.(ctx, childId)
              if (script.resultError) {
                reject(script.resultError)
                return
              }
              resolve({
                stopReason: script.stopReason ?? 'error',
                output: script.output ?? [],
                ...(script.structured === undefined ? {} : { structured: script.structured }),
                ...(script.diagnostic === undefined ? {} : { diagnostic: script.diagnostic }),
              })
            }, 0)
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
    hooksDuringActivation = 0
    activationCount = 0
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    await service?.close()
    service = undefined
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('explains a text-only reply and keeps the text', async () => {
    const agent = setup({ stopReason: 'completed', output: [{ type: 'text', text: '# 需求规格\n\n完整产物正文' }] })
    const run = await startTestRun(service!, agent, 'er-1001【260100】【中控】城市显示错误')
    const paused = await waitForPaused(agent, run.id)
    expect(paused?.status).toBe('paused')
    expect(paused?.stages.requirements?.status).toBe('pending')
    expect(paused?.error).toContain('without a successful structured_output tool call')
    const saved = join(root, 'home', 'helios-artifacts', run.id, 'requirements-1-text-only.md')
    expect(paused?.error).toContain(saved)
    expect(existsSync(saved)).toBe(true)
    expect(readFileSync(saved, 'utf8')).toContain('完整产物正文')
  })

  it('surfaces the provider error instead of the generic sentence', async () => {
    const agent = setup({
      stopReason: 'error',
      output: [],
      dispatch: (context, childId) => {
        context.emit('session/event', { id: childId } as never, {
          type: 'tool/call',
          seq: 8,
          data: { turn: 1, step: 1, callId: 'call-test', name: 'bash', arguments: JSON.stringify({ command: 'pnpm test' }) },
        } as never)
        context.emit('session/event', { id: childId } as never, {
          type: 'tool/result',
          seq: 9,
          data: { turn: 1, step: 1, message: { toolCallId: 'call-test', isError: false, content: [] } },
        } as never)
        context.emit('session/event', { id: childId } as never, malformedTurn(10) as never)
      },
    })
    const run = await startTestRun(service!, agent, 'er-1001【260100】【中控】城市显示错误')
    const paused = await waitForPaused(agent, run.id)
    expect(paused?.status).toBe('paused')
    expect(paused?.error).toBe('Agent stopped with error: MALFORMED_RESPONSE: DeepSeek Messages stream: tool input is invalid JSON')
    const execution = paused!.stages.requirements!.history[0]!
    expect(execution.repositoryExecutions[0]?.error).toBe(paused!.error)
    expect(paused?.error).not.toContain('without calling the structured output tool')
    expect(existsSync(join(root, 'home', 'helios-artifacts', run.id, 'requirements-1-text-only.md'))).toBe(false)
  })

  it('keeps the diagnostic ahead of the captured child error', async () => {
    const agent = setup({
      stopReason: 'error',
      diagnostic: 'provider said no',
      dispatch: (context, childId) => context.emit('session/event', { id: childId } as never, malformedTurn() as never),
    })
    const run = await startTestRun(service!, agent, 'er-1001【260100】【中控】城市显示错误')
    const paused = await waitForPaused(agent, run.id)
    expect(paused?.error).toBe('Agent stopped with error: provider said no')
    expect(paused?.error).not.toContain('MALFORMED_RESPONSE')
  })

  it('keeps an earlier error from hiding a completed turn', async () => {
    const agent = setup({
      stopReason: 'error',
      dispatch: (context, childId) => {
        context.emit('session/event', { id: childId } as never, malformedTurn(4) as never)
        context.emit('session/event', { id: childId } as never, completedTurn(5) as never)
      },
    })
    const run = await startTestRun(service!, agent, 'er-1001【260100】【中控】城市显示错误')
    const paused = await waitForPaused(agent, run.id)
    expect(paused?.error).toContain('Agent stopped with error: the model request or transport failed, but DSH emitted no provider diagnostic')
  })

  it('saves streamed text when the committed message has no text', async () => {
    const agent = setup({
      stopReason: 'error',
      output: [],
      dispatch: (context, childId) => context.emit('session/event', { id: childId } as never, {
        type: 'assistant/attempt',
        seq: 7,
        data: { turn: 1, step: 1, stream: [{ type: 'text-chunks', texts: ['已完成只读探索与设计。'] }] },
      } as never),
    })
    const run = await startTestRun(service!, agent, 'er-1001【260100】【中控】城市显示错误')
    const paused = await waitForPaused(agent, run.id)
    const saved = join(root, 'home', 'helios-artifacts', run.id, 'requirements-1-text-only.md')
    expect(existsSync(saved)).toBe(true)
    expect(readFileSync(saved, 'utf8')).toBe('已完成只读探索与设计。')
    expect(paused?.error).toContain('DSH emitted no provider diagnostic')
    expect(paused?.error).toContain(saved)
  })

  it('never throws when the child is already unreadable', async () => {
    // No `agents` service at all: the registry lookup fails like a disposed child.
    const agent = setup({ stopReason: 'error', output: [] })
    const run = await startTestRun(service!, agent, 'er-1001【260100】【中控】城市显示错误')
    const paused = await waitForPaused(agent, run.id)
    expect(paused?.status).toBe('paused')
    expect(paused?.error).toBe('Agent stopped with error: the model request or transport failed, but DSH emitted no provider diagnostic; retry the agent and inspect the child session if it recurs')
  })

  it('surfaces an agent error that has no turn/end event', async () => {
    const agent = setup({
      dispatch: (context, childId) => context.emit('agent/error', {
        agent: { id: childId, session: { id: childId } },
        turn: 1,
        step: 1,
        error: { code: 'TRANSPORT', message: 'connection reset', status: 503, requestId: 'req-stage' },
      } as never),
    })
    const run = await startTestRun(service!, agent, 'transport failure')
    const paused = await waitForPaused(agent, run.id)
    expect(paused?.error).toBe('Agent stopped with error: TRANSPORT: connection reset (HTTP 503, request req-stage)')
  })

  it('explains structured-output validation feedback', async () => {
    const agent = setup({
      stopReason: 'completed',
      dispatch: (context, childId) => {
        context.emit('session/event', { id: childId } as never, {
          type: 'tool/call', seq: 1,
          data: { callId: 'output-1', name: 'structured_output', arguments: '{}' },
        } as never)
        context.emit('session/event', { id: childId } as never, {
          type: 'tool/result', seq: 2,
          data: { message: { toolCallId: 'output-1', isError: true, content: [{ type: 'text', text: 'Error: invalid arguments: outcome is required' }] } },
        } as never)
      },
    })
    const run = await startTestRun(service!, agent, 'invalid output')
    const paused = await waitForPaused(agent, run.id)
    expect(paused?.error).toBe('Agent stopped with completed: structured_output tool call failed: invalid arguments: outcome is required')
  })

  it('distinguishes token limits and interruptions', async () => {
    const limitedAgent = setup({ stopReason: 'max-tokens' })
    const limitedRun = await startTestRun(service!, limitedAgent, 'token limit')
    const limited = await waitForPaused(limitedAgent, limitedRun.id)
    expect(limited?.error).toContain('output-token limit')
    expect(limited?.error).toContain('maxTokens')
    await service!.close()

    const abortedAgent = setup({ stopReason: 'aborted' })
    const abortedRun = await startTestRun(service!, abortedAgent, 'interrupted')
    const aborted = await waitForPaused(abortedAgent, abortedRun.id)
    expect(aborted?.error).toContain('interrupted before returning a final result')
    expect(aborted?.error).toContain('pause, cancellation, timeout, or disposal')
  })

  it('does not let a structured field hide a provider failure', async () => {
    const agent = setup({
      stopReason: 'error',
      structured: { outcome: 'needs_clarification', summary: 'need info', artifact: '# need info' },
    })
    const run = await startTestRun(service!, agent, 'failed result')
    const paused = await waitForPaused(agent, run.id)
    expect(paused?.status).toBe('paused')
    expect(paused?.error).toContain('DSH emitted no provider diagnostic')
  })

  it('keeps a committed result when an explicit pause races its settlement', async () => {
    let runId = ''
    const agent = setup({
      stopReason: 'aborted',
      structured: { outcome: 'needs_clarification', summary: 'need info', artifact: '# need info' },
      dispatch: async () => { await service!.pause(agent, runId) },
    })
    const run = await startTestRun(service!, agent, 'pause race')
    runId = run.id
    let paused = await waitForPaused(agent, run.id)
    for (let attempt = 0; attempt < 1000 && !paused?.stages.requirements?.history[0]?.output; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 5))
      paused = await service!.get(agent, run.id)
    }
    expect(paused?.status).toBe('paused')
    expect(paused?.error ?? '').not.toContain('Agent stopped')
    expect(paused?.stages.requirements?.history[0]?.output?.artifact).toContain('# need info')
  })

  it('adds stage context to activation and infrastructure failures', async () => {
    const startAgent = setup({ startError: new Error('child limit reached') })
    const startRun = await startTestRun(service!, startAgent, 'start failure')
    const startFailure = await waitForPaused(startAgent, startRun.id)
    expect(startFailure?.error).toContain('Could not start stage agent')
    expect(startFailure?.error).toContain('child limit reached')
    expect(startFailure?.error).toContain('provider/model configuration')
    await service!.close()

    const resultAgent = setup({ resultError: new Error('capture crashed') })
    const resultRun = await startTestRun(service!, resultAgent, 'result failure')
    const resultFailure = await waitForPaused(resultAgent, resultRun.id)
    expect(resultFailure?.error).toContain('did not return a result (child child-1)')
    expect(resultFailure?.error).toContain('capture crashed')
  })

  it('releases the subscription after every activation', async () => {
    const agent = setup({ stopReason: 'error', output: [] })
    const first = await startTestRun(service!, agent, 'first failing run')
    await waitForPaused(agent, first.id)
    expect(hooksDuringActivation).toBeGreaterThan(0)
    expect(hookCount(ctx)).toBe(0)

    const second = await startTestRun(service!, agent, 'second failing run')
    await waitForPaused(agent, second.id)
    expect(hooksDuringActivation).toBeGreaterThan(0)
    expect(hookCount(ctx)).toBe(0)
  })

  it('asks every stage to submit through the structured output tool', async () => {
    const agent = setup({ structured: { outcome: 'needs_clarification', summary: 'need info', artifact: '# need info' } })
    const run = await startTestRun(service!, agent, 'er-1001【260100】【中控】城市显示错误')
    await waitForPaused(agent, run.id)
    expect(prompts[0]).toContain('提交方式')
    expect(prompts[0]).toContain('结构化输出工具')
  })
})
