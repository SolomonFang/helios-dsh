import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunStore } from '../src/run-store.js'
import { emptyControl, type CohortReport, type ControlData } from '../src/cohort.js'
import { comparison, exportCohort, hourlyRate } from '../src/cohort-comparison.js'
import { emptyUsage } from '../src/usage.js'
import { emptyPilotQuality } from '../src/quality.js'
import { emptyPilotEffort } from '../src/effort.js'
import { makeRun } from './helpers.js'

const now = Date.parse('2026-12-10T00:00:00Z')
const day = 86_400_000
const iso = (n: number) => new Date(now + n * day).toISOString()
const create = { action: 'create', code: 'B01', days: 7, workspace: '/private' } as const
const show = { action: 'show', code: 'B01' } as const
const control: ControlData = { ...emptyControl(), outcome: 'verified', first: 'approved', seconds: 600, modelUsd: 1, quality: 'clean' }
const record = { action: 'record', code: 'B01', slot: 1, revision: 0, data: control } as const
const stores: RunStore[] = []
let dir: string
let file: string
let store: RunStore
function open(profile = 'team') {
  const s = new RunStore(file, profile)
  stores.push(s)
  return s
}
function save(run: ReturnType<typeof makeRun>, db = store) {
  db.save({ session: { id: run.sessionId } } as Agent, run, 'journal')
}
function run(req: string, date = 0, workspace = '/private', db = store) {
  const r = makeRun({ id: randomUUID(), sessionId: randomUUID(), status: 'failed', createdAt: iso(date), task: '=PRIVATE_TASK()',
    ...(req ? { identity: { requirementId: req, iterationId: '260100', title: 'not exported', baselineCandidates: [], warnings: [] } } : {}),
    preflight: { workspace, stages: [], repositoryCount: 1, repositoryScanComplete: true, hasGitBaseline: true, warnings: [], checkedAt: iso(date) } })
  save(r, db)
  return r
}
function row(r: CohortReport, key: string) {
  return comparison(r, 'en', 60).rows.find(x => x.key === key)!
}

