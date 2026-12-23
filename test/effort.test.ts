import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunStore } from '../src/run-store.js'
import { renderPilot } from '../src/pilot-format.js'
import { parseEffortCommand, renderEffort } from '../src/effort-command.js'
import { makeExecution, makeRun } from './helpers.js'

const at = Date.parse('2026-12-02T01:00:00Z')
const dbs: RunStore[] = []
let dir: string
let file: string
let store: RunStore
function open(profile = 'p') {
  const s = new RunStore(file, profile)
  dbs.push(s)
  return s
}
function save(run: ReturnType<typeof makeRun>, db = store) {
  db.save({ session: { id: run.sessionId } } as Agent, run, 'journal')
}
function create(id = 'ER-1', db = store) {
  const r = makeRun({ id: randomUUID(), sessionId: randomUUID(), status: 'failed',
    identity: { requirementId: id, iterationId: '260100', title: 'private', baselineCandidates: [], warnings: [] },
    preflight: { workspace: '/private', stages: [], repositoryCount: 1, repositoryScanComplete: true,
      hasGitBaseline: true, warnings: [], checkedAt: new Date(at).toISOString() } })
  save(r, db)
  return r
}
const show = (runId: string, db = store) => db.effort({ action: 'show', runId })
function confirm(runId: string) {
  const { revision, runVersion } = show(runId)
  return store.effort({ action: 'confirm', runId, revision, runVersion })
}
const pilot = () => store.pilot({ days: 7 }).total.effort!

