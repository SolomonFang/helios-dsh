import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunStore } from '../src/run-store.js'
import { emptyQualityData } from '../src/quality.js'
import { renderQuality } from '../src/quality-command.js'
import { pilotReportSchema } from '../src/pilot.js'
import { renderPilot } from '../src/pilot-format.js'
import { makeRun } from './helpers.js'

const at = Date.parse('2026-12-03T02:00:00.000Z')
const week = 7 * 86400000
const iso = (date: number) => new Date(date).toISOString()
let dir: string
let file: string
let store: RunStore
let db: DatabaseSync
const stores: RunStore[] = []
function open(profile = 'quality') {
  const s = new RunStore(file, profile)
  stores.push(s)
  return s
}
function save(run: ReturnType<typeof makeRun>, s = store) {
  s.save({ session: { id: run.sessionId } } as Agent, run, 'journal')
}
function create(req = 'ER-1', s = store) {
  const r = makeRun({ id: randomUUID(), sessionId: randomUUID(), status: 'completed', deliveryState: 'applied',
    identity: { requirementId: req, iterationId: '260100', title: 'private', baselineCandidates: [], warnings: [] },
    preflight: { workspace: '/private', stages: [], repositoryCount: 1, repositoryScanComplete: true,
      hasGitBaseline: true, warnings: [], checkedAt: iso(at) } })
  save(r, s)
  return r
}
function applied(req = 'ER-1', when = at, extra = {}, s = store) {
  const r = create(req, s)
  db.prepare('INSERT INTO run_evidence VALUES (?,1,?,?)').run(r.id, 'delivery:1', JSON.stringify({
    kind: 'delivery', state: 'applied', at: iso(when), verified: true, revisions: [], ...extra,
  }))
  return r
}
function defects() {
  const data = emptyQualityData()
  data.byCause.implementation = 2
  data.byCause.testing = 1
  data.severe = 1
  return data
}
const show = (runId: string) => store.quality({ runId, action: 'show' })
const confirm = (runId: string, revision = 0) => store.quality({ runId, action: 'confirm', revision })
const pilot = () => pilotReportSchema.parse(store.pilot({ days: 30 }))

