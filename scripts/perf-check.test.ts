import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { RunStore } from '../src/run-store.js'
import { makeExecution, makeRun } from '../test/helpers.js'
import { emptyQualityData } from '../src/quality.js'
import { pilotRows } from '../src/pilot-report.js'

const runs = Math.max(100, Math.min(4000, Number(process.env.HELIOS_PERF_RUNS ?? 1000) || 1000))
const directory = mkdtempSync(join(tmpdir(), 'helios-perf-'))
const agent = { session: { id: 'perf-session' } } as Agent

function seed(store: RunStore) {
  const started = performance.now()
  for (let index = 0; index < runs; index++) {
    const cohort = index % 500
    const ageHours = cohort % 2 === 0 ? 1000 + Math.floor(index / 500) : cohort % 250 + Math.floor(index / 500)
    const createdAt = new Date(Date.now() - ageHours * 3_600_000).toISOString()
    const run = makeRun({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      sessionId: 'perf-session', task: `Performance sample ${index}`, status: 'completed', createdAt,
      deliveryState: 'pending',
      identity: { requirementId: `ER-${index % 500}`, iterationId: '260100', title: 'Perf', baselineCandidates: [], warnings: [] },
      preflight: { workspace: '/perf', stages: [], repositoryCount: 1, repositoryScanComplete: true, hasGitBaseline: true, warnings: [], checkedAt: createdAt },
    })
    for (const id of ['development', 'testing']) {
      run.stages[id]!.visits = 1
      run.stages[id]!.status = 'completed'
      run.stages[id]!.history = [makeExecution(1, { output: { outcome: 'completed', summary: 'done', artifact: 'done', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] } })]
    }
    store.save(agent, run)
    run.deliveryState = 'applied'
    store.save(agent, run)
  }
  const database = (store as unknown as { ensureOpen(): DatabaseSync }).ensureOpen()
  database.exec('BEGIN IMMEDIATE')
  try {
    database.prepare(`INSERT INTO run_effort(run_id,revision,action,at,category,seconds)
      SELECT id,1,'add',created_at,'review',60 FROM runs`).run()
    database.prepare(`INSERT INTO run_quality(run_id,revision,applied_at,updated_at,confirmed,data)
      SELECT id,1,(SELECT json_extract(payload,'$.at') FROM run_evidence WHERE run_id=runs.id
        AND json_extract(payload,'$.kind')='delivery' AND json_extract(payload,'$.state')='applied' ORDER BY seq LIMIT 1),
      created_at,0,? FROM runs`).run(JSON.stringify(emptyQualityData()))
    database.exec('COMMIT')
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
  return performance.now() - started
}

function measure<T>(fn: () => T) {
  const prepare = DatabaseSync.prototype.prepare
  const all = StatementSync.prototype.all
  const get = StatementSync.prototype.get
  const iterate = StatementSync.prototype.iterate
  const run = StatementSync.prototype.run
  let statements = 0
  let calls = 0
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
    statements++
    return prepare.call(this, sql)
  }
  StatementSync.prototype.all = function (this: StatementSync, ...args: Parameters<StatementSync['all']>) {
    calls++
    return all.apply(this, args)
  }
  StatementSync.prototype.get = function (this: StatementSync, ...args: Parameters<StatementSync['get']>) {
    calls++
    return get.apply(this, args)
  }
  StatementSync.prototype.iterate = function (this: StatementSync, ...args: Parameters<StatementSync['iterate']>) {
    calls++
    return iterate.apply(this, args)
  }
  StatementSync.prototype.run = function (this: StatementSync, ...args: Parameters<StatementSync['run']>) {
    calls++
    return run.apply(this, args)
  }
  const durations: number[] = []
  try {
    for (let iteration = 0; iteration < 3; iteration++) {
      const start = performance.now()
      fn()
      durations.push(performance.now() - start)
    }
  } finally {
    DatabaseSync.prototype.prepare = prepare
    StatementSync.prototype.all = all
    StatementSync.prototype.get = get
    StatementSync.prototype.iterate = iterate
    StatementSync.prototype.run = run
  }
  durations.sort((a, b) => a - b)
  return { medianMs: Number(durations[1]!.toFixed(2)), minMs: Number(durations[0]!.toFixed(2)), sqlPrepares: statements / 3, sqlCalls: calls / 3 }
}

describe('opt-in Helios scale baseline', () => {
  it('reports list, detail projection and pilot query costs without touching a real profile', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = new RunStore(join(directory, 'runs.sqlite'), 'perf')
    try {
      const seedMs = seed(store)
      const debugRows = process.env.HELIOS_PERF_DEBUG ? [...pilotRows((store as unknown as { ensureOpen(): DatabaseSync }).ensureOpen(), 'perf')] : []
      if (process.env.HELIOS_PERF_DEBUG) console.log(JSON.stringify({ firstRows: debugRows.slice(0, 3), lastRow: debugRows.at(-1), from30: new Date(Date.now() - 30 * 86_400_000).toISOString() }))
      let pilot30: ReturnType<RunStore['pilot']> | undefined
      const cases = {
        [`listItems${Math.min(500, runs)}`]: measure(() => store.listAllItems()),
        [`fullSnapshotList${Math.min(500, runs)}`]: measure(() => store.listAll()),
        [`pilot${Math.min(500, runs)}Requirements`]: measure(() => store.pilot({ days: 365 })),
        pilot30Days: measure(() => { pilot30 = store.pilot({ days: 30 }) }),
      }
      store.cohort({ action: 'create', code: 'B01', days: 365, workspace: '/perf' })
      const cohort500Requirements = measure(() => store.cohort({ action: 'show', code: 'B01' }))
      console.log(JSON.stringify({ runs, requirements: Math.min(500, runs), pilot30Samples: pilot30?.total.samples, pilot30Runs: pilot30?.total.runs, seedMs: Number(seedMs.toFixed(2)), cases: { ...cases, [`cohort${Math.min(500, runs)}Requirements`]: cohort500Requirements } }, null, 2))
      expect(cases[`listItems${Math.min(500, runs)}`].medianMs).toBeGreaterThanOrEqual(0)
    } finally {
      store.close()
    }
  })
})

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})
