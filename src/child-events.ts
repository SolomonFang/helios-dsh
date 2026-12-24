import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionLogOffset, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'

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
  readonly type: 'tool/call' | 'tool/result' | 'turn/end' | 'agent/error'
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
  /** Latest provider error, including an `agent/error` without a committed turn end. */
  failureDetail(): string | undefined
  /** Last failed structured-output call, including its validation feedback. */
  structuredOutputFailure(): string | undefined
  /** Salvageable assistant text: newest attempt stream, else newest message. */
  salvageText(): string | undefined
  /** Wait for the public asynchronous fork/early-event backfill. */
  ready(): Promise<void>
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
  readonly inheritedEventCount?: number
  isOwnSeq?(seq: number): boolean
  readEvents?(fromSeq?: unknown, toSeqExclusive?: unknown): Promise<readonly unknown[]>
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
  const record = data as { message?: { toolCallId?: unknown; isError?: unknown; content?: unknown } } | undefined
  const message = record?.message
  const callId = message?.toolCallId
  if (typeof callId !== 'string') return undefined
  const text = Array.isArray(message?.content)
    ? message.content.flatMap(block => {
      const item = (block as { type?: unknown; text?: unknown } | undefined)
      return item?.type === 'text' && typeof item.text === 'string' ? [item.text] : []
    }).join('\n')
    : ''
  const limit = message?.isError === true ? 4000 : 12000
  const suffix = '\n...[output truncated]'
  const content = text.length > limit ? `${text.slice(0, limit - suffix.length)}${suffix}` : text
  const outputHash = createHash('sha256').update(JSON.stringify(message?.content ?? [])).digest('hex')
  return { message: { toolCallId: callId, isError: message?.isError === true, outputHash, ...(content ? { content } : {}) } }
}

interface ProjectedFailure {
  code?: string
  message?: string
  status?: number
  requestId?: string
}

function projectFailure(value: unknown): ProjectedFailure | undefined {
  if (value === undefined || value === null) return undefined
  const record = value as { code?: unknown; message?: unknown; failure?: unknown; status?: unknown; requestId?: unknown; name?: unknown }
  const failure = record.failure && typeof record.failure === 'object' ? record.failure as ProjectedFailure : record
  const code = typeof failure.code === 'string' ? failure.code : undefined
  const fallback = typeof record.name === 'string' ? record.name : String(value)
  const message = typeof failure.message === 'string' ? failure.message : fallback
  const status = typeof failure.status === 'number' ? failure.status : undefined
  const requestId = typeof failure.requestId === 'string' ? failure.requestId : undefined
  if (!code && !message && status === undefined && !requestId) return undefined
  return { ...(code ? { code } : {}), ...(message ? { message } : {}), ...(status === undefined ? {} : { status }), ...(requestId ? { requestId } : {}) }
}

function projectTurnEnd(data: unknown): unknown | undefined {
  const reason = (data as { reason?: unknown } | undefined)?.reason
  if (!reason || typeof reason !== 'object') return undefined
  const detail = reason as { kind?: unknown; error?: unknown }
  const error = projectFailure(detail.error)
  return {
    reason: {
      ...(typeof detail.kind === 'string' ? { kind: detail.kind } : {}),
      ...(error ? { error } : {}),
    },
  }
}

export function projectAgentError(payload: unknown): CapturedChildEvent | undefined {
  const record = payload as { error?: unknown } | undefined
  const error = projectFailure(record?.error)
  return error ? { type: 'agent/error', data: { error } } : undefined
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

function formatFailure(error: ProjectedFailure | undefined): string | undefined {
  if (!error) return undefined
  const detail = [error.code, error.message].filter(Boolean).join(': ')
  const metadata = [
    error.status === undefined ? '' : `HTTP ${error.status}`,
    error.requestId ? `request ${error.requestId}` : '',
  ].filter(Boolean).join(', ')
  return [detail, metadata ? `(${metadata})` : ''].filter(Boolean).join(' ') || undefined
}

/**
 * Latest failure as `<code>: <message>`, with provider metadata when present.
 *
 * A later turn ending supersedes an earlier transient `agent/error`, matching
 * DSH's own local-result capture. An `agent/error` after the last committed turn
 * is retained because it is precisely the failure that could not reach the log.
 */
export function failureDetailOf(events: readonly CapturedChildEvent[]): string | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type === 'agent/error') {
      return formatFailure((event.data as { error?: ProjectedFailure }).error)
    }
    if (!event || event.type !== 'turn/end') continue
    const reason = (event.data as { reason?: { kind?: unknown; error?: ProjectedFailure } } | undefined)?.reason
    return reason?.kind === 'error' ? formatFailure(reason.error) : undefined
  }
  return undefined
}