describe('seven-day post-delivery review', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    dir = mkdtempSync(join(tmpdir(), 'helios-quality-'))
    file = join(dir, 'data.sqlite')
    store = open()
    store.dueReviews()
    db = new DatabaseSync(file)
  })
  afterEach(() => {
    db.close()
    for (const s of stores.splice(0)) s.close()
    rmSync(dir, { recursive: true, force: true })
    vi.useRealTimers()
  })

  it('starts at the actual application, requiring explicit zero at exactly seven days without mutating evidence or effort', () => {
    const r = makeRun({ status: 'completed', deliveryState: 'pending' })
    save(r)
    const runId = r.id
    expect(() => show(runId)).toThrow('Unknown applied run')
    r.deliveryState = 'applied'
    save(r)
    const before = store.evidence(runId)
    expect(before.entries[0]?.fact).toMatchObject({ kind: 'delivery', appliedRisk: expect.stringMatching(/^L[1-4]$/) })
    const effort = store.effort({ runId, action: 'show' })
    vi.setSystemTime(at + week - 1)
    expect(show(runId)).toMatchObject({ appliedAt: iso(at), dueAt: iso(at + week), status: 'observing' })
    expect(() => confirm(runId)).toThrow('not due')
    expect(store.dueReviews().items).toEqual([])
    vi.setSystemTime(at + week)
    expect(store.dueReviews().items).toEqual([{ runId, dueAt: iso(at + week) }])
    expect(pilot().total.quality).toMatchObject({ due: 1, reviewed: 0 })
    expect(renderQuality(show(runId), 'zh')).toContain('不能视为无缺陷')
    expect(confirm(runId)).toMatchObject({ revision: 1, status: 'reviewed', data: { repairSeconds: 0, repairUsd: 0 } })
    expect(() => confirm(runId, 1)).toThrow('not due')
    expect(store.evidence(runId)).toEqual(before)
    expect(store.effort({ runId, action: 'show' })).toEqual(effort)
    expect(store.dueReviews().items).toHaveLength(0)
  })

  it('keeps drafts and corrections separate from confirmed counts across restarts and concurrent clients', () => {
    const r = applied('ER-2', at, { appliedRisk: 'L1' })
    const runId = r.id
    const other = open()
    const edit = { action: 'save', runId, data: defects(), revision: 0 } as const
    store.quality(edit)
    expect(() => other.quality(edit)).toThrow('Stale')
    expect(pilot().total.quality).toMatchObject({ observing: 1, reviewed: 0, severe: 0 })
    store.close()
    store = open()
    vi.setSystemTime(at + week)
    expect(show(runId).data).toEqual(edit.data)
    expect(renderQuality(show(runId), 'en')).toContain('Defects 3, severe 1')
    confirm(runId, 1)
    expect(pilot().total.quality).toMatchObject({ reviewed: 1, affected: 1, severeSamples: 1, lowRiskSevere: 1,
      missingSeconds: 1, missingUsd: 1, cleanVerified: 0, byCause: { implementation: 2, testing: 1 } })
    vi.setSystemTime(at + week - 1)
    expect(() => store.quality({ ...edit, revision: 2 })).toThrow('clock')
    vi.setSystemTime(at + week + 1)
    const data = { ...defects(), repairSeconds: 123, repairUsd: 0.000002 }
    data.byCause.implementation = 0
    expect(store.quality({ ...edit, revision: 2, data }).status).toBe('due')
    expect(pilot().total.quality?.reviewed).toBe(0)
    expect(() => confirm(runId, 2)).toThrow('Stale')
    confirm(runId, 3)
    expect(pilot().total.quality).toMatchObject({ repairSeconds: 123, repairUsd: 0.000002, missingSeconds: 0, missingUsd: 0,
      byCause: { implementation: 0, testing: 1 } })
    expect(db.prepare('SELECT count(*) n FROM run_quality').get()?.n).toBe(4)
    expect(() => db.exec('UPDATE run_quality SET confirmed=1')).toThrow('immutable')
    expect(() => db.exec('DELETE FROM run_quality')).toThrow('Delete the run')
    const loaded = other.getGlobal(runId)!
    loaded.deletedAt = iso(at + week + 1)
    save(loaded, other)
    expect(db.prepare('SELECT count(*) n FROM run_quality').get()?.n).toBe(0)
    expect(() => show(runId)).toThrow('Unknown applied run')
    expect(pilot().total.samples).toBe(0)
  })

  it('merges all applied retries and freezes calibration at application, never inferring verification or risk', () => {
    const a = applied('ER-1', at, { appliedRisk: 'L2' }).id
    const retry = applied('er-1', at + 1000).id
    const clean = applied('ER-2').id
    const noAcceptance = applied('ER-3', at, { verified: undefined }).id
    const legacy = applied('ER-4').id
    vi.setSystemTime(at + week)
    for (const runId of [a, legacy]) {
      store.quality({ runId, action: 'save', revision: 0, data: defects() })
      confirm(runId, 1)
    }
    confirm(clean)
    confirm(noAcceptance)
    expect(pilot().total.quality).toMatchObject({ reviewed: 3, observing: 1, cleanVerified: 1, affected: 1, lowRiskSevere: 0, unratedSevere: 1 })
    vi.setSystemTime(at + week + 1000)
    expect(pilot().total.quality?.due).toBe(1)
    store.quality({ runId: retry, action: 'save', revision: 0, data: { ...emptyQualityData(), repairSeconds: 600, repairUsd: 1 } })
    confirm(retry, 1)
    const report = pilot()
    expect(report.total).toMatchObject({ applied: 4, runs: 5, verifiedApplied: 3, quality: { reviewed: 4, affected: 2,
      severe: 2, lowRiskSevere: 1, cleanVerified: 1, unratedSevere: 1, byCause: { testing: 2, implementation: 4 } } })
    expect(report.byRisk[0]?.quality).toEqual(report.total.quality)
    expect(report.total.quality).toMatchObject({ missingSeconds: 2, missingUsd: 2, knownSeconds: 3, knownUsd: 3, repairSeconds: 600, repairUsd: 1 })
    expect(JSON.stringify(report)).not.toContain(a)
    expect(renderPilot(report, 'zh')).toContain('已复核中有缺陷 2/4')
    expect(renderPilot(report, 'en')).toContain('7-day reviews 4/4')
  })

  it('does not guess dates, trust future events, or expose other profiles', () => {
    const other = open('private')
    const hidden = applied('ER-9', at, {}, other).id
    const ids = [create('ER-1').id, applied('ER-2', at - week).id, applied('ER-3', at + week * 2).id,
      applied('ER-4', at, { at: 'Monday' }).id]
    vi.setSystemTime(at + week)
    for (const id of ids) {
      expect(show(id).status).toBe('unknown')
      expect(() => confirm(id)).toThrow('application time')
      expect(renderQuality(show(id), 'zh')).toBe('应用时间未知')
    }
    expect(() => confirm(hidden)).toThrow('Unknown applied run')
    expect(store.dueReviews().items).toHaveLength(0)
    expect(other.dueReviews().items).toHaveLength(1)
    expect(pilot().total.quality).toMatchObject({ unknown: 4, reviewed: 0 })
  })

  it('pages due runs without task contents or a first-start cutoff', () => {
    const ids = Array.from({ length: 22 }, () => applied().id).sort()
    vi.setSystemTime(at + 6 * week)
    const first = store.dueReviews()
    expect(first.items.map(row => row.runId)).toEqual(ids.slice(0, 20))
    const second = store.dueReviews(first.after)
    expect(second.items.map(row => row.runId)).toEqual(ids.slice(20))
    expect(second.after).toBeUndefined()
    expect(JSON.stringify(first)).not.toContain('private')
    expect(pilot().total.samples).toBe(0)
  })
})
