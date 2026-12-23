import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { journalReader } from '../src/activity-metrics.js'
import { effortReader } from '../src/effort-store.js'
import { qualityReader } from '../src/quality-store.js'
import { emptyQualityData } from '../src/quality.js'
import { pilotRows } from '../src/pilot-report.js'
import { RunStore } from '../src/run-store.js'
import { makeExecution, makeRun } from './helpers.js'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('batched pilot readers', () => {
  it('matches single-run folds across a 900-id chunk boundary', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const directory = mkdtempSync(join(tmpdir(), 'helios-batch-read-'))
    directories.push(directory)
    const file = join(directory, 'runs.sqlite')
    const store = new RunStore(file, 'batch')
    const agent = { session: { id: 'batch-session' } } as Agent
    try {
      for (let index = 0; index < 910; index++) {
        const createdAt = new Date(Date.now() - index * 3_600_000).toISOString()
        const run = makeRun({ id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
          sessionId: 'batch-session', task: `Batch ${index}`, status: 'completed', createdAt, deliveryState: 'pending',
          identity: { requirementId: `ER-${index % 500}`, iterationId: '260100', title: 'Batch', baselineCandidates: [], warnings: [] },
          preflight: { workspace: '/batch', stages: [], repositoryCount: 1, repositoryScanComplete: true, hasGitBaseline: true, warnings: [], checkedAt: createdAt } })
        run.stages.testing!.visits = 1
        run.stages.testing!.status = 'completed'
        run.stages.testing!.history = [makeExecution(1, { output: { outcome: 'passed', summary: 'pass', artifact: 'pass', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] } })]
        store.save(agent, run)
        run.deliveryState = 'applied'
        store.save(agent, run)
      }
      const database = new DatabaseSync(file)
      try {
        database.exec('BEGIN IMMEDIATE')
        database.prepare(`INSERT INTO run_effort(run_id,revision,action,at,category,seconds)
          SELECT id,1,'add',created_at,'review',60 FROM runs`).run()
        database.prepare(`INSERT INTO run_quality(run_id,revision,applied_at,updated_at,confirmed,data)
          SELECT id,1,(SELECT json_extract(payload,'$.at') FROM run_evidence WHERE run_id=runs.id
            AND json_extract(payload,'$.kind')='delivery' AND json_extract(payload,'$.state')='applied' ORDER BY seq LIMIT 1),
          created_at,0,? FROM runs`).run(JSON.stringify(emptyQualityData()))
        database.prepare(`INSERT INTO run_effort(run_id,revision,action,at,category,seconds,replaces)
          SELECT id,2,'edit',created_at,'acceptance',30,1 FROM runs WHERE CAST(substr(id,-12) AS INTEGER) % 3 = 0`).run()
        database.prepare(`INSERT INTO run_quality(run_id,revision,applied_at,updated_at,confirmed,data)
          SELECT id,2,(SELECT json_extract(payload,'$.at') FROM run_evidence WHERE run_id=runs.id
            AND json_extract(payload,'$.kind')='delivery' AND json_extract(payload,'$.state')='applied' ORDER BY seq LIMIT 1),
          created_at,1,? FROM runs WHERE CAST(substr(id,-12) AS INTEGER) % 3 = 0`).run(JSON.stringify(emptyQualityData()))
        database.exec('COMMIT')
        const rows = [...pilotRows(database, 'batch')]
        const ids = rows.map(row => row.id)
        const journalBatch = journalReader(database, ids)
        const effortBatch = effortReader(database, ids)
        const now = Date.now()
        const qualityBatch = qualityReader(database, now, ids)
        const journalSingle = journalReader(database)
        const effortSingle = effortReader(database)
        const qualitySingle = qualityReader(database, now)
        for (const row of rows) {
          const journal = journalSingle(row.id)
          expect(journalBatch(row.id), row.id).toEqual(journal)
          expect(effortBatch(row.id, row.status), row.id).toEqual(effortSingle(row.id, row.status))
          expect(qualityBatch(row.id, Date.parse(row.created_at), journal.appliedAt), row.id)
            .toEqual(qualitySingle(row.id, Date.parse(row.created_at), journal.appliedAt))
        }
      } finally {
        database.close()
      }
      const created = store.cohort({ action: 'create', code: 'B01', days: 365, workspace: '/batch' })
      expect(created.report?.slots).toHaveLength(500)
      expect(created.report?.helios.runs).toBe(910)
    } finally {
      store.close()
    }
  })
})
