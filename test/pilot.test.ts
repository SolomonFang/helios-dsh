import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunSnapshot } from '../src/domain.js'
import { RunStore } from '../src/run-store.js'
import { pilotReport } from '../src/pilot-report.js'
import { firstSubmissions, pilotReportSchema } from '../src/pilot.js'
import { renderPilot } from '../src/pilot-format.js'
import { emptyUsage } from '../src/usage.js'
import { effortSchema } from '../src/effort-store.js'
import { qualitySchema } from '../src/quality-store.js'
import { makeExecution, makeRun } from './helpers.js'

const start = Date.parse('2026-12-01T00:00:00Z')
const at = (seconds: number) => new Date(start + seconds * 1000).toISOString()
const query = { days: 7 }
let store: RunStore

function run(seconds: number, req = 'ER-001', workspace = '/private/project', iterationId = '260100') {
  return makeRun({
    id: randomUUID(), task: 'private task', sessionId: randomUUID(), createdAt: at(seconds), status: 'completed',
    ...(workspace ? { preflight: { workspace, stages: [], repositoryCount: 1, repositoryScanComplete: true, hasGitBaseline: true, warnings: [], checkedAt: at(seconds) } } : {}),
    ...(req ? { identity: { requirementId: req, iterationId, title: 'private title', baselineCandidates: [], warnings: [] } } : {}),
  })
}

function save(r: RunSnapshot, seconds: number, status: RunSnapshot['status'] = 'completed') {
  vi.setSystemTime(start + seconds * 1000)
  r.status = status
  store.save({ session: { id: r.sessionId } } as Agent, r, 'journal')
}

function request(r: RunSnapshot, seconds: number) {
  const output = { outcome: 'passed', summary: 'sensitive summary', artifact: 'private code', checks: [], findings: [], repositoryPaths: [], acceptanceCriteria: [] }
  r.currentStage = 'testing'
  r.stages.testing = { status: 'waiting_approval', visits: 1, history: [makeExecution(1, { output })] }
  save(r, seconds, 'waiting_approval')
}

function decide(r: RunSnapshot, seconds: number, action: 'approved' | 'rejected') {
  r.approvalHistory.push({ action, stage: 'testing', attempt: 1, outcome: 'passed', decidedAt: at(seconds),
    feedback: 'private feedback', target: action === 'approved' ? '@complete' : 'development', repositoryRevisions: {} })
  save(r, seconds, action === 'approved' ? 'completed' : 'running')
}

