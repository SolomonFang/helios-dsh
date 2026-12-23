import type { DatabaseSync } from 'node:sqlite'
import type { ActivityMetrics } from './activity.js'
import { addUsage, emptyUsage, usageSchema } from './usage.js'
import { idChunks, placeholders } from './sql-batch.js'

interface Event {
  kind: string
  stage: string
  attempt: number
  at: string
  started: string | null
  ended: string | null
  action: string | null
  final: number | null
  rework: number | null
  confirmationId: string | null
  state: string | null
  verified: number | null
  appliedRisk: string | null
  usage: string | null
  agent: string | null
}

function elapsed(from: string | null, to: string | null) {
  if (!from || !to) return null
  const delta = Date.parse(to) - Date.parse(from)
  return Number.isFinite(delta) && delta >= 0 ? delta : null
}

/** Fold the entire journal, never just the displayed page or clipped stage
 * history. Select only scalars so old artifacts/feedback stay out of memory. */
export function activityMetrics(db: DatabaseSync, runId: string): ActivityMetrics {
  return journalReader(db)(runId).metrics
}

/** Reuse the statement and the single-run counting rules across a cohort. */
export function journalReader(db: DatabaseSync, runIds?: readonly string[]) {
  if (runIds) {
    const folded = new Map<string, ReturnType<typeof foldJournal>>()
    for (const chunk of idChunks([...new Set(runIds)])) {
      const statement = db.prepare(`SELECT run_id AS runId, json_extract(payload, '$.kind') AS kind,
        json_extract(payload, '$.stage') AS stage, json_extract(payload, '$.attempt') AS attempt,
        json_extract(payload, '$.at') AS at, json_extract(payload, '$.startedAt') AS started,
        json_extract(payload, '$.endedAt') AS ended, json_extract(payload, '$.action') AS action,
        json_extract(payload, '$.final') AS final, json_extract(payload, '$.rework') AS rework,
        json_extract(payload, '$.confirmationId') AS confirmationId, json_extract(payload, '$.state') AS state,
        json_extract(payload, '$.verified') AS verified, json_extract(payload, '$.appliedRisk') AS appliedRisk,
        json_extract(payload, '$.usage') AS usage, json_extract(payload, '$.agent') AS agent
        FROM run_evidence WHERE run_id IN (${placeholders(chunk.length)}) ORDER BY run_id, seq`)
      let current: string | undefined
      let events: Event[] = []
      const flush = () => { if (current) folded.set(current, foldJournal(events)) }
      for (const event of statement.iterate(...chunk) as unknown as Iterable<Event & { runId: string }>) {
        if (event.runId !== current) {
          flush()
          current = event.runId
          events = []
        }
        events.push(event)
      }
      flush()
    }
    return (runId: string) => folded.get(runId) ?? foldJournal([])
  }
  const statement = db.prepare(`SELECT json_extract(payload, '$.kind') AS kind,
    json_extract(payload, '$.stage') AS stage, json_extract(payload, '$.attempt') AS attempt,
    json_extract(payload, '$.at') AS at, json_extract(payload, '$.startedAt') AS started,
    json_extract(payload, '$.endedAt') AS ended, json_extract(payload, '$.action') AS action,
    json_extract(payload, '$.final') AS final, json_extract(payload, '$.rework') AS rework,
    json_extract(payload, '$.confirmationId') AS confirmationId, json_extract(payload, '$.state') AS state,
    json_extract(payload, '$.verified') AS verified, json_extract(payload, '$.appliedRisk') AS appliedRisk,
    json_extract(payload, '$.usage') AS usage, json_extract(payload, '$.agent') AS agent
    FROM run_evidence WHERE run_id = ? ORDER BY seq`)
  return (runId: string) => foldJournal(statement.iterate(runId) as unknown as Iterable<Event>)
}

function foldJournal(events: Iterable<Event>) {
  let firstRequestedAt: string | undefined
  let appliedAt: string | undefined
  let verified: boolean | undefined
  let appliedRisk: string | undefined
  const stages = new Map<string, ActivityMetrics['stages'][number]>()
  const usage = emptyUsage()
  const rework = new Set<string>()
  const confirmations = new Set<string>()
  let decisions = 0
  let firstKey: string | undefined
  let firstAcceptance: ActivityMetrics['firstAcceptance'] = 'unknown'
  let open: { key: string; at: string } | undefined
  let wait = 0
  let closed = 0
  let missing = false
  for (const event of events) {
    const key = `${event.stage}:${event.attempt}`
    if (event.kind === 'delivery' && event.state === 'applied' && !appliedAt) {
      appliedAt = event.at
      appliedRisk = event.appliedRisk ?? undefined
      if (event.verified !== null) verified = event.verified === 1
    }
    if (event.kind === 'execution') {
      const row = stages.get(event.stage) ?? { stage: event.stage, attempts: 0, executionMs: 0 }
      if (event.agent) row.agent = event.agent
      row.usage ??= emptyUsage()
      const sample = event.usage ? usageSchema.parse(JSON.parse(event.usage)) : { ...emptyUsage(), missingExecutions: 1 }
      addUsage(row.usage, sample)
      addUsage(usage, sample)
      row.attempts++
      const duration = elapsed(event.started, event.ended)
      row.executionMs = duration === null || row.executionMs === null ? null : row.executionMs + duration
      stages.set(event.stage, row)
      if (event.rework) rework.add(key)
    } else if (event.kind === 'approval_requested') {
      if (open) missing = true
      open = { key, at: event.at }
      if (event.final) {
        firstRequestedAt ??= event.at
        firstKey ??= key
        if (firstKey === key) firstAcceptance = 'pending'
      }
    } else if (event.kind === 'approval_interrupted' || event.kind === 'decision') {
      if (event.kind === 'decision') {
        decisions++
        if (event.action === 'skipped') continue
        if (event.action === 'rejected') rework.add(key)
      }
      if (!open || open.key !== key) {
        missing = true
        continue
      }
      const duration = elapsed(open.at, event.at)
      if (duration === null) missing = true
      else wait += duration
      closed++
      open = undefined
      if (firstKey === key) firstAcceptance = event.action === 'approved' || event.action === 'rejected' ? event.action : 'interrupted'
    } else if (event.kind === 'accept_rebase' && event.confirmationId) {
      // One revalidation command may confirm several repositories at once.
      confirmations.add(event.confirmationId)
    } else if (event.kind === 'baseline' || event.kind === 'delivery' || event.kind === 'accept_rebase') decisions++
  }
  const rows = [...stages.values()]
  const metrics: ActivityMetrics = {
    usage,
    executionMs: rows.length && rows.every(row => row.executionMs !== null) ? rows.reduce((sum, row) => sum + row.executionMs!, 0) : null,
    approvalWaitMs: missing || !closed ? null : wait,
    ...(open ? { waitingSince: open.at } : {}),
    decisions: decisions + confirmations.size, firstAcceptance, reworkRequests: rework.size, stages: rows,
  }
  return { metrics, firstRequestedAt, appliedAt, verified, appliedRisk }
}
