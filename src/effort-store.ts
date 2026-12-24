import type { DatabaseSync } from 'node:sqlite'
import { effortQuerySchema, effortReportSchema, emptyEffortCategories, maxEffortSeconds,
  type EffortCategory, type EffortReport, type EffortQuery } from './effort.js'
import { idChunks, placeholders } from './sql-batch.js'
import { visibleRunProfile } from './visibility.js'

// Immutable corrections consume exactly one older entry. No progress save,
// workflow retry or UI refresh can implicitly start, stop or change a timer.
export const effortSchema = `
  CREATE TABLE IF NOT EXISTS run_effort (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('start','stop','cancel','add','edit','remove','confirm')),
    at TEXT NOT NULL,
    category TEXT,
    seconds INTEGER CHECK(seconds BETWEEN 1 AND ${maxEffortSeconds}),
    replaces INTEGER,
    evidence_seq INTEGER,
    confirmed_status TEXT,
    PRIMARY KEY(run_id,revision), UNIQUE(run_id,replaces)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS effort_starts ON run_effort(run_id,revision) WHERE action='start';
  CREATE TRIGGER IF NOT EXISTS immutable_effort BEFORE UPDATE ON run_effort
    BEGIN SELECT RAISE(ABORT,'Helios effort is immutable'); END;
  CREATE TRIGGER IF NOT EXISTS protect_effort BEFORE DELETE ON run_effort
    WHEN EXISTS (SELECT 1 FROM runs WHERE id = OLD.run_id AND json_extract(snapshot, '$.deletedAt') IS NULL)
    BEGIN SELECT RAISE(ABORT,'Delete the run before removing effort'); END;
`

const visible = `${visibleRunProfile('r')} AND CASE WHEN json_valid(r.snapshot) THEN json_extract(r.snapshot, '$.deletedAt') IS NULL ELSE 0 END`
const current = `NOT EXISTS (SELECT 1 FROM run_effort newer WHERE newer.run_id=e.run_id AND newer.replaces=e.revision)`
const evidenceSeq = `COALESCE((SELECT MAX(seq) FROM run_evidence WHERE run_id=r.id),0)`
type Timer = NonNullable<EffortReport['active']>
type Run = { status: string; version: number; seq: number }

function activeTimer(db: DatabaseSync, profile: string) {
  return db.prepare(`SELECT e.run_id AS runId,e.category,e.at AS startedAt FROM run_effort e JOIN runs r ON r.id=e.run_id
    WHERE e.action='start' AND ${current} AND ${visible}`).get(profile) as Timer | undefined
}

interface EffortFact {
  runId: string
  revision: number
  action: string
  category: string | null
  seconds: number | null
  at: string
  evidence_seq: number | null
  confirmed_status: string | null
}

function foldEffort(facts: Iterable<EffortFact>, status: string, tailSeq: number, before?: number) {
  const byCategory = emptyEffortCategories()
  const entries: EffortReport['entries'] = []
  let totalSeconds = 0
  let revision = 0
  let confirmed = false
  let timing = false
  let more = false
  for (const e of facts) {
    if (!revision) {
      revision = Number(e.revision)
      timing = e.action === 'start'
      confirmed = e.action === 'confirm' && e.confirmed_status === status && e.evidence_seq === tailSeq
    }
    if (e.seconds === null) continue
    const category = e.category as EffortCategory
    const seconds = Number(e.seconds)
    totalSeconds += seconds
    byCategory[category] += seconds
    if (before === undefined || Number(e.revision) >= before) continue
    if (entries.length === 20) { more = true; continue }
    entries.push({ id: Number(e.revision), category, seconds, at: String(e.at),
      source: e.action === 'stop' ? 'timer' : e.action === 'edit' ? 'edit' : 'manual' })
  }
  const canConfirm = !timing && ['completed', 'failed', 'cancelled'].includes(status)
  return { revision, timing, totalSeconds, byCategory, confirmed, canConfirm, entries,
    ...(more ? { before: entries.at(-1)!.id } : {}) }
}

/** Caller selects only visible runs. Confirmation covers a terminal run and
 * its exact evidence tail, not the changing timestamp of a harmless save. */
