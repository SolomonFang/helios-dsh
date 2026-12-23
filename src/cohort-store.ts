import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { cohortQuerySchema, cohortResultSchema, controlSchema, deletionImpactSchema, type CohortQuery, type CohortReport, type CohortResult } from './cohort.js'
import { foldPilot, pilotRows, type RunRow } from './pilot-report.js'

// Membership is independent of the rolling query. Only opaque keys survive a
// deletion: never duplicate a task, workspace, requirement identifier or artifact.
export const cohortSchema = `
  CREATE TABLE IF NOT EXISTS pilot_batches (
    profile TEXT NOT NULL, code TEXT NOT NULL, created_at TEXT NOT NULL, days INTEGER NOT NULL,
    size INTEGER NOT NULL, PRIMARY KEY(profile,code)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS pilot_slots (
    profile TEXT NOT NULL, code TEXT NOT NULL, slot INTEGER NOT NULL, identity_key TEXT NOT NULL,
    PRIMARY KEY(profile,code,slot), UNIQUE(profile,code,identity_key),
    FOREIGN KEY(profile,code) REFERENCES pilot_batches(profile,code)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS pilot_lookup ON pilot_slots(profile,identity_key);
  CREATE TABLE IF NOT EXISTS pilot_members (
    profile TEXT NOT NULL, code TEXT NOT NULL, slot INTEGER NOT NULL, member_key TEXT NOT NULL, original INTEGER NOT NULL,
    PRIMARY KEY(profile,code,slot,member_key),
    FOREIGN KEY(profile,code,slot) REFERENCES pilot_slots(profile,code,slot)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS pilot_controls (
    profile TEXT NOT NULL, code TEXT NOT NULL, slot INTEGER NOT NULL, revision INTEGER NOT NULL,
    recorded_at TEXT NOT NULL, data TEXT CHECK(data IS NULL OR json_valid(data)),
    PRIMARY KEY(profile,code,revision), FOREIGN KEY(profile,code,slot) REFERENCES pilot_slots(profile,code,slot)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS pilot_member_lookup ON pilot_members(profile,member_key,code);
  CREATE INDEX IF NOT EXISTS pilot_latest_control ON pilot_controls(profile,code,slot,revision DESC);
  CREATE TRIGGER IF NOT EXISTS immutable_control BEFORE UPDATE ON pilot_controls
    BEGIN SELECT RAISE(ABORT,'Helios controls are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS protect_control BEFORE DELETE ON pilot_controls
    BEGIN SELECT RAISE(ABORT,'Helios controls are immutable'); END;
`

