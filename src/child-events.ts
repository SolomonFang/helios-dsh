import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'

/**
 * Capture a sub agent's session events while the child is still alive.
 *
 * DSH disposes a local child — removing it from `ctx.agents` — *before* it
 * settles `activation.result` (see `finishDisposal` in `@deepseek-ai/dsh-subagent`).
 * Any registry read after `await activation.result` therefore returns
 * `undefined`, which used to erase both the provider failure detail and the
 * tool evidence a testing stage must bind to. The only reliable moment to read
 * the child's log is while the activation is still running, so this module
 * subscribes to `session/event` right after `startActivation` and keeps a
 * bounded, per-child projection of the events Helios needs.
 *
 * The capture never decides anything: it only records. Judgement stays in the
 * existing pure helpers (`bindPassedChecksToHost`, `failureDetailOf`,
 * `salvageTextOf`), and every external read degrades to "less evidence"
 * instead of throwing, so a missing child can never mask the original failure.
 */

/** The evidence-relevant subset of one child session event. */
export interface CapturedChildEvent {
  readonly type: 'tool/call' | 'tool/result' | 'turn/end'
  readonly seq?: number
  readonly data: unknown
}

/** Salvaged assistant text, split by source so the newest attempt wins. */
export interface CapturedTexts {
  readonly attempts: readonly string[]
  readonly messages: readonly string[]
}

export interface ChildEventCapture {
  readonly childId: string
  /** Collected own events in arrival order (backfilled events first). */
  events(): readonly CapturedChildEvent[]
  /** Last `turn/end` provider error formatted as `<code>: <message>`. */
  failureDetail(): string | undefined
  /** Salvageable assistant text: newest attempt stream, else newest message. */
  salvageText(): string | undefined
  /** Release the subscription; idempotent on every activation exit path. */
  dispose(): void
}

/** Per-child event ceiling; trimming only ever loses evidence, never invents it. */
const MAX_EVENTS = 2000
/** Per-source text ceiling, keeping the newest attempt and the newest message. */
const MAX_TEXTS = 4
/** Defensive cap for one salvaged text, so a runaway stream cannot pin memory. */
const MAX_TEXT_CHARS = 1_000_000

const EVIDENCE_TYPES = new Set<string>(['tool/call', 'tool/result', 'turn/end'])

interface ChildSession {
  readonly id?: unknown
  isOwnSeq?(seq: number): boolean
  ownEvents?(): readonly unknown[]
}

/** Project one session event onto the evidence subset, or drop it. */
export function projectChildEvent(event: unknown): CapturedChildEvent | undefined {
  const record = event as { type?: unknown; seq?: unknown; data?: unknown } | undefined
  const type = typeof record?.type === 'string' ? record.type : undefined
  if (!type || !EVIDENCE_TYPES.has(type)) return undefined
  const seq = typeof record?.seq === 'number' ? record.seq : undefined
  const data = record?.data
  const projected = type === 'tool/call'
    ? projectToolCall(data)
    : type === 'tool/result'
      ? projectToolResult(data)
      : projectTurnEnd(data)
  if (!projected) return undefined
  return {
    type: type as CapturedChildEvent['type'],
    data: projected,
    ...(seq === undefined ? {} : { seq }),
  }
}

function projectToolCall(data: unknown): unknown | undefined {
  const record = data as { callId?: unknown; name?: unknown; arguments?: unknown } | undefined
  if (typeof record?.callId !== 'string' || typeof record.name !== 'string' || typeof record.arguments !== 'string') return undefined
  return { callId: record.callId, name: record.name, arguments: record.arguments }
}

function projectToolResult(data: unknown): unknown | undefined {
  const record = data as { message?: { toolCallId?: unknown; isError?: unknown } } | undefined
  const callId = record?.message?.toolCallId
  if (typeof callId !== 'string') return undefined
  return { message: { toolCallId: callId, isError: record?.message?.isError === true } }
}

function projectTurnEnd(data: unknown): unknown | undefined {
  const reason = (data as { reason?: unknown } | undefined)?.reason
  if (!reason || typeof reason !== 'object') return undefined
  const detail = reason as { kind?: unknown; error?: { code?: unknown; message?: unknown } }
  const code = typeof detail.error?.code === 'string' ? detail.error.code : undefined
  const message = typeof detail.error?.message === 'string' ? detail.error.message : undefined
  return {
    reason: {
      ...(typeof detail.kind === 'string' ? { kind: detail.kind } : {}),
      ...(code === undefined && message === undefined ? {} : { error: { ...(code === undefined ? {} : { code }), ...(message === undefined ? {} : { message }) } }),
    },
  }
}

/** Join the streamed text deltas of one attempt record list. */
function streamText(stream: unknown): string {
  if (!Array.isArray(stream)) return ''
  const parts: string[] = []
  for (const record of stream) {
    const item = record as { type?: unknown; texts?: unknown }
    if (item?.type !== 'text-chunks' || !Array.isArray(item.texts)) continue
    for (const text of item.texts) if (typeof text === 'string') parts.push(text)
  }
  return parts.join('')
}

/** Join the committed text blocks of one assistant message. */
function messageText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    const record = block as { type?: unknown; text?: unknown }
    if (record?.type === 'text' && typeof record.text === 'string') parts.push(record.text)
  }
  return parts.join('\n\n')
}

/**
 * Extract salvageable assistant text from one event.
 *
 * A committed `assistant/message` prefers its text blocks; when the model ended
 * on a tool call the last committed message has none, so its stream is used
 * instead. `assistant/attempt` only ever carries a stream.
 */
