import { Context } from '@deepseek-ai/cordis'
import { childMeter } from '../src/child-usage.js'
import { emptyUsage } from '../src/usage.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  captureChildEvents,
  failureDetailOf,
  projectAgentError,
  projectChildEvent,
  salvageTextOf,
  structuredOutputFailureOf,
  textOfChildEvent,
  type CapturedChildEvent,
} from '../src/child-events.js'

type Hooks = Record<string, unknown[]>

function hookCount(ctx: Context): number {
  const hooks = (ctx.events as unknown as { _hooks?: Hooks })._hooks?.['session/event']
  return hooks?.length ?? 0
}

const session = (id: string, extra: Record<string, unknown> = {}): unknown => ({ id, ...extra })

function emit(ctx: Context, id: string, event: Record<string, unknown>): void {
  ctx.emit('session/event', session(id) as never, event as never)
}

const malformed = (seq = 9): Record<string, unknown> => ({
  type: 'turn/end',
  seq,
  data: { turn: 1, reason: { kind: 'error', error: { code: 'MALFORMED_RESPONSE', message: 'DeepSeek Messages stream: tool input is invalid JSON' } } },
})

const completedTurn = (seq: number): Record<string, unknown> => ({ type: 'turn/end', seq, data: { turn: 1, reason: { kind: 'completed' } } })

const bashCall = (seq: number, callId = 'call-test'): Record<string, unknown> => ({
  type: 'tool/call',
  seq,
  data: { turn: 1, step: 1, callId, name: 'bash', arguments: JSON.stringify({ command: 'pnpm test' }) },
})

const bashResult = (seq: number, callId = 'call-test'): Record<string, unknown> => ({
  type: 'tool/result',
  seq,
  data: { turn: 1, step: 1, message: { toolCallId: callId, isError: false, content: [{ type: 'text', text: '1 passed' }] } },
})

describe('child event projection', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('projects only evidence events and keeps their seq', () => {
    expect(projectChildEvent(bashCall(3))).toEqual({
      type: 'tool/call',
      seq: 3,
      data: { callId: 'call-test', name: 'bash', arguments: '{"command":"pnpm test"}' },
    })
    expect(projectChildEvent(bashResult(4))).toEqual({
      type: 'tool/result',
      seq: 4,
      data: { message: { toolCallId: 'call-test', isError: false, outputHash: expect.any(String), content: '1 passed' } },
    })
    expect(projectChildEvent(malformed(5))).toEqual({
      type: 'turn/end',
      seq: 5,
      data: { reason: { kind: 'error', error: { code: 'MALFORMED_RESPONSE', message: 'DeepSeek Messages stream: tool input is invalid JSON' } } },
    })
    expect(projectChildEvent({ type: 'assistant/message', seq: 1, data: { message: { content: [] } } })).toBeUndefined()
    expect(projectChildEvent({ type: 'step/start', seq: 2, data: { turn: 1, step: 1 } })).toBeUndefined()
    expect(projectChildEvent({ type: 'tool/call', seq: 6, data: { callId: 'call-x', name: 'bash' } })).toBeUndefined()
  })

  it('formats the last turn/end provider error', () => {
    const events: CapturedChildEvent[] = [projectChildEvent(malformed(9))!]
    expect(failureDetailOf(events)).toBe('MALFORMED_RESPONSE: DeepSeek Messages stream: tool input is invalid JSON')
    // A later completed turn is the real outcome: an older error is not reported.
    expect(failureDetailOf([projectChildEvent(malformed(9))!, projectChildEvent(completedTurn(10))!])).toBeUndefined()
    expect(failureDetailOf([])).toBeUndefined()
  })

  it('retains an uncommitted agent error until a later turn ends', () => {
    const failure = projectAgentError({
      agent: { id: 'child-1' },
      error: { code: 'TRANSPORT', message: 'socket reset', status: 503, requestId: 'req-42' },
    })!
    expect(failureDetailOf([failure])).toBe('TRANSPORT: socket reset (HTTP 503, request req-42)')
    expect(failureDetailOf([failure, projectChildEvent(completedTurn(10))!])).toBeUndefined()
  })

  it('extracts structured-output validation feedback', () => {
    const events = [
      projectChildEvent({ type: 'tool/call', seq: 1, data: { callId: 'output-1', name: 'structured_output', arguments: '{}' } })!,
      projectChildEvent({ type: 'tool/result', seq: 2, data: { message: { toolCallId: 'output-1', isError: true, content: [{ type: 'text', text: 'Error: invalid arguments: outcome is required' }] } } })!,
    ]
    expect(structuredOutputFailureOf(events)).toBe('structured_output tool call failed: invalid arguments: outcome is required')
  })

  it('salvages streamed text before committed text', () => {
    expect(salvageTextOf({ attempts: ['partial progress'], messages: ['full reply'] })).toBe('partial progress')
    expect(salvageTextOf({ attempts: ['   '], messages: ['older', 'newest reply'] })).toBe('newest reply')
    expect(salvageTextOf({ attempts: [], messages: [] })).toBeUndefined()
  })

  it('reads text from committed messages and streamed attempts', () => {
    expect(textOfChildEvent({
      type: 'assistant/message',
      data: { message: { content: [{ type: 'reasoning', text: 'thinking' }, { type: 'text', text: 'final answer' }] }, stream: [] },
    })).toEqual({ source: 'message', text: 'final answer' })
    expect(textOfChildEvent({
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'reasoning', text: 'thinking' }, { type: 'tool-call', name: 'bash' }] },
        stream: [{ type: 'text-chunks', texts: ['已完成只读探索', '与设计。'] }],
      },
    })).toEqual({ source: 'message', text: '已完成只读探索与设计。' })
    expect(textOfChildEvent({
      type: 'assistant/attempt',
      data: { stream: [{ type: 'text-chunks', texts: ['part one'] }, { type: 'tool-call-chunks', args: ['{}'] }] },
    })).toEqual({ source: 'attempt', text: 'part one' })
    expect(textOfChildEvent({ type: 'assistant/attempt', data: { stream: [] } })).toBeUndefined()
  })
})