export function effortReader(db: DatabaseSync, runIds?: readonly string[]) {
  if (runIds) {
    const facts = new Map<string, EffortFact[]>()
    const tails = new Map<string, number>()
    for (const chunk of idChunks([...new Set(runIds)])) {
      for (const row of db.prepare(`SELECT run_id AS runId, COALESCE(MAX(seq),0) AS seq
        FROM run_evidence WHERE run_id IN (${placeholders(chunk.length)}) GROUP BY run_id`).iterate(...chunk) as unknown as Iterable<{ runId: string; seq: number }>) {
        tails.set(row.runId, Number(row.seq))
      }
      const statement = db.prepare(`SELECT e.run_id AS runId,e.revision,e.action,e.category,e.seconds,e.at,e.evidence_seq,e.confirmed_status
        FROM run_effort e WHERE e.run_id IN (${placeholders(chunk.length)}) AND ${current} ORDER BY e.run_id,e.revision DESC`)
      for (const fact of statement.iterate(...chunk) as unknown as Iterable<EffortFact>) {
        const rows = facts.get(fact.runId) ?? []
        rows.push(fact)
        facts.set(fact.runId, rows)
      }
    }
    return (runId: string, status: string, before?: number) => foldEffort(facts.get(runId) ?? [], status, tails.get(runId) ?? 0, before)
  }
  const fact = db.prepare(`SELECT e.revision,e.action,e.category,e.seconds,e.at,e.evidence_seq,e.confirmed_status
    FROM run_effort e WHERE e.run_id=? AND ${current} ORDER BY e.revision DESC`)
  const tail = db.prepare(`SELECT ${evidenceSeq} AS seq FROM runs r WHERE r.id=?`)
  return (runId: string, status: string, before?: number) => {
    return foldEffort(fact.iterate(runId) as unknown as Iterable<EffortFact>, status, Number(tail.get(runId)?.seq ?? 0), before)
  }
}

function change(db: DatabaseSync, query: Exclude<EffortQuery, { action: 'show' }>, run: Run,
  state: ReturnType<ReturnType<typeof effortReader>>, active: Timer | undefined) {
  const { runId, action, revision } = query
  if (revision !== state.revision || (action === 'confirm' && query.runVersion !== run.version)) {
    throw new Error('记录已变化，请刷新后重试。Stale effort or run version; refresh first.')
  }
  if (state.timing && action !== 'stop' && action !== 'cancel') throw new Error('请先结束计时。Stop or cancel the timer first.')
  const now = Date.now()
  let category = 'category' in query ? query.category : null
  let seconds = 'seconds' in query ? query.seconds : null
  let replaces = null
  if (action === 'start' && active) throw new Error(`已有计时进行中。Active timer: /helios effort ${active.runId}`)
  if (action === 'stop' || action === 'cancel') {
    if (!state.timing || active?.runId !== runId) throw new Error('此运行没有计时。No active timer for this run.')
    replaces = revision
    category = active.category
    if (action === 'stop') {
      const elapsed = now - Date.parse(active.startedAt)
      if (elapsed < 0 || elapsed > maxEffortSeconds * 1000) throw new Error('计时异常或超过 12 小时，请放弃并补录。Cancel and enter the time manually.')
      if (elapsed < 1000) throw new Error('计时未满一秒。Wait at least one second or cancel.')
      seconds = Math.round(elapsed / 1000)
    }
  }
  if (action === 'edit' || action === 'remove') {
    const entry = db.prepare(`SELECT 1 FROM run_effort e WHERE e.run_id=? AND e.revision=? AND e.seconds IS NOT NULL AND ${current}`).get(runId, query.id)
    if (!entry) throw new Error('记录不存在或已被更正。Unknown or superseded effort entry.')
    replaces = query.id
  }
  if (action === 'confirm' && (!state.canConfirm || state.confirmed)) throw new Error('仅可确认已结束且未确认的运行。Only finished, unconfirmed runs can be confirmed.')
  db.prepare(`INSERT INTO run_effort (run_id,revision,action,at,category,seconds,replaces,evidence_seq,confirmed_status)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(runId, revision + 1, action, new Date(now).toISOString(), category, seconds, replaces,
    action === 'confirm' ? run.seq : null, action === 'confirm' ? run.status : null)
}

export function effort(db: DatabaseSync, profile: string, input: EffortQuery): EffortReport {
  const query = effortQuerySchema.parse(input)
  const { runId } = query
  // Serialize the profile-wide timer check, revision check and append across Hosts.
  db.exec(query.action === 'show' ? 'BEGIN' : 'BEGIN IMMEDIATE')
  try {
    const run = db.prepare(`SELECT status,write_version AS version,${evidenceSeq} AS seq FROM runs r
      WHERE r.id=? AND ${visible}`).get(runId, profile) as Run | undefined
    if (!run) throw new Error(`Unknown run: ${runId}`)
    const read = effortReader(db)
    if (query.action !== 'show') change(db, query, run, read(runId, run.status), activeTimer(db, profile))
    const cursor = query.action === 'show' ? query.before : undefined
    const state = read(runId, run.status, cursor ?? Number.MAX_SAFE_INTEGER)
    const active = activeTimer(db, profile)
    const report = effortReportSchema.parse({ runId, runVersion: run.version, ...state, ...(active ? { active } : {}) })
    db.exec('COMMIT')
    return report
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