describe('requirement pilot', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(start)
    store = new RunStore(':memory:', 'pilot')
  })
  afterEach(() => { store.close(); vi.useRealTimers() })

  it('includes every sealed attempt once across repeated saves, pagination and reruns at the highest risk', () => {
    const a = run(0)
    const b = run(5, 'er-001')
    const usage = { ...emptyUsage(), activations: 1, attempts: 2, measured: 1, totalTokens: 50, inputTokens: 40,
      outputTokens: 10, priced: 1, estimatedUsd: 0.0001 }
    a.stages.testing = { visits: 21, status: 'completed', history: Array.from({ length: 21 }, (_, i) => makeExecution(i + 1, { usage })) }
    save(a, 1, 'failed')
    save(a, 2, 'failed')
    b.task = 'payment'
    b.stages.testing = { visits: 3, status: 'running', history: [makeExecution(1), makeExecution(2, { usage }), makeExecution(3, { status: 'running', usage })] }
    save(b, 7, 'running')
    const report = store.pilot(query)
    expect(report.byRisk).toEqual([{ ...report.total, risk: 'L4' }])
    expect(report.total).toMatchObject({ samples: 1, runs: 2, usage: { totalTokens: 1100, measured: 22, attempts: 44, priced: 22, missingExecutions: 1 } })
    expect(store.evidence(a.id).entries).toHaveLength(20)
    expect(store.evidence(a.id).metrics.usage?.totalTokens).toBe(1050)
    expect(report.total.meteredRuns).toBe(2)
    expect(renderPilot(report, 'zh')).toContain('估算费用 USD 0.0022（22/44）')
    expect(pilotReportSchema.parse(report)).toEqual(report)
  })

  it('uses the earliest request across overlapping runs, not the earliest start or best verdict', () => {
    const earlier = run(0)
    const later = run(10, 'er-001')
    later.task = 'payment'
    request(later, 20)
    decide(later, 30, 'rejected')
    save(later, 40, 'failed')
    request(earlier, 50)
    earlier.deliveryState = 'pending'
    decide(earlier, 60, 'approved')
    earlier.deliveryState = 'applied'
    save(earlier, 80)
    save(earlier, 450)
    save(run(500), 510, 'cancelled')
    const report = store.pilot(query)
    expect(pilotReportSchema.parse(report)).toEqual(report)
    expect(report.total).toMatchObject({ samples: 1, runs: 3, firstRejected: 1, firstApproved: 0, decisions: 3, reworkRequests: 1,
      applied: 1, verifiedApplied: 0, unratedApplied: 0, failed: 0, cancelled: 0, timed: 1, medianApplyMs: 80000 })
    expect(report.byRisk).toEqual([{ ...report.total, risk: 'L4' }])
    expect(JSON.stringify(report)).not.toMatch(/private|sensitive|ER-001|er-001|260100|session/i)
    expect(renderPilot(report, 'zh')).toContain('首次最终验收通过 0/1')
    expect(renderPilot(report, 'en')).toContain('Applied 1/1')
  })

  it('keeps unresolved first submissions in the denominator and counts each standalone run', () => {
    const a = run(0, '')
    const b = run(0, '')
    request(a, 1)
    request(b, 2)
    save(b, 3, 'paused')
    const c = run(0, 'er-123', '')
    request(c, 4)
    decide(c, 5, 'approved')
    save(run(1, 'er-123', ''), 6, 'cancelled')
    const { total } = store.pilot(query)
    expect(total).toMatchObject({ samples: 4, standalone: 4, firstApproved: 1, firstPending: 1, firstInterrupted: 1,
      completed: 1, open: 2, cancelled: 1, timed: 0, medianApplyMs: null })
    expect(firstSubmissions(total)).toBe(3)
  })

  it('selects the cohort before retries, includes the lower bound and ignores future starts and tombstones', () => {
    save(run(-1), 0, 'failed')
    save(run(1), 2)
    save(run(0, 'er-002'), 3, 'failed')
    save(run(5, 'er-002'), 6, 'cancelled')
    save(run(604801, 'er-003'), 7)
    const removed = run(0, 'er-004')
    save(removed, 8, 'cancelled')
    removed.deletedAt = at(10)
    save(removed, 10, 'cancelled')
    vi.setSystemTime(start + 7 * 86_400_000)
    expect(store.pilot(query).total).toMatchObject({ samples: 1, runs: 2, cancelled: 1, failed: 0, completed: 0 })
    expect(store.pilot({ days: 8 }).total).toMatchObject({ samples: 2, runs: 4 })
    const empty = store.pilot({ days: 1 })
    expect(empty.byRisk).toEqual([])
    expect(renderPilot(empty, 'zh')).toContain('没有符合条件的样本')
  })

  it('separates workspaces and iterations; times only real delivery edges, never last update', () => {
    const apply = (r: RunSnapshot, seconds: number) => {
      r.deliveryState = 'pending'
      save(r, seconds - 1)
      r.deliveryState = 'applied'
      save(r, seconds)
    }
    apply(run(0), 10)
    apply(run(1, 'ER-001', '/other'), 22)
    const untimed = run(0, 'ER-001', '/other', '270100')
    untimed.deliveryState = 'applied'
    save(untimed, 23)
    const discarded = run(0, 'ER-002', '/other')
    discarded.deliveryState = 'discarded'
    save(discarded, 24)
    expect(store.pilot(query).total).toMatchObject({ samples: 4, discarded: 1, applied: 3, unratedApplied: 1, verifiedApplied: 0, timed: 2, medianApplyMs: 15500 })
    expect(store.pilot({ days: 2, workspace: '/other' }).total).toMatchObject({ samples: 3, timed: 1, medianApplyMs: 21000 })
    expect(store.pilot({ days: 2, workspace: '/other%' }).total.samples).toBe(0)
  })

  it('ignores other profiles, malformed JSON and the run-center cap; reads every decision beyond one page', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(`CREATE TABLE runs (id, profile, workspace, created_at, status, delivery_state, snapshot);
        CREATE TABLE run_evidence (run_id, seq, payload, PRIMARY KEY(run_id, seq)); ${effortSchema} ${qualitySchema}`)
      const insert = db.prepare("INSERT INTO runs VALUES (?, ?, '/x', ?, 'failed', NULL, ?)")
      for (let i = 0; i < 502; i++) insert.run(String(i), 'pilot', at(0), '{}')
      insert.run('other', 'private', at(0), '{}')
      insert.run('global', null, at(0), '{}')
      insert.run('bad', 'pilot', at(0), 'invalid')
      const fact = db.prepare("INSERT INTO run_evidence VALUES ('0', ?, ?)")
      for (let i = 0; i < 30; i++) fact.run(i, JSON.stringify({ kind: 'baseline', at: at(0) }))
      for (const i of [30, 31]) fact.run(i, JSON.stringify({ kind: 'accept_rebase', confirmationId: 'same', at: at(0) }))
      const report = pilotReport(db, 'pilot', query)
      expect(report.total).toMatchObject({ samples: 502, failed: 502, decisions: 31 })
      expect(report.byRisk).toEqual([{ ...report.total, risk: 'unknown' }])
      expect(renderPilot(report, 'en')).toContain('First final acceptance —')
    } finally { db.close() }
  })
})