export function structuredOutputFailureOf(events: readonly CapturedChildEvent[]): string | undefined {
  const calls = new Map<string, string>()
  let failure: string | undefined
  for (const event of events) {
    if (event.type === 'tool/call') {
      const data = event.data as { callId?: unknown; name?: unknown }
      if (typeof data.callId === 'string' && typeof data.name === 'string') calls.set(data.callId, data.name)
    } else if (event.type === 'tool/result') {
      const message = (event.data as { message?: { toolCallId?: unknown; isError?: unknown; content?: unknown } }).message
      const callId = typeof message?.toolCallId === 'string' ? message.toolCallId : ''
      if (message?.isError !== true || calls.get(callId) !== 'structured_output') continue
      const content = typeof message.content === 'string' ? message.content.trim().replace(/^Error:\s*/, '') : ''
      failure = `structured_output tool call failed${content ? `: ${content}` : '; its arguments were rejected or the tool execution was interrupted'}`
    }
  }
  return failure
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
 * `readEvents()` is the public asynchronous reader. Sequence de-duplication
 * covers live events admitted while its backfill is still in flight.
 */
async function ownEventsOf(session: ChildSession | undefined): Promise<readonly unknown[]> {
  try {
    if (typeof session?.readEvents !== 'function') return []
    return await session.readEvents(SessionLogOffset(session.inheritedEventCount ?? 0))
  } catch {
    return []
  }
}

export function captureChildEvents(ctx: Context, childId: string | number, meter?: (event: unknown) => void): ChildEventCapture {
  const id = String(childId)
  const events: CapturedChildEvent[] = []
  const seqs = new Set<number>()
  const attempts: string[] = []
  const messages: string[] = []
  const releases: Array<() => boolean> = []
  let disposed = false
  let trimmed = false

  const append = (projected: CapturedChildEvent): boolean => {
    if (projected.seq !== undefined) {
      if (seqs.has(projected.seq)) return false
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
    return true
  }

  const absorb = (event: unknown) => {
    meter?.(event)
    const projected = projectChildEvent(event)
    if (projected && !append(projected)) return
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
    releases.push(ctx.on('session/event', (emitting: Session, event: SessionEvent) => {
      try {
        // The plugin listens on the shared bus; only its own child matters.
        if (String(emitting?.id) !== id) return
        if (!isOwnEvent(emitting, session, event)) return
        absorb(event)
      } catch (error) {
        ctx.logger.warn('Helios child event capture failed: %o', error)
      }
    }))
    releases.push(ctx.on('agent/error', (payload: { agent: Agent; turn: number; step: number; error: unknown }) => {
      try {
        const agent = payload.agent as Agent & { session?: { id?: unknown } }
        if (String(agent.session?.id ?? agent.id) !== id) return
        const projected = projectAgentError(payload)
        if (projected) append(projected)
      } catch (error) {
        ctx.logger.warn('Helios child error capture failed: %o', error)
      }
    }))
  } catch (error) {
    ctx.logger.warn('Helios could not observe child session %s: %o', id, error)
  }

  // Subscribe first, then backfill through readEvents. Sequence de-duplication
  // covers events admitted while the asynchronous read was in flight.
  const ready = ownEventsOf(session).then(events => {
    for (const event of events) absorb(event)
  })

  return {
    childId: id,
    events: () => events,
    failureDetail: () => failureDetailOf(events),
    structuredOutputFailure: () => structuredOutputFailureOf(events),
    salvageText: () => salvageTextOf({ attempts, messages }),
    ready: () => ready,
    dispose: () => {
      if (disposed) return
      disposed = true
      for (const release of releases) {
        try {
          release()
        } catch {
          // The Host may already have reclaimed the listener.
        }
      }
    },
  }
}
