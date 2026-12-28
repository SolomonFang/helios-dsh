import { chmodSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SessionId, SessionLogOffset, buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import { ArraySessionData, type SessionDataService } from '@deepseek-ai/dsh-session-data'
import { Session, appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RunConflictError, RunStore, cardRecordOf, ownerIsAlive } from '../src/run-store.js'
import { activityPreview } from '../src/run-evidence.js'
import { makeExecution, makeRun } from './helpers.js'
import type { RunSnapshot } from '../src/domain.js'

const tempDirs: string[] = []

const sessionDataService = {
  getState: () => undefined,
  getStates: () => ({ asOfSeq: -1, states: {}, meta: {} }),
  getStatesFromCache: () => undefined,
} as unknown as SessionDataService

function newSession(id: ReturnType<typeof SessionId>): Session {
  const header = buildSessionHeader(id)
  const log = checkSessionLog(id, header, undefined, undefined, 'detached')
  return Session.fromData(new ArraySessionData(log, sessionDataService), { mode: 'create' })
}

function restoreSession(
  id: ReturnType<typeof SessionId>,
  header: ReturnType<typeof buildSessionHeader>,
  events: readonly import('@deepseek-ai/dsh-session').SessionEvent[],
): Session {
  const log = checkSessionLog(id, header, events, SessionLogOffset(0), 'snapshot')
  return Session.fromData(new ArraySessionData(log, sessionDataService), { mode: 'restore' })
}

function testAgent(session: Session): Agent {
  return { session } as unknown as Agent
}

function tempDatabase(): string {
  const dir = mkdtempSync(join(tmpdir(), 'helios-store-'))
  tempDirs.push(dir)
  return join(dir, 'helios.sqlite')
}

function seed(databasePath: string, run: RunSnapshot, owner: string | null, heartbeatAt: string | null): void {
  const database = new DatabaseSync(databasePath)
  try {
    database.prepare(`
      INSERT INTO runs (id, session_id, task, status, current_stage, workflow_id, mode, workspace, delivery_state, created_at, updated_at, snapshot, error, summary, attention_kind, owner, heartbeat_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      run.id,
      run.sessionId,
      run.task,
      run.status,
      run.currentStage,
      run.workflowId,
      run.mode,
      '/workspace',
      run.deliveryState ?? null,
      run.createdAt,
      run.updatedAt,
      JSON.stringify(run),
      null,
      null,
      null,
      owner,
      heartbeatAt,
    )
  } finally {
    database.close()
  }
}

/** Create the schema without any runs so the test can insert raw rows. */
function createSchema(databasePath: string): void {
  const store = new RunStore(databasePath)
  expect(store.getGlobal('missing')).toBeUndefined()
  store.close()
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('ownerIsAlive', () => {
  const now = Date.parse('2026-12-01T00:00:00.000Z')

  it('requires an owner pid', () => {
    expect(ownerIsAlive(undefined, null, now, () => true)).toBe(false)
    expect(ownerIsAlive('', null, now, () => true)).toBe(false)
    expect(ownerIsAlive('not-a-pid', null, now, () => true)).toBe(false)
  })

  it('checks the process and rejects a stale heartbeat', () => {
    expect(ownerIsAlive('4242-abc', null, now, () => true)).toBe(true)
    expect(ownerIsAlive('4242-abc', '2026-12-01T00:00:00.000Z', now, () => true)).toBe(true)
    expect(ownerIsAlive('4242-abc', '2026-12-01T00:00:00.000Z', now, () => false)).toBe(false)
    expect(ownerIsAlive('4242-abc', '2026-11-30T23:50:00.000Z', now, () => true)).toBe(false)
  })
})

it('projects indexed baseline pauses and risk from the same save', () => {
  const path = tempDatabase()
  createSchema(path)
  const run = makeRun({ status: 'paused', baselineBlock: {
    id: '00000000-0000-4000-8000-000000000012', sourcePath: '/sibling', requested: 'release', reason: 'missing', choices: [],
  } })
  const store = new RunStore(path)
  try {
    store.save(testAgent(newSession(SessionId(run.sessionId))), run)
    expect(store.listAllItems({ attention: true })).toMatchObject([{ id: run.id, attentionKind: 'baseline', riskLevel: 'L4' }])
  } finally {
    store.close()
  }
})

describe('RunStore evidence journal', () => {
  it('keeps evidence, effort and quality readable for pre-profile rows', () => {
    const path = tempDatabase()
    createSchema(path)
    const run = makeRun({ status: 'completed', deliveryState: 'applied' })
    seed(path, run, null, null)
    const store = new RunStore(path)
    try {
      expect(store.getGlobal(run.id)?.id).toBe(run.id)
      expect(store.evidence(run.id).runId).toBe(run.id)
      expect(store.effort({ runId: run.id, action: 'show' }).runId).toBe(run.id)
      expect(store.quality({ runId: run.id, action: 'show' }).runId).toBe(run.id)
      expect(store.dueReviews().items).toEqual([])
    } finally { store.close() }
  })

  it('keeps individual rebases but counts a multi-repository confirmation only once', () => {
    const run = makeRun({ status: 'completed', deliveryState: 'pending' })
    const store = new RunStore(tempDatabase())
    const agent = testAgent(newSession(SessionId(run.sessionId)))
    run.repositoryTargets = ['a', 'b'].map(path => ({ sourcePath: path, path, isolated: true, deliveryHead: 'next',
      deliveryRebase: { recordedAt: run.createdAt, fromHead: 'old', toHead: 'next', contentChanged: true, requiresChecks: true } }))
    try {
      store.save(agent, run)
      for (const target of run.repositoryTargets) {
        target.deliveryRebase!.confirmationId = '00000000-0000-4000-8000-000000000011'
        target.deliveryRebase!.revalidatedAt = run.updatedAt
      }
      store.save(agent, run)
      expect(store.evidence(run.id).metrics.decisions).toBe(1)
      run.deliveryState = 'discarded'
      store.save(agent, run)
      const page = store.evidence(run.id)
      expect(page.metrics.decisions).toBe(2)
      expect(page.entries.map(item => item.fact.kind)).toEqual(['delivery', 'accept_rebase', 'accept_rebase', 'rebase', 'rebase'])
    } finally { store.close() }
  })

  it('bounds feedback and reference previews without changing the source page', () => {
    const run = makeRun({ status: 'completed' })
    const store = new RunStore(tempDatabase())
    const feedback = 'x'.repeat(4000)
    run.approvalHistory.push({ stage: 'testing', attempt: 1, action: 'approved', target: '@complete', outcome: 'passed', decidedAt: run.updatedAt, repositoryRevisions: {}, feedback })
    run.stages.testing!.history = [makeExecution(1, { output: {
      outcome: 'passed', summary: 'ok', artifact: 'ok', checks: [], findings: [], repositoryPaths: [],
      acceptanceCriteria: ['AC1', 'AC2'].map(id => ({ id, text: 'check', status: 'met',
        evidence: Array.from({ length: 15 }, (_, i) => ({ kind: 'test', detail: 'ok', reference: `${id}-${i}` })) })),
    } })]
    try {
      store.save(testAgent(newSession(SessionId(run.sessionId))), run)
      const page = store.evidence(run.id)
      const preview = activityPreview(page)
      expect(preview.entries[1]?.fact).toMatchObject({ kind: 'decision', clipped: true, feedback: feedback.slice(0, 2000) })
      const fact = preview.entries[0]!.fact
      expect(fact).toMatchObject({ kind: 'execution', clipped: true })
      if (fact.kind === 'execution') expect(fact.criteria?.[1]?.references).toHaveLength(5)
      expect(page.entries[1]?.fact).toMatchObject({ feedback })
      expect(page.metrics.approvalWaitMs).toBeNull()
    } finally { store.close() }
  })

  it('times separate approval intervals without counting refreshes, pauses or later approvals twice', () => {
    vi.useFakeTimers()
    const store = new RunStore(tempDatabase())
    const run = makeRun({ status: 'waiting_approval', currentStage: 'testing' })
    const agent = testAgent(newSession(SessionId(run.sessionId)))
    const output = { outcome: 'passed', summary: 'ok', artifact: 'ok', checks: [], findings: [], repositoryPaths: [], acceptanceCriteria: [] }
    const start = Date.parse('2026-12-01T01:00:00.000Z')
    const save = (seconds: number, status: RunSnapshot['status']) => {
      vi.setSystemTime(start + seconds * 1000)
      run.status = status
      store.save(agent, run)
    }
    try {
      run.stages.testing = { status: 'waiting_approval', visits: 1, history: [makeExecution(1, { output })] }
      save(0, 'waiting_approval')
      save(5, 'waiting_approval')
      expect(store.listAllItems()[0]?.attentionSince).toBe(new Date(start).toISOString())
      expect(store.evidence(run.id).metrics).toMatchObject({ waitingSince: new Date(start).toISOString(), approvalWaitMs: null, firstAcceptance: 'pending' })
      save(10, 'paused')
      expect(store.evidence(run.id).metrics).toMatchObject({ approvalWaitMs: 10000, firstAcceptance: 'interrupted' })
      save(30, 'waiting_approval')
      expect(store.listAllItems()[0]?.attentionSince).toBe(new Date(start + 30000).toISOString())
      run.approvalHistory.push({ action: 'rejected', outcome: 'passed', target: 'development', attempt: 1, stage: 'testing', repositoryRevisions: {}, decidedAt: new Date(start + 34000).toISOString() })
      save(35, 'running')
      expect(store.listAllItems()[0]?.attentionSince).toBeUndefined()
      run.stages.testing.history.push(makeExecution(2, { output: { ...output, outcome: 'failed' } }), makeExecution(3, { status: 'failed', error: 'tool failed' }), makeExecution(4, { output }))
      run.stages.testing.visits = 4
      save(50, 'waiting_approval')
      run.approvalHistory.push({ action: 'approved', outcome: 'passed', target: '@complete', attempt: 4, stage: 'testing', repositoryRevisions: {}, decidedAt: new Date(start + 55000).toISOString() })
      save(60, 'completed')
      save(80, 'completed')
      const page = store.evidence(run.id)
      expect(page.entries.filter(item => item.fact.kind === 'approval_requested')).toHaveLength(3)
      expect(page.metrics).toMatchObject({ firstAcceptance: 'rejected', decisions: 2, reworkRequests: 2, approvalWaitMs: 19000,
        usage: { missingExecutions: 4, measured: 0, priced: 0 },
        executionMs: 240000, stages: [{ stage: 'testing', attempts: 4, executionMs: 240000, usage: { missingExecutions: 4 } }] })
    } finally { store.close(); vi.useRealTimers() }
  })

  it('does not use last update or start as a missing execution end', () => {
    const run = makeRun({ status: 'failed' })
    const store = new RunStore(tempDatabase())
    try {
      run.stages.testing!.history = [makeExecution(1, { status: 'failed', endedAt: undefined })]
      store.save(testAgent(newSession(SessionId(run.sessionId))), run)
      expect(store.evidence(run.id).metrics).toMatchObject({ executionMs: null, stages: [{ executionMs: null }] })
    } finally { store.close() }
  })

  it('keeps original references after clipping, restarts and concurrent pagination', async () => {
    const path = tempDatabase()
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    const agent = testAgent(newSession(SessionId(run.sessionId)))
    const writer = new RunStore(path, 'web')
    const testing = run.stages.testing!
    try {
      testing.history = [makeExecution(1, { status: 'running' })]
      writer.save(agent, run)
      expect(writer.evidence(run.id).entries).toEqual([])
      testing.history = [makeExecution(1, { repositoryRevisions: { b: 'same', a: 'same' }, output: {
        artifact: 'private-artifact', summary: 'done', outcome: 'passed', findings: [], repositoryPaths: [],
        checks: [{ name: 'unit', status: 'passed', verification: { tool: 'shell', callId: 'c' }, output: 'private-log' }],
        acceptanceCriteria: [{ id: 'AC1', status: 'met', text: 'done', evidence: [{ kind: 'test', detail: 'verified', reference: 'unit' }] }],
      } })]
      writer.save(agent, run)
      for (let attempt = 2; attempt <= 22; attempt++) {
        testing.history = [makeExecution(attempt)]
        writer.save(agent, run, 'journal')
      }
      writer.save(agent, run)
    } finally { writer.close() }
    const reader = new RunStore(path, 'web')
    const other = new RunStore(path, 'desktop')
    try {
      await other.ensureLoaded(agent)
      expect(other.get(run.sessionId, run.id)).toBeUndefined()
      expect(() => other.evidence(run.id)).toThrow('Unknown run')
      const page = reader.evidence(run.id)
      expect(page.metrics.executionMs).toBe(22 * 60000)
      expect(page.entries).toHaveLength(20)
      expect(page.before).toBe(3)
      const current = reader.getGlobal(run.id)!
      expect(() => reader.save(testAgent(newSession(SessionId('other-session'))), current)).toThrow('another session')
      current.stages.testing!.history.push(makeExecution(23))
      reader.save(agent, current)
      const older = reader.evidence(run.id, page.before)
      expect(older.metrics.executionMs).toBe(23 * 60000)
      expect(older.entries.map(entry => entry.seq)).toEqual([2, 1])
      expect(older.before).toBeUndefined()
      expect(older.entries[1]?.fact).toMatchObject({
        kind: 'execution', attempt: 1, outputHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        revisions: [{ repository: 'a', revision: 'same' }, { repository: 'b', revision: 'same' }],
        checks: [{ verification: { callId: 'c' } }], criteria: [{ references: [{ reference: 'unit' }] }],
      })
      expect(JSON.stringify(older)).not.toContain('private-')
      expect(() => reader.evidence(run.id, -1)).toThrow('cursor')
    } finally { reader.close(); other.close() }
  })

  it('distinguishes simultaneous human decisions, without rewriting them after a refresh', () => {
    const store = new RunStore(':memory:')
    const run = makeRun({ status: 'completed' })
    const agent = testAgent(newSession(SessionId(run.sessionId)))
    const decision = { stage: 'design', attempt: 1, outcome: 'completed', repositoryRevisions: {}, decidedAt: run.createdAt }
    try {
      run.approvalHistory.push({ ...decision, action: 'rejected', target: 'design' }, { ...decision, attempt: 2, action: 'approved', target: 'development' })
      store.save(agent, run)
      store.save(agent, run)
      run.approvalHistory[0]!.feedback = 'changed after approval'
      expect(() => store.save(agent, run)).toThrow('Conflicting immutable evidence')
      expect(store.evidence(run.id).entries).toMatchObject([{ seq: 2, fact: { action: 'approved' } }, { seq: 1, fact: { action: 'rejected' } }])
    } finally { store.close() }
  })

  it('rolls back snapshot, cache and new facts on conflicting evidence and rejects direct journal edits', async () => {
    const path = tempDatabase()
    const store = new RunStore(path)
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    const agent = testAgent(newSession(SessionId(run.sessionId)))
    await store.ensureLoaded(agent)
    const db = new DatabaseSync(path)
    try {
      run.stages.testing!.history = [makeExecution(1, { revision: 'original' })]
      store.save(agent, run)
      run.baselineDecisions = [{ sourcePath: 'api', requested: 'release', branch: 'main', head: 'chosen', source: 'human', confirmedAt: run.createdAt }]
      run.stages.testing!.history[0]!.revision = 'replacement'
      expect(() => store.save(agent, run)).toThrow('Conflicting immutable evidence')
      expect(store.evidence(run.id).entries).toHaveLength(1)
      const restored = store.get(run.sessionId, run.id)!
      expect(restored.baselineDecisions).toBeUndefined()
      expect(restored.stages.testing!.history[0]!.revision).toBe('original')
      restored.baselineDecisions = run.baselineDecisions
      store.save(agent, restored)
      expect(store.evidence(run.id).entries[0]?.fact).toMatchObject({ kind: 'baseline', head: 'chosen' })
      expect(() => db.exec(`UPDATE run_evidence SET payload = '{}'`)).toThrow('immutable')
      expect(() => db.exec('DELETE FROM run_evidence')).toThrow('Delete the run')
    } finally { db.close(); store.close() }
  })

  it('records an interrupted attempt once, not as a completed check', () => {
    const path = tempDatabase()
    const writer = new RunStore(path)
    const run = makeRun({ currentStage: 'testing' })
    run.stages.testing!.history = [makeExecution(1, { status: 'running' })]
    try { writer.save(testAgent(newSession(SessionId(run.sessionId))), run) } finally { writer.close() }
    for (let i = 0; i < 2; i++) {
      const reader = new RunStore(path)
      try {
        expect(reader.evidence(run.id).entries).toMatchObject([{ fact: { kind: 'execution', status: 'failed', error: 'Interrupted by DSH restart.' } }])
      } finally { reader.close() }
    }
  })

  it('preserves a live Git owner, then returns interrupted work to attention on restart', () => {
    const path = tempDatabase()
    const run = makeRun({ status: 'completed', deliveryState: 'pending', integration: { action: 'merge', status: 'merging', conflicts: [], fixAttempts: [], attempt: 1 } })
    const agent = testAgent(newSession(SessionId(run.sessionId)))
    const active = new RunStore(path)
    const observer = new RunStore(path)
    try {
      const initial = makeRun({ status: 'completed', deliveryState: 'pending' })
      observer.save(agent, initial)
      const acquired = active.getGlobal(run.id)!
      acquired.integration = run.integration!
      active.save(agent, acquired)
      const observed = observer.getGlobal(run.id)!
      expect(observer.foreignIntegrationActive(observed)).toBe(true)
      expect(() => observer.save(agent, observed)).toThrow(RunConflictError)
      expect(observer.attentionCount()).toBe(0)
    } finally { observer.close(); active.close() }
    const next = new RunStore(path)
    try {
      expect(next.listAllItems({ attention: true })).toMatchObject([{ integrationStatus: 'failed', attentionKind: 'recover' }])
      expect(next.getGlobal(run.id)?.integration?.stage).toBe('interrupted')
    } finally { next.close() }
  })

  it('keeps busy integration out of attention and surfaces recovery from the same decision', () => {
    const store = new RunStore(':memory:')
    const run = makeRun({ status: 'completed', deliveryState: 'pending', integration: { status: 'merging', conflicts: [], fixAttempts: [], attempt: 1 } })
    const agent = testAgent(newSession(SessionId(run.sessionId)))
    try {
      store.save(agent, run)
      expect(store.listAllItems()).toMatchObject([{ integrationStatus: 'merging' }])
      expect(store.attentionCount()).toBe(0)
      expect(store.listAllItems({ attention: true })).toEqual([])
      run.integration!.status = 'failed'
      store.save(agent, run)
      expect(store.attentionCount()).toBe(1)
      expect(store.listAllItems({ attention: true })).toMatchObject([{ integrationStatus: 'failed', attentionKind: 'recover' }])
    } finally { store.close() }
  })
})

describe('RunStore optimistic concurrency', () => {
  it('keeps session load working when one recovery write conflicts', async () => {
    const path = tempDatabase()
    const run = makeRun({ status: 'running' })
    const agent = testAgent(newSession(SessionId(run.sessionId)))
    const writer = new RunStore(path)
    await writer.ensureLoaded(agent)
    writer.save(agent, run)
    writer.close()

    const reader = new RunStore(path)
    // Skip the global recovery pass so this exercises the per-session load path.
    ;(reader as unknown as { recovered: boolean }).recovered = true
    vi.spyOn(reader as unknown as { upsert: () => void }, 'upsert').mockImplementation(() => {
      throw new RunConflictError(run.id)
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await expect(reader.ensureLoaded(agent)).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledWith('helios: could not recover a run during session load:', expect.any(RunConflictError))
    } finally {
      warn.mockRestore()
      reader.close()
    }
  })

  it('rejects a stale writer and reloads the newer snapshot', async () => {
    const path = tempDatabase()
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    const agent = testAgent(newSession(SessionId(run.sessionId)))
    const first = new RunStore(path)
    const second = new RunStore(path)
    try {
      await first.ensureLoaded(agent)
      first.save(agent, run)
      await second.ensureLoaded(agent)
      const current = first.get(run.sessionId, run.id)!
      const stale = second.get(run.sessionId, run.id)!
      current.error = 'newest write'
      first.save(agent, current)
      stale.error = 'stale overwrite'
      stale.stages.testing!.history.push(makeExecution(1))
      expect(() => second.save(agent, stale)).toThrow(RunConflictError)
      expect(first.evidence(run.id).entries).toEqual([])
      expect(first.getGlobal(run.id)?.error).toBe('newest write')
      const refreshed = second.get(run.sessionId, run.id)!
      expect(refreshed.error).toBe('newest write')
      refreshed.error = 'accepted after reload'
      second.save(agent, refreshed)
      expect(first.getGlobal(run.id)?.error).toBe('accepted after reload')
    } finally {
      first.close()
      second.close()
    }
  })

  it('refreshes latest and list when another store creates a run', async () => {
    const path = tempDatabase()
    const older = makeRun({ status: 'completed', currentStage: 'testing', createdAt: '2026-12-01T00:00:00.000Z' })
    const agent = testAgent(newSession(SessionId(older.sessionId)))
    const first = new RunStore(path)
    const second = new RunStore(path)
    try {
      await first.ensureLoaded(agent)
      first.save(agent, older)
      await second.ensureLoaded(agent)
      expect(first.latest(older.sessionId)?.id).toBe(older.id)
      const newer = makeRun({
        id: '00000000-0000-4000-8000-0000000000ee',
        sessionId: older.sessionId,
        status: 'completed',
        currentStage: 'testing',
        createdAt: '2026-12-02T00:00:00.000Z',
      })
      second.save(agent, newer)
      expect(first.latest(older.sessionId)?.id).toBe(newer.id)
      expect(first.list(older.sessionId).map(run => run.id)).toEqual([newer.id, older.id])
    } finally {
      first.close()
      second.close()
    }
  })
})

describe('RunStore run-center filters', () => {
  it('filters identity fields and searches tasks and summaries without hiding legacy runs', async () => {
    const path = tempDatabase()
    const first = makeRun({
      task: 'Improve invoice display',
      identity: { requirementId: 'er-1002', iterationId: '260100', platform: 'APP', title: 'Invoice display', baselineCandidates: [], warnings: [] },
    })
    first.stages.requirements!.history = [makeExecution(1, {
      output: { outcome: 'completed', summary: 'Need invoice alignment', artifact: 'artifact', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
    })]
    const second = makeRun({
      id: '00000000-0000-4000-8000-000000000002',
      task: 'Fix login',
      identity: { requirementId: 'er-2000', iterationId: '260200', platform: 'H5', title: 'Login', baselineCandidates: [], warnings: [] },
    })
    const legacy = makeRun({ id: '00000000-0000-4000-8000-000000000003', task: 'Legacy maintenance' })
    const agent = testAgent(newSession(SessionId(first.sessionId)))
    const store = new RunStore(path)
    try {
      await store.ensureLoaded(agent)
      store.save(agent, first)
      store.save(agent, second)
      store.save(agent, legacy)
      expect(store.listAllItems()).toHaveLength(3)
      expect(store.listAllItems({ requirementId: ' er-1002 ' }).map(item => item.id)).toEqual([first.id])
      expect(store.listAllItems({ iterationId: '260100' }).map(item => item.id)).toEqual([first.id])
      expect(store.listAllItems({ requirementId: 'er-1002', iterationId: '260200' })).toEqual([])
      expect(store.listAllItems({ search: 'INVOICE' }).map(item => item.id)).toEqual([first.id])
      expect(store.listAllItems({ search: 'alignment' }).map(item => item.id)).toEqual([first.id])
      expect(store.listAllItems({ search: 'er-2000' }).map(item => item.id)).toEqual([second.id])
      expect(store.listAllItems({ search: 'legacy' }).map(item => item.id)).toEqual([legacy.id])
      const items = store.listAllItems()
      expect(items.find(item => item.id === first.id)).toMatchObject({ requirementId: 'er-1002', iterationId: '260100', platform: 'APP', title: 'Invoice display' })
      expect(items.find(item => item.id === legacy.id)?.requirementId).toBeUndefined()
      expect(items.find(item => item.id === legacy.id)?.title).toBeUndefined()
    } finally {
      store.close()
    }
  })

  it('derives missing identity from the stored task for older runs', async () => {
    const path = tempDatabase()
    const legacy = makeRun({
      task: 'er-212158 【270115】【中控 后端】支持解析波兰电子发票xml文件-丁浩',
    })
    const agent = testAgent(newSession(SessionId(legacy.sessionId)))
    const store = new RunStore(path)
    try {
      await store.ensureLoaded(agent)
      store.save(agent, legacy)
      expect(store.listAllItems({ iterationId: '270115' }).map(item => item.id)).toEqual([legacy.id])
      expect(store.listAllItems({ requirementId: 'er-212158' })).toMatchObject([{
        requirementId: 'er-212158', iterationId: '270115', platform: '中控 后端',
      }])
      expect(store.listAllItems({ iterationId: '270116' })).toEqual([])
      expect(store.listAll({ requirementId: 'er-212158' })[0]?.identity).toMatchObject({
        requirementId: 'er-212158', iterationId: '270115', platform: '中控 后端',
      })
      expect(store.getGlobal(legacy.id)?.identity).toMatchObject({ iterationId: '270115' })
    } finally {
      store.close()
    }
  })
})

describe('RunStore schema upgrades', () => {
  it('adds optimistic versioning to an existing database without losing runs', async () => {
    const path = tempDatabase()
    const database = new DatabaseSync(path)
    database.exec(`
      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        task TEXT NOT NULL,
        status TEXT NOT NULL,
        current_stage TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        workspace TEXT NOT NULL,
        delivery_state TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        snapshot TEXT NOT NULL,
        error TEXT,
        summary TEXT,
        attention_kind TEXT,
        owner TEXT,
        heartbeat_at TEXT,
        profile TEXT
      )
    `)
    database.close()
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    seed(path, run, null, null)
    const store = new RunStore(path)
    try {
      expect(store.getGlobal(run.id)?.id).toBe(run.id)
      const agent = testAgent(newSession(SessionId(run.sessionId)))
      await store.ensureLoaded(agent)
      store.save(agent, store.get(run.sessionId, run.id)!)
      const upgraded = new DatabaseSync(path)
      try {
        const row = upgraded.prepare('SELECT write_version FROM runs WHERE id = ?').get(run.id) as { write_version: number }
        expect(row.write_version).toBe(1)
      } finally {
        upgraded.close()
      }
    } finally {
      store.close()
    }
  })
})

describe('RunStore session start options', () => {
  it('persists per-session role and base branch and merges partial updates', () => {
    const path = tempDatabase()
    const first = new RunStore(path)
    first.setSessionStartOptions('session-a', { role: 'frontend', baseBranch: 'release/260100' })
    first.setSessionStartOptions('session-b', { role: 'backend' })
    first.setSessionStartOptions('session-a', { role: 'fullstack' })
    expect(first.sessionStartOptions('session-a')).toEqual({ role: 'fullstack', baseBranch: 'release/260100' })
    expect(first.sessionStartOptions('session-b')).toEqual({ role: 'backend' })
    expect(first.sessionStartOptions('missing')).toEqual({})
    first.close()

    const reopened = new RunStore(path)
    try {
      expect(reopened.sessionStartOptions('session-a')).toEqual({ role: 'fullstack', baseBranch: 'release/260100' })
      reopened.setSessionStartOptions('session-a', { role: null })
      expect(reopened.sessionStartOptions('session-a')).toEqual({ baseBranch: 'release/260100' })
      reopened.setSessionStartOptions('session-a', { baseBranch: null })
      expect(reopened.sessionStartOptions('session-a')).toEqual({})
      reopened.setSessionStartOptions('session-a', { role: null, baseBranch: null })
      expect(reopened.sessionStartOptions('session-a')).toEqual({})
    } finally {
      reopened.close()
    }
  })

  it('ignores an invalid stored role value while keeping the saved branch', () => {
    const path = tempDatabase()
    const store = new RunStore(path)
    store.setSessionStartOptions('session-a', { role: 'frontend', baseBranch: 'main' })
    store.close()
    const database = new DatabaseSync(path)
    try {
      database.exec('PRAGMA ignore_check_constraints = ON')
      database.prepare('UPDATE session_start_options SET role = ? WHERE session_id = ?').run('turbo', 'session-a')
    } finally {
      database.close()
    }
    const reopened = new RunStore(path)
    try {
      expect(reopened.sessionStartOptions('session-a')).toEqual({ baseBranch: 'main' })
    } finally {
      reopened.close()
    }
  })
})

describe('RunStore local data protection', () => {
  it.skipIf(process.platform === 'win32')('uses a private data directory and tightens existing database permissions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helios-store-'))
    tempDirs.push(dir)
    const path = join(dir, 'private', 'helios.sqlite')
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    const agent = testAgent(newSession(SessionId(run.sessionId)))
    const store = new RunStore(path)
    store.save(agent, run)
    store.close()
    expect(statSync(join(dir, 'private')).mode & 0o777).toBe(0o700)

    chmodSync(path, 0o644)
    const reopened = new RunStore(path)
    try {
      expect(reopened.getGlobal(run.id)?.id).toBe(run.id)
      expect(statSync(path).mode & 0o777).toBe(0o600)
    } finally {
      reopened.close()
    }
  })
})

describe('RunStore deletion', () => {
  it('hides deleted runs everywhere and keeps older replay records from restoring them', async () => {
    const path = tempDatabase()
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    const session = newSession(SessionId(run.sessionId))
    const agent = testAgent(session)
    let olderEvents: ReturnType<typeof session.snapshotEvents> = []
    const store = new RunStore(path)
    try {
      await store.ensureLoaded(agent)
      const marker = 'private-content-marker'
      run.task = marker
      run.externalContext = { command: marker, status: 'ok', reason: '', text: marker, fetchedAt: run.createdAt }
      run.spec = { sources: [], content: marker, metadata: {}, sections: [], blankSections: [], decisionTables: 0, findings: [], checkedAt: run.createdAt }
      run.repositoryTargets = [{ sourcePath: marker, path: marker, isolated: false }]
      run.preflight = { workspace: marker, stages: [], repositoryCount: 0, repositoryScanComplete: true, hasGitBaseline: true, warnings: [marker], checkedAt: run.createdAt }
      run.approvalHistory = [{ stage: 'testing', attempt: 1, action: 'approved', outcome: 'passed', target: '@complete', feedback: marker, repositoryRevisions: {}, decidedAt: run.createdAt }]
      run.stages.testing!.history = [makeExecution(1, {
        output: { outcome: 'passed', summary: marker, artifact: marker, findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
      })]
      store.save(agent, run)
      appendPluginRecord(session, 'plugin:helios/run' as never, cardRecordOf(run) as never)
      expect(store.listAllItems()).toHaveLength(1)
      olderEvents = session.snapshotEvents()
      expect(olderEvents.some(event => pluginRecordOf(event)?.type === 'plugin:helios/run')).toBe(true)
      run.deletedAt = new Date().toISOString()
      store.save(agent, run)
      expect(() => store.evidence(run.id)).toThrow('Unknown run')
      expect(store.get(run.sessionId, run.id)).toBeUndefined()
      expect(store.getGlobal(run.id)).toBeUndefined()
      expect(store.list(run.sessionId)).toEqual([])
      expect(store.listAllItems()).toEqual([])
      expect(store.attentionCount()).toBe(0)
      const database = new DatabaseSync(path)
      try {
        const row = database.prepare('SELECT snapshot, task, workspace, summary FROM runs WHERE id = ?').get(run.id) as {
          snapshot: string
          task: string
          workspace: string
          summary: string | null
        }
        expect(row.task).toBe('[deleted]')
        expect(database.prepare('SELECT COUNT(*) AS n FROM run_evidence').get()?.n).toBe(0)
        expect(row.workspace).toBe('')
        expect(row.summary).toBeNull()
        expect(row.snapshot).not.toContain('private-content-marker')
        const tombstone = JSON.parse(row.snapshot) as RunSnapshot
        expect(tombstone.stages.testing?.history).toEqual([])
        expect(tombstone.approvalHistory).toEqual([])
        expect(tombstone.repositoryTargets).toEqual([])
      } finally {
        database.close()
      }
    } finally {
      store.close()
    }

    const restored = new RunStore(path)
    try {
      await restored.ensureLoaded(testAgent(restoreSession(session.id, session.header, olderEvents)))
      expect(restored.list(run.sessionId)).toEqual([])
      expect(restored.listAllItems()).toEqual([])
      expect(restored.getGlobal(run.id)).toBeUndefined()
    } finally {
      restored.close()
    }
  })
})

describe('RunStore recovery', () => {
  it('pauses a run whose owning process is gone', () => {
    const path = tempDatabase()
    createSchema(path)
    seed(path, makeRun(), null, null)
    const store = new RunStore(path)
    try {
      const run = store.getGlobal(makeRun().id)
      expect(run?.status).toBe('paused')
      expect(run?.error).toMatch(/restarted/)
    } finally {
      store.close()
    }
  })

  it('leaves a run alone while another live process owns it', () => {
    const path = tempDatabase()
    createSchema(path)
    seed(path, makeRun(), `${process.pid}-live`, new Date().toISOString())
    const store = new RunStore(path)
    try {
      const run = store.getGlobal(makeRun().id)
      expect(run?.status).toBe('running')
    } finally {
      store.close()
    }
  })

  it('pauses a run whose heartbeat is stale even when the pid is alive', () => {
    const path = tempDatabase()
    createSchema(path)
    seed(path, makeRun(), `${process.pid}-stale`, new Date(Date.now() - 10 * 60_000).toISOString())
    const store = new RunStore(path)
    try {
      expect(store.getGlobal(makeRun().id)?.status).toBe('paused')
    } finally {
      store.close()
    }
  })

  it('turns an orphaned queued run into a resumable paused run', () => {
    const path = tempDatabase()
    createSchema(path)
    seed(path, makeRun({ status: 'queued' }), null, null)
    const store = new RunStore(path)
    try {
      const run = store.getGlobal(makeRun().id)
      expect(run?.status).toBe('paused')
      expect(run?.error).toMatch(/queued/)
    } finally {
      store.close()
    }
  })
})

describe('RunStore fork replay isolation', () => {
  it('never imports display records as authority, even from the current session', async () => {
    const path = tempDatabase()
    createSchema(path)
    const parent = makeRun({
      id: '00000000-0000-4000-8000-0000000000aa',
      sessionId: 'parent-session',
      status: 'running',
    })
    const child = makeRun({
      id: '00000000-0000-4000-8000-0000000000bb',
      sessionId: 'child-session',
      status: 'completed',
    })
    const owner = `${process.pid}-live`
    seed(path, parent, owner, new Date().toISOString())
    const agent = {
      session: {
        id: 'child-session',
        snapshotEvents: () => [
          { type: 'plugin:helios/run', data: structuredClone(parent) },
          { type: 'plugin:helios/run', data: structuredClone(child) },
        ],
      },
    } as unknown as Agent
    const store = new RunStore(path)
    try {
      await store.ensureLoaded(agent)
      expect(store.getGlobal(parent.id)?.status).toBe('running')
      expect(store.list('child-session')).toEqual([])
      expect(store.getGlobal(child.id)).toBeUndefined()
      const database = new DatabaseSync(path)
      try {
        const row = database.prepare('SELECT owner, status FROM runs WHERE id = ?').get(parent.id) as { owner: string; status: string }
        expect(row).toEqual({ owner, status: 'running' })
      } finally {
        database.close()
      }
    } finally {
      store.close()
    }
  })

  it('does not resurrect a deleted record from a fork', async () => {
    const path = tempDatabase()
    createSchema(path)
    const deleted = makeRun({
      id: '00000000-0000-4000-8000-0000000000cc',
      sessionId: 'child-session',
      status: 'completed',
      deletedAt: '2026-12-01T00:00:00.000Z',
    })
    const agent = {
      session: {
        id: 'child-session',
        snapshotEvents: () => [{ type: 'plugin:helios/run', data: structuredClone(deleted) }],
      },
    } as unknown as Agent
    const store = new RunStore(path)
    try {
      await store.ensureLoaded(agent)
      expect(store.list('child-session')).toEqual([])
      expect(store.getGlobal(deleted.id)).toBeUndefined()
    } finally {
      store.close()
    }
  })
})

describe('legacy deletion impact', () => {
  it('reads an unscoped legacy run without weakening the profile-bound token', () => {
    const path = tempDatabase()
    createSchema(path)
    const run = makeRun({ status: 'failed' })
    seed(path, run, null, null)
    const store = new RunStore(path, 'legacy-profile')
    try {
      const impact = store.deletionImpact(run.id)
      expect(impact.codes).toEqual([])
      expect(store.checkDeletion(run.id, impact.token)).toBe(impact.token)
    } finally {
      store.close()
    }
  })
})

describe('RunStore corrupt rows', () => {
  it('distinguishes an incompatible projected run from a missing run', () => {
    const path = tempDatabase()
    createSchema(path)
    const incompatible = makeRun({ id: '00000000-0000-4000-8000-0000000000ee', sessionId: 'legacy-session' })
    seed(path, incompatible, null, null)
    const database = new DatabaseSync(path)
    try {
      database.prepare('UPDATE runs SET snapshot = ? WHERE id = ?').run('{}', incompatible.id)
    } finally {
      database.close()
    }
    const store = new RunStore(path)
    try {
      expect(store.listAllItems().map(item => item.id)).toEqual([incompatible.id])
      expect(store.listAll()).toEqual([])
      expect(() => store.getGlobal(incompatible.id)).toThrow(`Unreadable run snapshot: ${incompatible.id}`)
      expect(store.getGlobal('missing')).toBeUndefined()
    } finally {
      store.close()
    }
  })

  it('skips an invalid snapshot row without blocking healthy runs', async () => {
    const path = tempDatabase()
    createSchema(path)
    const healthy = makeRun({ id: '00000000-0000-4000-8000-0000000000dd', sessionId: 'corrupt-session' })
    seed(path, healthy, null, null)
    const database = new DatabaseSync(path)
    try {
      database.prepare(`
        INSERT INTO runs (id, session_id, task, status, current_stage, workflow_id, mode, workspace, delivery_state, created_at, updated_at, snapshot, error, summary, attention_kind, owner, heartbeat_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run('bad-row', 'corrupt-session', 'bad', 'running', 'requirements', 'default', 'standard', '/workspace', null, healthy.createdAt, healthy.updatedAt, '{not json', null, null, null, null, null)
    } finally {
      database.close()
    }
    const store = new RunStore(path)
    try {
      const agent = { session: { id: 'corrupt-session', snapshotEvents: () => [] } } as unknown as Agent
      await expect(store.ensureLoaded(agent)).resolves.toBeUndefined()
      expect(store.getGlobal(healthy.id)?.status).toBe('paused')
      expect(store.getGlobal('bad-row')).toBeUndefined()
      expect(store.listAll().map(run => run.id)).toEqual([healthy.id])
      expect(store.listAllItems().map(item => item.id)).toEqual([healthy.id])
      expect(store.attentionCount()).toBe(1)
    } finally {
      store.close()
    }
  })
})

