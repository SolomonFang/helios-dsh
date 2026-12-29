import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeliosService } from '../src/runner.js'
import { makeRun } from './helpers.js'

let root = ''
const previousHome = process.env.DSH_HOME

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-worker-'))
  process.env.DSH_HOME = join(root, 'home')
})

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  vi.restoreAllMocks()
})

describe('integration worker', () => {
  it('resolves the queued job through its session agent instead of the job id', async () => {
    const sessionId = 'worker-session'
    const agent = { session: { id: sessionId, header: { cwd: '/repo' } } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('agents', {
      get: (id: string) => id === sessionId ? agent : undefined,
      list: () => [agent],
    } as unknown as Context['agents'])
    const service = new HeliosService(ctx)
    try {
      const run = makeRun({
        id: '00000000-0000-4000-8000-000000000051',
        sessionId,
        status: 'completed',
        deliveryState: 'pending',
        deliveryProtocol: 'queue-v1',
      })
      service.store.save(agent, run)
      const job = service.store.ensureIntegrationJob(run, { sourcePath: '/repo', targetRef: 'refs/heads/main' })
      const resume = vi.spyOn(service['delivery'], 'resumeIntegrationJob').mockResolvedValue(true)
      service['pumpIntegrationJobs']()
      await vi.waitFor(() => expect(resume).toHaveBeenCalledWith(agent, job.id))
    } finally {
      await service.close()
    }
  })

  it('defers a queue head whose session is unloaded and then runs the next same-queue job', async () => {
    const workerSession = 'worker-session'
    const workerAgent = { session: { id: workerSession, header: { cwd: '/repo' } } } as unknown as Agent
    const missingAgent = { session: { id: 'missing-session', header: { cwd: '/repo' } } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('agents', {
      get: (id: string) => id === workerSession ? workerAgent : undefined,
      list: () => [workerAgent],
    } as unknown as Context['agents'])
    const service = new HeliosService(ctx)
    try {
      const headRun = makeRun({
        id: '00000000-0000-4000-8000-000000000052',
        sessionId: 'missing-session',
        status: 'completed', deliveryState: 'pending', deliveryProtocol: 'queue-v1',
      })
      const nextRun = makeRun({
        id: '00000000-0000-4000-8000-000000000053',
        sessionId: workerSession,
        status: 'completed', deliveryState: 'pending', deliveryProtocol: 'queue-v1',
      })
      service.store.save(missingAgent, headRun)
      service.store.save(workerAgent, nextRun)
      const target = { sourcePath: '/repo', targetRef: 'refs/heads/main' }
      const headJob = service.store.ensureIntegrationJob(headRun, target)
      const nextJob = service.store.ensureIntegrationJob(nextRun, target)
      const resume = vi.spyOn(service['delivery'], 'resumeIntegrationJob').mockResolvedValue(true)

      service['pumpIntegrationJobs']()
      expect(service.store.latestIntegrationJob(headRun.id)).toMatchObject({ id: headJob.id, state: 'blocked' })
      expect(resume).not.toHaveBeenCalled()

      service['pumpIntegrationJobs']()
      await vi.waitFor(() => expect(resume).toHaveBeenCalledWith(workerAgent, nextJob.id))
    } finally {
      await service.close()
    }
  })
})
