import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HeliosService } from '../src/runner.js'
import { RunConflictError, RunStore } from '../src/run-store.js'
import { makeExecution, makeRun } from './helpers.js'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'helios-execution-leases-'))
  directories.push(directory)
  return join(directory, 'runs.sqlite')
}

function agentFor(sessionId: string): Agent {
  return { session: { id: sessionId, header: { cwd: '/repo' } } } as unknown as Agent
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  vi.restoreAllMocks()
})

describe('execution leases', () => {
  it('enforces a workspace cap independently while keeping the global cap', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const path = databasePath()
    const store = new RunStore(path, 'web')
    const preflight = (workspace: string) => ({
      workspace, stages: [], repositoryCount: 1, repositoryScanComplete: true,
      hasGitBaseline: true, warnings: [], checkedAt: '2026-12-01T00:00:00.000Z',
    })
    const first = makeRun({ id: '00000000-0000-4000-8000-000000000031', status: 'paused', preflight: preflight('/workspace-a') })
    const second = makeRun({ id: '00000000-0000-4000-8000-000000000032', status: 'paused', preflight: preflight('/workspace-a') })
    const third = makeRun({ id: '00000000-0000-4000-8000-000000000033', status: 'paused', preflight: preflight('/workspace-b') })
    const agent = agentFor(first.sessionId)
    try {
      store.save(agent, first)
      store.save(agent, second)
      store.save(agent, third)
      first.status = 'running'
      store.save(agent, first)
      expect(store.tryAcquireExecutionLease(first, 3, 1, '/workspace-a')).toBeTruthy()
      expect(store.tryAcquireExecutionLease(second, 3, 1, '/workspace-a')).toBeUndefined()
      third.status = 'running'
      store.save(agent, third)
      expect(store.tryAcquireExecutionLease(third, 3, 1, '/workspace-b')).toBeTruthy()
      store.releaseExecutionLease(first)
      first.status = 'paused'
      store.save(agent, first)
      second.status = 'running'
      store.save(agent, second)
      expect(store.tryAcquireExecutionLease(second, 3, 1, '/workspace-a')).toBeTruthy()
      store.releaseExecutionLease(second)
      store.releaseExecutionLease(third)
    } finally {
      store.releaseExecutionLease(first)
      store.releaseExecutionLease(second)
      store.releaseExecutionLease(third)
      store.close()
    }
  })

  it('limits bootstrap preparation leases per workspace without blocking other workspaces', () => {
    const path = databasePath()
    const first = new RunStore(path, 'web')
    const second = new RunStore(path, 'web')
    const firstRun = makeRun({ id: '00000000-0000-4000-8000-000000000041', status: 'paused' })
    const secondRun = makeRun({ id: '00000000-0000-4000-8000-000000000042', status: 'paused' })
    const agent = agentFor(firstRun.sessionId)
    try {
      first.save(agent, firstRun)
      second.save(agent, secondRun)
      const token = first.tryAcquireBootstrapLease(firstRun.id, '/workspace-a', '/workspace-a', 1)
      expect(token).toBeTruthy()
      expect(second.tryAcquireBootstrapLease(secondRun.id, '/workspace-a', '/workspace-a', 1)).toBeUndefined()
      const otherWorkspace = second.tryAcquireBootstrapLease(secondRun.id, '/workspace-b', '/workspace-b', 1)
      expect(otherWorkspace).toBeTruthy()
      first.releaseBootstrapLease(firstRun.id, '/workspace-a', token!)
      const sameWorkspace = second.tryAcquireBootstrapLease(secondRun.id, '/workspace-a', '/workspace-a', 1)
      expect(sameWorkspace).toBeTruthy()
      second.releaseBootstrapLease(secondRun.id, '/workspace-b', otherWorkspace!)
      second.releaseBootstrapLease(secondRun.id, '/workspace-a', sameWorkspace!)
    } finally {
      first.close()
      second.close()
    }
  })

  it('fences stale writers and only admits a replacement after release', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const path = databasePath()
    const first = new RunStore(path, 'web')
    const second = new RunStore(path, 'web')
    const run = makeRun({ status: 'running' })
    const agent = agentFor(run.sessionId)
    try {
      first.save(agent, run)
      expect(first.tryAcquireExecutionLease(run, 1)).toBeTruthy()
      run.status = 'paused'
      expect(() => first.save(agent, run)).not.toThrow()
      expect(() => second.assertExecutionLeaseInactive(run.id)).toThrow(/EXECUTION_STOPPING/)

      first.releaseExecutionLease(run)
      const replacement = second.getGlobal(run.id)!
      expect(() => second.assertExecutionLeaseInactive(run.id)).not.toThrow()
      expect(second.tryAcquireExecutionLease(replacement, 1)).toBeTruthy()
      replacement.status = 'running'
      expect(() => second.save(agent, replacement)).not.toThrow()

      run.status = 'completed'
      expect(() => first.save(agent, run)).toThrow(RunConflictError)
      replacement.status = 'paused'
      second.save(agent, replacement)
      second.releaseExecutionLease(replacement)
      const database = new DatabaseSync(path)
      expect(database.prepare('SELECT COUNT(*) AS count FROM run_execution_leases').get()).toMatchObject({ count: 0 })
      database.close()
    } finally {
      first.close()
      second.close()
    }
  })

  it('enforces the concurrency budget across stores and reclaims dead owners', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const path = databasePath()
    const first = new RunStore(path, 'web')
    const second = new RunStore(path, 'web')
    const firstRun = makeRun({ id: '00000000-0000-4000-8000-000000000001', status: 'paused' })
    const secondRun = makeRun({ id: '00000000-0000-4000-8000-000000000002', status: 'paused' })
    const thirdRun = makeRun({ id: '00000000-0000-4000-8000-000000000003', status: 'paused' })
    const agent = agentFor(firstRun.sessionId)
    try {
      first.save(agent, firstRun)
      second.save(agent, secondRun)
      second.save(agent, thirdRun)
      firstRun.status = 'running'
      first.save(agent, firstRun)
      expect(first.tryAcquireExecutionLease(firstRun, 2)).toBeTruthy()
      thirdRun.status = 'running'
      second.save(agent, thirdRun)
      expect(second.tryAcquireExecutionLease(thirdRun, 2)).toBeTruthy()
      secondRun.status = 'running'
      second.save(agent, secondRun)
      expect(second.tryAcquireExecutionLease(secondRun, 2)).toBeUndefined()

      firstRun.status = 'paused'
      first.save(agent, firstRun)
      first.releaseExecutionLease(firstRun)
      expect(second.tryAcquireExecutionLease(secondRun, 2)).toBeTruthy()
      secondRun.status = 'paused'
      second.save(agent, secondRun)
      second.releaseExecutionLease(secondRun)
      thirdRun.status = 'paused'
      second.save(agent, thirdRun)
      second.releaseExecutionLease(thirdRun)
    } finally {
      first.releaseExecutionLease(firstRun)
      second.releaseExecutionLease(secondRun)
      second.releaseExecutionLease(thirdRun)
      first.close()
      second.close()
    }
  })

  it('blocks public resume until the previous owner releases its lease', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const home = databasePath().replace(/runs\.sqlite$/, 'home')
    process.env.DSH_HOME = home
    const path = join(home, 'helios.sqlite')
    const owner = new RunStore(path, process.env.DSH_PROFILE ?? '')
    const run = makeRun({ status: 'paused', currentStage: 'design' })
    run.stages.design = {
      visits: 1,
      status: 'waiting_approval',
      history: [makeExecution(1, { output: { outcome: 'completed', summary: 'design', artifact: '# design', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] } })],
    }
    const agent = agentFor(run.sessionId)
    owner.save(agent, run)
    expect(owner.tryAcquireExecutionLease(run, 1)).toBeTruthy()

    const context = new Context()
    context.provide('subagents', { rootOf: () => agent } as unknown as Context['subagents'])
    const service = new HeliosService(context)
    try {
      await expect(service.resume(agent, undefined, run.id)).rejects.toThrow(/EXECUTION_STOPPING/)
      owner.releaseExecutionLease(run)
      const resumed = await service.resume(agent, undefined, run.id)
      expect(resumed.status).toBe('waiting_approval')
    } finally {
      owner.close()
      await service.close()
    }
  })

  it('reclaims dead leases and refuses to close only its own active execution', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const path = databasePath()
    const first = new RunStore(path, 'web')
    const second = new RunStore(path, 'web')
    const run = makeRun({ status: 'paused' })
    const agent = agentFor(run.sessionId)
    first.save(agent, run)
    expect(first.tryAcquireExecutionLease(run, 1)).toBeTruthy()
    expect(first.tryAcquireExecutionLease(run, 1)).toBeUndefined()
    expect(() => first.close()).toThrow(/stage execution is still active/)
    expect(() => second.close()).not.toThrow()

    const database = new DatabaseSync(path)
    database.prepare("UPDATE run_execution_leases SET owner = '99999999-dead', owner_pid = 99999999").run()
    database.close()
    const third = new RunStore(path, 'web')
    expect(third.tryAcquireExecutionLease(run, 1)).toBeTruthy()
    third.releaseExecutionLease(run)
    third.close()
    second.close()
    first.releaseExecutionLease(run)
    expect(() => first.close()).not.toThrow()
  })
})
