import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it } from 'vitest'
import { RunStore, ownerIsAlive } from '../src/run-store.js'
import { makeRun } from './helpers.js'
import type { RunSnapshot } from '../src/domain.js'

const tempDirs: string[] = []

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
      null,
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
    expect(ownerIsAlive('4242-abc', '2026-12-01T00:00:00.000Z', now, () => true)).toBe(true)
    expect(ownerIsAlive('4242-abc', '2026-12-01T00:00:00.000Z', now, () => false)).toBe(false)
    expect(ownerIsAlive('4242-abc', '2026-11-30T23:50:00.000Z', now, () => true)).toBe(false)
  })
})

describe('RunStore deletion', () => {
  it('hides deleted runs everywhere and keeps older replay records from restoring them', async () => {
    const path = tempDatabase()
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    const original = structuredClone(run)
    const agent = {
      session: {
        id: run.sessionId,
        snapshotEvents: () => [{ type: 'plugin:helios/run', data: original }],
      },
    } as unknown as Agent
    const store = new RunStore(path)
    try {
      await store.ensureLoaded(agent)
      store.save(agent, run)
      expect(store.listAllItems()).toHaveLength(1)
      run.deletedAt = new Date().toISOString()
      store.save(agent, run)
      expect(store.get(run.sessionId, run.id)).toBeUndefined()
      expect(store.getGlobal(run.id)).toBeUndefined()
      expect(store.list(run.sessionId)).toEqual([])
      expect(store.listAllItems()).toEqual([])
      expect(store.attentionCount()).toBe(0)
    } finally {
      store.close()
    }

    const restored = new RunStore(path)
    try {
      await restored.ensureLoaded(agent)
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