describe('child event capture', () => {
  it('meters only own calls once across backfill, live overlap, sibling sessions and disposal', async () => {
    const ctx = new Context()
    const message = (seq: number) => ({ seq, type: 'assistant/message', data: {
      turn: 1, step: seq, usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
    } })
    const session = { readEvents: async () => [message(5)], isOwnSeq: (seq: number) => seq >= 5 }
    ctx.provide('agents', { get: () => ({ session }) } as unknown as Context['agents'])
    const u = emptyUsage()
    const capture = captureChildEvents(ctx, 'child', childMeter(u, []))
    emit(ctx, 'parent', message(6))
    emit(ctx, 'child', message(1))
    emit(ctx, 'child', message(5))
    emit(ctx, 'child', message(6))
    await capture.ready()
    capture.dispose()
    emit(ctx, 'child', message(7))
    expect(u).toMatchObject({ activations: 1, attempts: 2, measured: 2, totalTokens: 60 })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('captures while alive and releases the subscription on dispose', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = new Context()
    const capture = captureChildEvents(ctx, 'child-1')
    expect(hookCount(ctx)).toBe(1)

    emit(ctx, 'child-1', bashCall(1))
    emit(ctx, 'child-1', bashResult(2))
    emit(ctx, 'child-1', malformed(3))
    expect(capture.events().map(event => event.type)).toEqual(['tool/call', 'tool/result', 'turn/end'])
    expect(capture.failureDetail()).toBe('MALFORMED_RESPONSE: DeepSeek Messages stream: tool input is invalid JSON')

    capture.dispose()
    expect(hookCount(ctx)).toBe(0)
    emit(ctx, 'child-1', malformed(4))
    expect(capture.events()).toHaveLength(3)
    expect(() => capture.dispose()).not.toThrow()
  })

  it('captures agent errors that never reached the session log', () => {
    const ctx = new Context()
    const capture = captureChildEvents(ctx, 'child-1')
    ctx.emit('agent/error', {
      agent: { id: 'child-1', session: { id: 'child-1' } },
      turn: 1,
      step: 1,
      error: Object.assign(new Error('connection reset'), { code: 'TRANSPORT' }),
    } as never)
    expect(capture.failureDetail()).toBe('TRANSPORT: connection reset')
    capture.dispose()
  })

  it('keeps buffers isolated per child', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = new Context()
    const first = captureChildEvents(ctx, 'child-a')
    const second = captureChildEvents(ctx, 'child-b')
    emit(ctx, 'child-a', malformed(1))
    emit(ctx, 'child-b', {
      type: 'turn/end',
      seq: 1,
      data: { turn: 1, reason: { kind: 'error', error: { code: 'STREAM_CLOSED', message: 'stream closed' } } },
    })
    emit(ctx, 'child-a', bashCall(2, 'call-a'))
    emit(ctx, 'child-b', bashCall(2, 'call-b'))

    expect(first.failureDetail()).toBe('MALFORMED_RESPONSE: DeepSeek Messages stream: tool input is invalid JSON')
    expect(second.failureDetail()).toBe('STREAM_CLOSED: stream closed')
    expect(first.events().flatMap(event => event.type === 'tool/call' ? [(event.data as { callId: string }).callId] : [])).toEqual(['call-a'])
    expect(second.events().flatMap(event => event.type === 'tool/call' ? [(event.data as { callId: string }).callId] : [])).toEqual(['call-b'])
    first.dispose()
    second.dispose()
  })

  it('splits fork seeds with isOwnSeq', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = new Context()
    // Event 0 is the inherited parent seed; only seq >= 2 belong to the child.
    const stub = {
      id: 'child-fork',
      inheritedEventCount: 2,
      isOwnSeq: (seq: number) => seq >= 2,
      readEvents: async (fromSeq: number) => {
        expect(fromSeq).toBe(2)
        return [bashCall(2, 'call-own'), bashResult(3, 'call-own')]
      },
    }
    ctx.provide('agents', { get: () => ({ session: stub }) } as unknown as Context['agents'])
    const capture = captureChildEvents(ctx, 'child-fork')
    await capture.ready()

    // Replayed parent failure must not be reported as the child's own error.
    ctx.emit('session/event', session('child-fork') as never, {
      type: 'turn/end',
      seq: 0,
      data: { turn: 0, reason: { kind: 'error', error: { code: 'PARENT', message: 'parent turn failed' } } },
    } as never)
    expect(capture.events().map(event => event.type)).toEqual(['tool/call', 'tool/result'])
    expect(capture.failureDetail()).toBeUndefined()

    ctx.emit('session/event', session('child-fork') as never, malformed(4) as never)
    expect(capture.failureDetail()).toBe('MALFORMED_RESPONSE: DeepSeek Messages stream: tool input is invalid JSON')
    capture.dispose()
  })

  it('degrades without an agent registry', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = new Context()
    const capture = captureChildEvents(ctx, 'child-1')
    emit(ctx, 'child-1', malformed(1))
    expect(capture.failureDetail()).toBe('MALFORMED_RESPONSE: DeepSeek Messages stream: tool input is invalid JSON')
    expect(capture.events()).toHaveLength(1)
    expect(capture.salvageText()).toBeUndefined()
    capture.dispose()
  })

  it('bounds the buffer without inventing evidence', () => {
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const capture = captureChildEvents(ctx, 'child-1')
    for (let seq = 0; seq <= 2000; seq += 1) emit(ctx, 'child-1', bashCall(seq, `call-${seq}`))
    const events = capture.events()
    expect(events).toHaveLength(2000)
    expect((events[0]?.data as { callId?: string }).callId).toBe('call-1')
    expect((events.at(-1)?.data as { callId?: string }).callId).toBe('call-2000')
    expect(warn).toHaveBeenCalled()
    capture.dispose()
  })

  it('deduplicates backfill and live events by seq', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = new Context()
    const stub = {
      id: 'child-1',
      readEvents: async () => [bashCall(5), bashResult(6)],
    }
    ctx.provide('agents', { get: () => ({ session: stub }) } as unknown as Context['agents'])
    const capture = captureChildEvents(ctx, 'child-1')
    await capture.ready()
    expect(capture.events()).toHaveLength(2)
    emit(ctx, 'child-1', bashCall(5))
    emit(ctx, 'child-1', bashResult(6))
    expect(capture.events()).toHaveLength(2)
    emit(ctx, 'child-1', malformed(7))
    expect(capture.events()).toHaveLength(3)
    capture.dispose()
  })

  it('salvages assistant text observed while the child is alive', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = new Context()
    const capture = captureChildEvents(ctx, 'child-1')
    emit(ctx, 'child-1', {
      type: 'assistant/attempt',
      seq: 1,
      data: { turn: 1, step: 1, stream: [{ type: 'text-chunks', texts: ['', '已完成只读探索与设计。'] }] },
    })
    expect(capture.salvageText()).toBe('已完成只读探索与设计。')
    capture.dispose()
  })
})