export function textOfChildEvent(event: unknown): { source: 'attempt' | 'message'; text: string } | undefined {
  const record = event as { type?: unknown; data?: { message?: { content?: unknown }; stream?: unknown } } | undefined
  if (record?.type === 'assistant/message') {
    const text = messageText(record.data?.message?.content) || streamText(record.data?.stream)
    return text.trim() ? { source: 'message', text } : undefined
  }
  if (record?.type === 'assistant/attempt') {
    const text = streamText(record.data?.stream)
    return text.trim() ? { source: 'attempt', text } : undefined
  }
  return undefined
}

/**
 * Last `turn/end` provider error as `<code>: <message>`.
 *
 * Only the last `turn/end` counts: when it is not an error the turn finished,
 * and an earlier failed attempt must not be reported as this run's cause.
 */
export function failureDetailOf(events: readonly CapturedChildEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!event || event.type !== 'turn/end') continue
    const reason = (event.data as { reason?: { kind?: unknown; error?: { code?: unknown; message?: unknown } } } | undefined)?.reason
    if (reason?.kind !== 'error') return undefined
    const code = typeof reason.error?.code === 'string' ? reason.error.code : ''
    const message = typeof reason.error?.message === 'string' ? reason.error.message : ''
    return [code, message].filter(Boolean).join(': ') || undefined
  }
  return undefined
}

/** Newest attempt stream text wins; otherwise the newest committed message. */
export function salvageTextOf(texts: CapturedTexts): string | undefined {
  const attempt = [...texts.attempts].reverse().find(text => text.trim())
  if (attempt) return attempt
  return [...texts.messages].reverse().find(text => text.trim())
}

function readChildSession(ctx: Context, childId: string): ChildSession | undefined {
  try {
    const agent = ctx.agents.get(childId as never) as { session?: ChildSession } | undefined
    return agent?.session
  } catch {
    // A missing registry or an already-disposed child is just "unreadable":
    // live subscription still works, and the caller falls back safely.
    return undefined
  }
}

/**
 * Only accept events owned by the child itself.
 *
 * A fork-backed child's log starts with the parent's seed events; replaying
 * that log without the `isOwnSeq` split would report a parent failure as the
 * child's error. Live events are already child-owned, so a session without the
 * guard (tests, custom events) keeps everything.
 */
function isOwnEvent(emitting: unknown, handle: ChildSession | undefined, event: { seq?: unknown }): boolean {
  const seq = typeof event.seq === 'number' ? event.seq : undefined
  if (seq === undefined) return true
  for (const candidate of [emitting, handle]) {
    const own = (candidate as { isOwnSeq?: (value: number) => boolean } | undefined)?.isOwnSeq
    if (typeof own !== 'function') continue
    try {
      return own.call(candidate, seq)
    } catch {
      return true
    }
  }
  return true
}

/**
 * Backfill the child's own events once, right after subscribing.
 *
 * `startActivation` returns after the prompt is queued, so the child may have
 * emitted events before the listener exists. The synchronous read fills that
 * window and `seq` deduplication keeps live events from doubling it.
 *
 * `ownEvents()` is a deprecated synchronous read (dsh-session prohibits new
 * callers), used here exactly once because it is the only public way to split
 * a fork seed. Everything else goes through the live subscription.
 */
function ownEventsOf(session: ChildSession | undefined): readonly unknown[] {
  try {
    return typeof session?.ownEvents === 'function' ? session.ownEvents() : []
  } catch {
    return []
  }
}

export function captureChildEvents(ctx: Context, childId: string | number): ChildEventCapture {
  const id = String(childId)
  const events: CapturedChildEvent[] = []
  const seqs = new Set<number>()
  const attempts: string[] = []
  const messages: string[] = []
  let released: (() => boolean) | undefined
  let disposed = false
  let trimmed = false

  const absorb = (event: unknown) => {
    const projected = projectChildEvent(event)
    if (projected) {
      if (projected.seq !== undefined) {
        if (seqs.has(projected.seq)) return
        seqs.add(projected.seq)
      }
      events.push(projected)
      if (events.length > MAX_EVENTS) {
        const dropped = events.shift()
        if (dropped?.seq !== undefined) seqs.delete(dropped.seq)
        if (!trimmed) {
          trimmed = true
          ctx.logger.warn('Helios child event buffer for %s exceeded %d events; the oldest evidence was dropped.', id, MAX_EVENTS)
        }
      }
    }
    const text = textOfChildEvent(event)
    if (!text) return
    const list = text.source === 'attempt' ? attempts : messages
    list.push(text.text.slice(0, MAX_TEXT_CHARS))
    if (list.length > MAX_TEXTS) list.shift()
  }

  // The child is still registered here: DSH disposes it only when the
  // activation settles. Losing the handle costs the backfill and the fork
  // split, never the live capture.
  const session = readChildSession(ctx, id)

  try {
    released = ctx.on('session/event', (emitting: Session, event: SessionEvent) => {
      try {
        // The plugin listens on the shared bus; only its own child matters.
        if (String(emitting?.id) !== id) return
        if (!isOwnEvent(emitting, session, event)) return
        absorb(event)
      } catch (error) {
        ctx.logger.warn('Helios child event capture failed: %o', error)
      }
    })
  } catch (error) {
    ctx.logger.warn('Helios could not observe child session %s: %o', id, error)
  }

  // Subscribe first, then backfill in the same synchronous frame: no gap, no
  // duplicate, and a fork seed never leaks into the child's own evidence.
  for (const event of ownEventsOf(session)) absorb(event)

  return {
    childId: id,
    events: () => events,
    failureDetail: () => failureDetailOf(events),
    salvageText: () => salvageTextOf({ attempts, messages }),
    dispose: () => {
      if (disposed) return
      disposed = true
      try {
        released?.()
      } catch {
        // The Host may already have reclaimed the listener.
      }
    },
  }
}