describe('operator effort journal', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    dir = mkdtempSync(join(tmpdir(), 'helios-effort-'))
    file = join(dir, 'data.sqlite')
    store = open()
  })
  afterEach(() => {
    for (const db of dbs.splice(0)) db.close()
    rmSync(dir, { recursive: true, force: true })
    vi.useRealTimers()
  })

  it('persists one timer per profile across restarts without charging open timers or accepting duplicate writes', () => {
    const a = create().id
    const b = create().id
    const other = open('other')
    const c = create('ER-2', other).id
    const second = open()
    expect(() => show(a, other)).toThrow('Unknown run')
    expect(() => store.effort({ action: 'start', runId: c, revision: 0, category: 'review' })).toThrow('Unknown run')
    const begin = { runId: a, revision: 0, action: 'start', category: 'review' } as const
    const timer = store.effort(begin)
    expect(renderEffort(timer, 'en')).toContain(`effort ${a} stop --rev 1`)
    expect(() => second.effort(begin)).toThrow('Stale')
    expect(() => second.effort({ ...begin, runId: b })).toThrow('Active timer')
    expect(() => second.effort({ action: 'stop', runId: b, revision: 0 })).toThrow('No active timer')
    expect(() => confirm(a)).toThrow('Stop or cancel')
    expect(renderEffort(show(b), 'zh')).toContain(`/helios effort ${a}`)
    expect(show(c, other).active).toBeUndefined()
    other.effort({ ...begin, runId: c })
    store.close()
    store = open()
    vi.setSystemTime(at + 65500)
    expect(pilot()).toMatchObject({ seconds: 0, recordedSamples: 0, activeTimers: 1 })
    expect(show(a).active).toEqual(timer.active)
    const stop = { action: 'stop', revision: 1, runId: a } as const
    expect(store.effort(stop)).toMatchObject({ totalSeconds: 66, entries: [{ source: 'timer', category: 'review', seconds: 66 }] })
    expect(() => second.effort(stop)).toThrow('Stale')
    expect(pilot()).toMatchObject({ seconds: 66, recordedSamples: 1, activeTimers: 0 })
    expect(store.evidence(a).entries).toHaveLength(0)
    expect(show(a).runVersion).toBe(timer.runVersion)
  })

  it('requires manual recovery rather than swallowing backwards clocks or overnight gaps', () => {
    const runId = create().id
    store.effort({ runId, action: 'start', category: 'design', revision: 0 })
    expect(() => store.effort({ runId, action: 'stop', revision: 1 })).toThrow('one second')
    for (const offset of [-1, 43_200_001]) {
      vi.setSystemTime(at + offset)
      expect(() => store.effort({ runId, action: 'stop', revision: 1 })).toThrow('Cancel')
    }
    expect(store.effort({ runId, action: 'cancel', revision: 1 })).toMatchObject({ totalSeconds: 0, entries: [], confirmed: false })
    expect(pilot().recordedSamples).toBe(0)
    expect(confirm(runId)).toMatchObject({ totalSeconds: 0, confirmed: true })
    expect(pilot()).toMatchObject({ recordedSamples: 1, confirmedSamples: 1, secondsPerVerifiedApply: null })
  })

  it('retains corrections without summing superseded rows; deleting the run removes its ledger and timer', () => {
    const run = create()
    const runId = run.id
    const call = (cmd: string) => store.effort(parseEffortCommand([runId, ...cmd.split(' ')]).query)
    call('add review 360 --rev 0')
    const first = confirm(runId)
    expect(first.confirmed).toBe(true)
    expect(call('edit 1 rework 90 --rev 2')).toMatchObject({ confirmed: false, totalSeconds: 90,
      byCategory: { review: 0, rework: 90 }, entries: [{ id: 3, source: 'edit' }] })
    expect(() => call('remove 1 --rev 3')).toThrow('superseded')
    expect(() => call('remove 2 --rev 3')).toThrow('superseded')
    expect(call('remove 3 --rev 3').totalSeconds).toBe(0)
    call('start delivery --rev 4')
    const db = new DatabaseSync(file)
    try {
      expect(db.prepare('SELECT count(*) n FROM run_effort').get()?.n).toBe(5)
      expect(() => db.exec('UPDATE run_effort SET seconds=1')).toThrow('immutable')
      expect(() => db.exec('DELETE FROM run_effort')).toThrow('Delete the run')
      run.deletedAt = new Date().toISOString()
      save(run)
      expect(db.prepare('SELECT count(*) n FROM run_effort').get()?.n).toBe(0)
      expect(() => show(runId)).toThrow('Unknown run')
      expect(show(create().id).active).toBeUndefined()
    } finally { db.close() }
  })

  it('keeps totals across pages with a stable exclusive cursor and no leakage to pilot reports', () => {
    const runId = create().id
    for (let i = 0; i < 22; i++) store.effort({ action: 'add', runId, revision: i, category: 'clarification', seconds: 10 })
    const page = show(runId)
    expect(page.entries).toHaveLength(20)
    expect(renderEffort(page, 'zh')).toContain('--before 3')
    const older = store.effort(parseEffortCommand([runId, '--before', '3']).query)
    expect(older.entries.map(e => e.id)).toEqual([2, 1])
    expect(older.totalSeconds).toBe(220)
    expect(older.before).toBeUndefined()
    const report = store.pilot({ days: 7 })
    expect(JSON.stringify(report)).not.toContain(runId)
    expect(renderPilot(report, 'en')).toContain('Logged human effort 220 s, confirmed 0/1')
  })

  it('invalidates a stale confirmation on new evidence, not on an unrelated refresh', () => {
    const run = create()
    const runId = run.id
    run.status = 'paused'
    save(run)
    expect(() => confirm(runId)).toThrow('Only finished')
    run.status = 'completed'
    run.deliveryState = 'pending'
    save(run)
    const stale = show(runId)
    save(run)
    expect(() => store.effort({ runId, action: 'confirm', revision: 0, runVersion: stale.runVersion })).toThrow('Stale')
    confirm(runId)
    save(run)
    expect(show(runId).confirmed).toBe(true)
    run.stages.testing!.history.push(makeExecution(1))
    save(run)
    expect(show(runId).confirmed).toBe(false)
    expect(pilot().confirmedSamples).toBe(0)
    confirm(runId)
    run.deliveryState = 'discarded'
    save(run)
    expect(show(runId).confirmed).toBe(false)
  })

  it('does not present an unrecorded retry as zero effort after a confirmed zero', () => {
    confirm(create().id)
    const second = create()
    second.status = 'cancelled'
    save(second)
    expect(pilot()).toMatchObject({ confirmedSamples: 0, recordedSamples: 0 })
    expect(renderPilot(store.pilot({ days: 7 }), 'zh')).toContain('已记录人工投入 —')
    confirm(second.id)
    expect(pilot()).toMatchObject({ confirmedSamples: 1, recordedSamples: 1, seconds: 0 })
  })

  it('requires all runs of all samples, including failures and cancellations, for effort per verified application', () => {
    const a = create().id
    const retry = create().id
    const cancelled = create('ER-2')
    cancelled.status = 'cancelled'
    save(cancelled)
    const b = cancelled.id
    const db = new DatabaseSync(file)
    try {
      db.prepare("UPDATE runs SET status='completed', delivery_state='applied' WHERE id=?").run(retry)
      db.prepare('INSERT INTO run_evidence VALUES (?,1,?,?)').run(retry, 'delivery:1', JSON.stringify({ kind: 'delivery', state: 'applied', verified: true, at: new Date().toISOString() }))
    } finally { db.close() }
    store.effort({ runId: retry, action: 'add', category: 'acceptance', seconds: 95, revision: 0 })
    confirm(retry)
    expect(pilot()).toMatchObject({ confirmedSamples: 0, recordedSamples: 1, secondsPerVerifiedApply: null })
    store.effort({ runId: a, action: 'add', category: 'recovery', seconds: 65, revision: 0 })
    confirm(a)
    expect(pilot()).toMatchObject({ confirmedSamples: 1, seconds: 160, secondsPerVerifiedApply: null })
    store.effort({ runId: b, action: 'add', category: 'design', seconds: 40, revision: 0 })
    confirm(b)
    expect(pilot()).toMatchObject({ confirmedSamples: 2, recordedSamples: 2, seconds: 200, secondsPerVerifiedApply: 200 })
    expect(store.pilot({ days: 7 }).byRisk[0]?.effort).toEqual(pilot())
    expect(renderPilot(store.pilot({ days: 7 }), 'zh')).toContain('完整确认 2/2')
  })
})