describe('RunStore owner generation', () => {
  it('treats an owner retired by a closed store as dead even in the same process', () => {
    const path = tempDatabase()
    const store = new RunStore(path)
    const agent = testAgent(newSession(SessionId('owner-session')))
    const run = makeRun({ sessionId: 'owner-session' })
    try {
      store.save(agent, run)
    } finally {
      const database = new DatabaseSync(path)
      try {
        const row = database.prepare('SELECT owner FROM runs WHERE id = ?').get(run.id) as { owner: string }
        store.close()
        expect(ownerIsAlive(row.owner, new Date().toISOString(), Date.now(), () => true)).toBe(false)
      } finally {
        database.close()
      }
    }
  })

  it('pauses queued runs when the store closes so a reload can resume them', () => {
    const path = tempDatabase()
    const store = new RunStore(path)
    const agent = testAgent(newSession(SessionId('queued-session')))
    const run = makeRun({ sessionId: 'queued-session', status: 'queued' })
    store.save(agent, run)
    store.close()

    const reopened = new RunStore(path)
    try {
      const restored = reopened.getGlobal(run.id)
      expect(restored?.status).toBe('paused')
      expect(restored?.error).toMatch(/queued|restarted/i)
    } finally {
      reopened.close()
    }
  })
})

describe('RunStore card records', () => {
  it('keeps the replay record bounded while preserving card fields', () => {
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    const artifact = 'x'.repeat(200_000)
    const stage = run.stages.testing
    if (!stage) throw new Error('testing stage is required')
    stage.history = Array.from({ length: 10 }, (_, index) => ({
      attempt: index + 1,
      status: 'completed' as const,
      repositoryExecutions: [],
      repositoryRevisions: {},
      startedAt: '2026-12-01T00:01:00.000Z',
      endedAt: '2026-12-01T00:02:00.000Z',
      output: {
        outcome: 'passed',
        summary: 'passed',
        artifact,
        findings: [],
        checks: [],
        repositoryPaths: [],
        acceptanceCriteria: [],
      },
    }))
    const card = cardRecordOf(run)
    expect(card.stages.testing?.history).toHaveLength(3)
    expect(card.stages.testing?.history[0]?.output?.artifact.length).toBeLessThan(10_000)
    expect(JSON.stringify(card).length).toBeLessThan(100_000)
    expect(card.id).toBe(run.id)
    expect(card.approvalHistory).toEqual(run.approvalHistory)
  })
})

describe('profile isolation', () => {
  it('scopes newly written runs to the profile that saved them', async () => {
    const path = tempDatabase()
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    const session = newSession(SessionId(run.sessionId))
    const agent = testAgent(session)
    const web = new RunStore(path, 'web')
    try {
      await web.ensureLoaded(agent)
      web.save(agent, run)
    } finally {
      web.close()
    }
    const desktop = new RunStore(path, 'desktop')
    try {
      expect(desktop.listAll()).toEqual([])
      expect(desktop.listAllItems()).toEqual([])
      expect(desktop.attentionCount()).toBe(0)
      expect(desktop.getGlobal(run.id)).toBeUndefined()
    } finally {
      desktop.close()
    }
    const reopened = new RunStore(path, 'web')
    try {
      expect(reopened.listAllItems()).toHaveLength(1)
      expect(reopened.getGlobal(run.id)?.id).toBe(run.id)
    } finally {
      reopened.close()
    }
  })
})
