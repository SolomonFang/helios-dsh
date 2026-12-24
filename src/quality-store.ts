import type { DatabaseSync } from 'node:sqlite'
import { defectCount, emptyQualityData, qualityDataSchema, qualityQuerySchema, qualityReportSchema,
  type QualityQuery, type QualityReport } from './quality.js'
import { idChunks, placeholders } from './sql-batch.js'
import { visibleRunProfile } from './visibility.js'

export const qualitySchema = `
  CREATE TABLE IF NOT EXISTS run_quality (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    applied_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    confirmed INTEGER NOT NULL CHECK(confirmed IN (0,1)),
    data TEXT NOT NULL CHECK(json_valid(data)),
    PRIMARY KEY(run_id,revision)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS immutable_quality BEFORE UPDATE ON run_quality
    BEGIN SELECT RAISE(ABORT,'Helios quality records are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS protect_quality BEFORE DELETE ON run_quality
    WHEN EXISTS (SELECT 1 FROM runs WHERE id=OLD.run_id AND json_extract(snapshot,'$.deletedAt') IS NULL)
    BEGIN SELECT RAISE(ABORT,'Delete the run before removing quality records'); END;
`

const windowMs = 7 * 86_400_000
const visible = `${visibleRunProfile('runs')} AND delivery_state='applied'
  AND CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.deletedAt') IS NULL ELSE 0 END`
const application = `(SELECT json_extract(payload,'$.at') FROM run_evidence WHERE run_id=runs.id
  AND json_extract(payload,'$.kind')='delivery' AND json_extract(payload,'$.state')='applied' ORDER BY seq LIMIT 1)`

// The due queue is run-level, not limited to a pilot window or the run-center page.
export function dueReviews(db: DatabaseSync, profile: string, after = '') {
  db.exec('BEGIN')
  try {
    const read = qualityReader(db, Date.now())
    const rows = db.prepare(`SELECT id, created_at, ${application} AS applied_at FROM runs
      WHERE ${visible} AND id > ? ORDER BY id`).iterate(profile, after)
    const items: { runId: string; dueAt: string }[] = []
    let next: string | undefined
    for (const row of rows) {
      const state = read(String(row.id), Date.parse(String(row.created_at)), row.applied_at as string | undefined)
      if (state.status !== 'due' || !state.dueAt) continue
      if (items.length === 20) { next = items.at(-1)!.runId; break }
      items.push({ runId: state.runId, dueAt: state.dueAt })
    }
    db.exec('COMMIT')
    return { items, ...(next ? { after: next } : {}) }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** Caller selects applied runs within a single visible profile and read snapshot.
 * Never infer a deadline from the mutable run update or workflow finish time. */
export function qualityReader(db: DatabaseSync, now: number, runIds?: readonly string[]) {
  const savedByRun = new Map<string, { revision: number; applied_at: string; updated_at: string; confirmed: number; data: string }>()
  if (runIds) {
    for (const chunk of idChunks([...new Set(runIds)])) {
      const statement = db.prepare(`SELECT run_id AS runId, revision, applied_at, updated_at, confirmed, data
        FROM run_quality WHERE run_id IN (${placeholders(chunk.length)}) ORDER BY run_id, revision DESC`)
      for (const row of statement.iterate(...chunk) as unknown as Iterable<{ runId: string; revision: number; applied_at: string; updated_at: string; confirmed: number; data: string }>) {
        if (!savedByRun.has(row.runId)) savedByRun.set(row.runId, row)
      }
    }
  }
  const last = runIds ? undefined : db.prepare(`SELECT revision, applied_at, updated_at, confirmed, data FROM run_quality
    WHERE run_id=? ORDER BY revision DESC LIMIT 1`)
  return (runId: string, created: number, appliedAt: string | undefined): QualityReport => {
    const unknown: QualityReport = { runId, status: 'unknown', revision: 0, data: emptyQualityData() }
    if (!appliedAt || !qualityReportSchema.shape.appliedAt.safeParse(appliedAt).success) return unknown
    const at = Date.parse(appliedAt)
    if (!(at >= created && at <= now)) return unknown
    const saved = runIds ? savedByRun.get(runId) : last!.get(runId) as { revision: number; applied_at: string; updated_at: string; confirmed: number; data: string } | undefined
    if (saved && saved.applied_at !== appliedAt) return unknown
    const due = at + windowMs
    const reviewedAt = Date.parse(String(saved?.updated_at))
    const reviewed = saved?.confirmed === 1 && reviewedAt >= due && reviewedAt <= now
    return { runId, appliedAt, dueAt: new Date(due).toISOString(),
      status: now < due ? 'observing' : reviewed ? 'reviewed' : 'due',
      revision: Number(saved?.revision ?? 0), ...(saved ? { updatedAt: String(saved.updated_at) } : {}),
      data: saved ? qualityDataSchema.parse(JSON.parse(String(saved.data))) : emptyQualityData() }
  }
}

export function quality(db: DatabaseSync, profile: string, input: QualityQuery): QualityReport {
  const query = qualityQuerySchema.parse(input)
  const { runId, action } = query
  db.exec(action === 'show' ? 'BEGIN' : 'BEGIN IMMEDIATE')
  try {
    const row = db.prepare(`SELECT created_at, ${application} AS applied_at FROM runs WHERE id=? AND ${visible}`).get(runId, profile)
    if (!row) throw new Error(`Unknown applied run: ${runId}`)
    const now = Date.now()
    const read = qualityReader(db, now)
    const created = Date.parse(String(row.created_at))
    const appliedAt = row.applied_at as string | undefined
    let state = read(runId, created, appliedAt)
    if (query.action !== 'show') {
      if (state.revision !== query.revision) throw new Error('复核记录已更新，请刷新。Stale quality revision.')
      if (!state.appliedAt || (state.updatedAt && Date.parse(state.updatedAt) > now)) throw new Error('无法核对应用时间或时钟倒退。Check application time and Host clock.')
      if (action === 'confirm' && state.status !== 'due') throw new Error('仅能确认到期未复核的记录。Review is not due.')
      const data = query.action === 'save' ? query.data : state.data
      if (action === 'confirm' && !defectCount(data)) {
        data.repairSeconds ??= 0
        data.repairUsd ??= 0
      }
      db.prepare(`INSERT INTO run_quality(run_id,revision,applied_at,updated_at,confirmed,data) VALUES (?,?,?,?,?,?)`)
        .run(runId, state.revision + 1, state.appliedAt, new Date(now).toISOString(), Number(action === 'confirm'), JSON.stringify(data))
      state = read(runId, created, appliedAt)
    }
    const result = qualityReportSchema.parse(state)
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