describe('fixed pilot cohorts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    dir = mkdtempSync(join(tmpdir(), 'helios-cohort-'))
    file = join(dir, 'pilot.sqlite')
    store = open()
  })
  afterEach(() => {
    for (const s of stores.splice(0)) s.close()
    rmSync(dir, { recursive: true, force: true })
    vi.useRealTimers()
  })

  it('pins first-start membership, but admits later retries of a selected identity after restart', () => {
    expect(() => store.cohort(create)).toThrow('No matching')
    run('ER-1', -8)
    run('er-1', 0)
    const included = run('ER-2', -7)
    run('ER-2', -1)
    run('ER-3', 0, '/private2')
    run('', -1)
    const initial = store.cohort(create).report!
    expect(initial.size).toBe(2)
    expect(initial.helios).toEqual(store.pilot({ days: 7, workspace: '/private' }).total)
    expect(initial.helios).toMatchObject({ runs: 3, standalone: 1 })
    expect(initial.slots.some(s => s.runId === included.id)).toBe(true)
    expect(() => store.cohort(create)).toThrow('already exists')
    store.close()
    store = open()
    vi.setSystemTime(now + day * 60)
    run('er-2', 60)
    run('ER-4', 60)
    run('ER-2', 60, '/other')
    run('', 60)
    const later = store.cohort(show).report!
    expect(later.slots).toEqual(initial.slots)
    expect(later.helios).toMatchObject({ samples: 2, runs: 4, standalone: 1, failed: 2 })
    expect(later.asOf).toBe(iso(60))
    expect(later.createdAt).toBe(iso(0))
    expect(store.pilot({ days: 7 }).total.runs).toBe(3)
  })

  it('binds deletion to all cohort memberships and rejects a newly linked batch', () => {
    const selected = run('ER-delete', 0)
    store.cohort(create)
    const first = store.deletionImpact(selected.id)
    expect(first.codes).toEqual(['B01'])
    expect(store.checkDeletion(selected.id, first.token)).toBe(first.token)
    store.cohort({ ...create, code: 'B02' })
    expect(store.deletionImpact(selected.id).codes).toEqual(['B01', 'B02'])
    expect(() => store.checkDeletion(selected.id, first.token)).toThrow('STALE_DELETE')
    selected.deletedAt = iso(1)
    expect(() => store.save({ session: { id: selected.sessionId } } as Agent,
      selected, { deletionToken: first.token })).toThrow('STALE_DELETE')
    expect(store.getGlobal(selected.id)?.deletedAt).toBeUndefined()
    const current = store.deletionImpact(selected.id)
    store.save({ session: { id: selected.sessionId } } as Agent, selected, { deletionToken: current.token })
    expect(store.getGlobal(selected.id)).toBeUndefined()
    expect(() => store.deletionImpact(selected.id)).toThrow('Unknown run')
  })

  it('retains missing slots for deleted originals and deleted retries even before a report read', () => {
    const a = run('ER-1')
    run('ER-2')
    store.cohort(create)
    const b = run('ER-2')
    for (const r of [a, b]) {
      r.deletedAt = iso(0)
      save(r)
    }
    run('ER-1')
    const r = store.cohort(show).report!
    expect(r.size).toBe(2)
    expect(r.slots.every(s => s.missing)).toBe(true)
    expect(r.slots[0]?.runId).toBeNull()
    expect(JSON.stringify(r)).not.toContain(a.id)
    expect(row(r, 'delivery').helios).toBeNull()
    expect(exportCohort(r, 'en', 'md')).toContain('2 samples missing')
  })

  it('keeps codes and revisions isolated, rejecting stale edits and retaining append-only withdrawals', () => {
    run('ER-1')
    const other = open('elsewhere')
    const peer = open()
    store.cohort(create)
    expect(other.cohort({ action: 'list' }).batches).toEqual([])
    expect(() => other.cohort(record)).toThrow('Unknown batch')
    run('ER-1', 0, '/private', other)
    other.cohort(create)
    expect(() => store.cohort({ ...record, slot: 2 })).toThrow('Unknown slot')
    expect(store.cohort(record).report?.revision).toBe(1)
    expect(() => peer.cohort(record)).toThrow('Stale')
    expect(other.cohort(show).report?.slots[0]?.data).toBeNull()
    expect(peer.cohort(show).report?.slots[0]?.data).toEqual(control)
    const updated = peer.cohort({ ...record, revision: 1, data: { ...control, seconds: 0 } }).report!
    expect(row(updated, 'minutes').control).toBe(0)
    const withdrawn = store.cohort({ ...record, revision: 2, data: null }).report!
    expect(withdrawn.revision).toBe(3)
    expect(row(withdrawn, 'minutes').control).toBeNull()
    const db = new DatabaseSync(file)
    try {
      expect(db.prepare('SELECT count(*) n FROM pilot_controls').get()?.n).toBe(3)
      expect(() => db.exec('DELETE FROM pilot_controls')).toThrow('immutable')
      expect(() => db.exec('UPDATE pilot_controls SET data=NULL')).toThrow('immutable')
      expect(JSON.stringify(db.prepare('SELECT * FROM pilot_slots').all())).not.toMatch(/ER-1|private/)
    } finally { db.close() }
  })

  it('rejects oversize selections without silently truncating the fixed cohort', () => {
    const r = run('ER-1')
    const db = new DatabaseSync(file)
    try {
      db.exec('BEGIN')
      const insert = db.prepare(`INSERT INTO runs (id,session_id,task,status,current_stage,workflow_id,mode,workspace,created_at,updated_at,snapshot,profile)
        SELECT ?,session_id,task,status,current_stage,workflow_id,mode,workspace,created_at,updated_at,'{}',profile FROM runs WHERE id=?`)
      for (let i = 0; i < 500; i++) insert.run(randomUUID(), r.id)
      db.exec('COMMIT')
      expect(() => store.cohort(create)).toThrow('Over 500')
      expect(store.cohort({ action: 'list' }).batches).toHaveLength(0)
    } finally { db.close() }
  })

  it('updates ongoing reviews and never reports a partial cohort as a complete comparison', () => {
    const r = run('ER-1')
    r.status = 'completed'
    r.deliveryState = 'pending'
    save(r)
    const initial = store.cohort(create).report!
    expect(row(initial, 'delivery').helios).toBeNull()
    r.deliveryState = 'applied'
    save(r)
    const applied = store.cohort(record).report!
    expect(row(applied, 'defects').helios).toBeNull()
    vi.setSystemTime(now + 8 * day)
    store.quality({ runId: r.id, action: 'confirm', revision: 0 })
    const reviewed = store.cohort(show).report!
    expect(row(reviewed, 'defects')).toMatchObject({ helios: 0, control: 0, delta: 0 })
    expect(row(reviewed, 'model').helios).toBeNull()
    expect(row(reviewed, 'minutes').helios).toBeNull()
    expect(row(reviewed, 'first').delta).toBeNull()
    expect(row(reviewed, 'cost').delta).toBeNull()
  })

  it('uses all labor and retries, percentage points and complete review denominators in both export formats', () => {
    run('ER-1'); run('ER-2'); run('ER-3')
    store.cohort(create)
    store.cohort(record)
    store.cohort({ ...record, revision: 1, slot: 2, data: { ...control, quality: 'affected', first: 'rejected', repairSeconds: 60, repairUsd: 2 } })
    const r = store.cohort({ ...record, revision: 2, slot: 3, data: { ...emptyControl(), outcome: 'notApplied', first: 'none', seconds: 600, modelUsd: 1 } }).report!
    Object.assign(r.helios, { runs: 4, meteredRuns: 4, verifiedApplied: 2, applied: 2, failed: 1, firstApproved: 2,
      usage: { ...emptyUsage(), measured: 4, attempts: 4, priced: 4, estimatedUsd: 1.5 },
      quality: { ...emptyPilotQuality(), reviewed: 2, affected: 1, cleanVerified: 1, repairSeconds: 600, repairUsd: 0.5 },
      effort: { ...emptyPilotEffort(), confirmedSamples: 3, seconds: 1800 } })
    expect(row(r, 'first')).toMatchObject({ helios: 100, control: 50, delta: 50 })
    expect(row(r, 'perVerified')).toMatchObject({ helios: 15, control: 15, delta: 0 })
    expect(row(r, 'cost')).toMatchObject({ helios: 15.75, control: 16.5, delta: -0.75 })
    expect(row(r, 'adjusted')).toMatchObject({ helios: 42, control: 36, delta: 6 })
    const md = exportCohort(r, 'zh', 'md', 60)
    const csv = exportCohort(r, 'en', 'csv', 60)
    expect(md).toContain('| 7 日质量成本 (USD) | 42 | 36 | 6 |')
    expect(csv).toContain('"42","36","6"')
    expect(csv).toContain('"hourly_usd"')
    expect(exportCohort(r, 'zh', 'md')).not.toContain('15.75')
    for (const text of [md, csv]) {
      expect(text).not.toMatch(/PRIVATE_TASK|ER-1|private|sessionId|runId|byCause|repairSeconds/)
      for (const s of r.slots) expect(text).not.toContain(s.runId!)
    }
    r.slots[1]!.data!.repairUsd = null
    expect(row(r, 'adjusted').delta).toBeNull()
    expect(row(r, 'cost').delta).toBe(-0.75)
    r.slots[0]!.data!.quality = 'unknown'
    expect(row(r, 'defects').delta).toBeNull()
    r.helios.unratedApplied = 1
    expect(row(r, 'delivery').delta).toBeNull()
    expect(hourlyRate('0')).toBe(0)
    expect(hourlyRate('60.25')).toBe(60.25)
    for (const s of ['', '1e2', '60.001', '-1', '1000001']) expect(hourlyRate(s)).toBeNull()
  })
})