function key(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

/** Read all memberships, including locked retries, in the same snapshot as the
 * run and its independent effort/review revisions. Never infer from a report. */
export function deletionImpact(db: DatabaseSync, profile: string, runId: string) {
  const row = db.prepare(`SELECT session_id, updated_at, write_version,
    (SELECT MAX(revision) FROM run_effort WHERE run_id=runs.id) AS effort,
    (SELECT MAX(revision) FROM run_quality WHERE run_id=runs.id) AS quality,
    (SELECT json_group_array(code) FROM (
       SELECT DISTINCT code FROM pilot_members WHERE profile=? AND member_key=? ORDER BY code
    )) AS codes FROM runs WHERE id=? AND (profile IS NULL OR profile=?) AND json_extract(snapshot,'$.deletedAt') IS NULL`)
    .get(profile, key(runId), runId, profile)
  if (!row) throw new Error(`Unknown run: ${runId}`)
  const codes: unknown = JSON.parse(String(row.codes))
  const token = key(JSON.stringify([profile, runId, row.session_id, row.write_version, row.effort, row.quality, codes]))
  return deletionImpactSchema.parse({ runId, sessionId: row.session_id, updatedAt: row.updated_at, codes, token })
}

export function assertDeletionImpact(db: DatabaseSync, profile: string, runId: string, token: string | undefined) {
  if (!token || deletionImpact(db, profile, runId).token !== token) {
    throw new Error('STALE_DELETE: 删除确认缺失或影响已变化，请重新查看。Review the current deletion impact and confirm again.')
  }
  return token
}

// Called inside the workflow save. Track retries even if removed before the
// next report read, so deleting an expensive failure cannot improve the result.
export function rememberRetry(db: DatabaseSync, profile: string, runId: string) {
  if (!db.prepare('SELECT 1 FROM pilot_batches WHERE profile=? LIMIT 1').get(profile)) return
  for (const row of pilotRows(db, profile, undefined, runId)) {
    db.prepare(`INSERT INTO pilot_members(profile,code,slot,member_key,original)
      SELECT profile,code,slot,?,0 FROM pilot_slots WHERE profile=? AND identity_key=?
      ON CONFLICT DO NOTHING`).run(key(runId), profile, key(row.cohort))
  }
}

function create(db: DatabaseSync, profile: string, query: Extract<CohortQuery, { action: 'create' }>, now: number) {
  const { code, days, workspace } = query
  if (db.prepare('SELECT 1 FROM pilot_batches WHERE profile=? AND code=?').get(profile, code)) throw new Error('Batch code already exists. 批次代号已存在。')
  const from = now - days * 86_400_000
  const selected = new Map<string, string[]>()
  let current: string | undefined
  for (const row of pilotRows(db, profile, workspace)) {
    const start = Date.parse(row.created_at)
    if (!Number.isFinite(start) || start > now) continue
    if (row.cohort !== current) {
      current = row.cohort
      if (start < from) continue
      if (selected.size >= 500) throw new Error('Over 500 samples; narrow scope. 样本超过 500，请缩小范围。')
      selected.set(current, [])
    }
    selected.get(current)?.push(row.id)
  }
  if (!selected.size) throw new Error('No matching samples. 没有符合条件的样本。')
  db.prepare('INSERT INTO pilot_batches VALUES (?,?,?,?,?)').run(profile, code, new Date(now).toISOString(), days, selected.size)
  const slot = db.prepare('INSERT INTO pilot_slots VALUES (?,?,?,?)')
  const member = db.prepare('INSERT INTO pilot_members VALUES (?,?,?,?,1)')
  let index = 0
  for (const [identity, ids] of selected) {
    slot.run(profile, code, ++index, key(identity))
    for (const id of ids) member.run(profile, code, index, key(id))
  }
}

function report(db: DatabaseSync, profile: string, batch: CohortResult['batches'][number], days: number, revision: number, now: number): CohortReport {
  const { code } = batch
  const slots: CohortReport['slots'] = []
  const byIdentity = new Map<string, { slot: CohortReport['slots'][number]; expected: Map<string, boolean> }>()
  for (const row of db.prepare(`SELECT slot, identity_key, (SELECT data FROM pilot_controls c
    WHERE c.profile=s.profile AND c.code=s.code AND c.slot=s.slot ORDER BY revision DESC LIMIT 1) AS data
    FROM pilot_slots s WHERE profile=? AND code=? ORDER BY slot`).iterate(profile, code)) {
    const slot = { slot: Number(row.slot), runId: null, missing: false,
      data: row.data === null ? null : controlSchema.parse(JSON.parse(String(row.data))) }
    slots.push(slot)
    byIdentity.set(String(row.identity_key), { slot, expected: new Map() })
  }
  for (const row of db.prepare(`SELECT identity_key,member_key,original FROM pilot_members JOIN pilot_slots USING(profile,code,slot)
    WHERE profile=? AND code=?`).iterate(profile, code)) {
    byIdentity.get(String(row.identity_key))!.expected.set(String(row.member_key), row.original === 1)
  }
  function* included(): Iterable<RunRow> {
    for (const row of pilotRows(db, profile)) {
      const group = byIdentity.get(key(row.cohort))
      if (!group || !(Date.parse(row.created_at) <= now)) continue
      const member = key(row.id)
      if (group.expected.get(member)) group.slot.runId ??= row.id
      group.expected.delete(member)
      yield row
    }
  }
  const { total, asOf } = foldPilot(db, included(), now, -Infinity)
  for (const { slot, expected } of byIdentity.values()) slot.missing = expected.size > 0 || slot.runId === null
  return { ...batch, days, revision, slots, helios: total, asOf }
}

export function cohort(db: DatabaseSync, profile: string, input: CohortQuery): CohortResult {
  const query = cohortQuerySchema.parse(input)
  db.exec(query.action === 'create' || query.action === 'record' ? 'BEGIN IMMEDIATE' : 'BEGIN')
  try {
    const now = Date.now()
    if (query.action === 'create') create(db, profile, query, now)
    const batches = db.prepare(`SELECT code,created_at AS createdAt,size FROM pilot_batches
      WHERE profile=? ORDER BY created_at DESC,code`).all(profile) as CohortResult['batches']
    const result: CohortResult = { batches }
    if (query.action !== 'list') {
      const { code } = query
      const batch = batches.find(item => item.code === code)
      if (!batch) throw new Error('Unknown batch. 批次不存在。')
      const days = Number(db.prepare('SELECT days FROM pilot_batches WHERE profile=? AND code=?').get(profile, code)!.days)
      let revision = Number(db.prepare('SELECT MAX(revision) AS rev FROM pilot_controls WHERE profile=? AND code=?').get(profile, code)?.rev ?? 0)
      if (query.action === 'record') {
        if (query.revision !== revision) throw new Error('Stale batch revision. 对照已变化，请刷新。')
        if (query.slot > batch.size) throw new Error('Unknown slot. 对照槽位不存在。')
        db.prepare('INSERT INTO pilot_controls VALUES (?,?,?,?,?,?)').run(profile, code, query.slot, ++revision,
          new Date(now).toISOString(), query.data === null ? null : JSON.stringify(query.data))
      }
      result.report = report(db, profile, batch, days, revision, now)
    }
    const checked = cohortResultSchema.parse(result)
    db.exec('COMMIT')
    return checked
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
