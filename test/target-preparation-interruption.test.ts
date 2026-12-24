import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stageOutputSchema } from '../src/domain.js'
import * as isolation from '../src/isolation.js'
import * as repository from '../src/repository.js'
import * as revision from '../src/revision.js'
import { HeliosService } from '../src/runner.js'
import { makeExecution, makeRun } from './helpers.js'

function latch() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { resolve, promise }
}

function fixture() {
  const agent = { session: { id: 'session-1', header: { cwd: '/workspace' } } } as Agent
  const service = new HeliosService(new Context())
  const run = makeRun({ isolationRequired: true, isolationEnabled: true })
  const stage = run.stages.requirements!
  stage.status = 'completed'
  stage.visits = 1
  stage.history.push(makeExecution(1, { output: stageOutputSchema.parse({ outcome: 'completed', summary: 'done', artifact: 'requirements' }) }))
  const entry = { parent: agent, controller: new AbortController(), redrive: false, done: Promise.resolve() }
  service['active'].set(run.id, entry)
  service['read'] = async () => run
  const saved = vi.spyOn(service.store, 'save').mockImplementation(() => {})
  vi.spyOn(service.store, 'assertExecutionLeaseInactive').mockImplementation(() => {})
  vi.spyOn(repository, 'normalizeRepositoryPath').mockImplementation(async path => path)
  return { agent, service, run, entry, saved }
}

afterEach(() => vi.restoreAllMocks())

describe('target preparation interruption', () => {
  it.each(['cancel', 'pause'] as const)('preserves %s during a dirty baseline check', async command => {
    const { agent, service, run, entry, saved } = fixture()
    const started = latch()
    const finish = latch()
    vi.spyOn(revision, 'captureWorkspaceBaseline').mockImplementation(async () => {
      started.resolve()
      await finish.promise
      return { dirty: true, revision: 'base' }
    })
    const loop = service['loop'](entry, run)
    await started.promise
    await service[command](agent, run.id)
    saved.mockClear()
    finish.resolve()
    await loop
    expect(run.status).toBe(command === 'cancel' ? 'cancelled' : 'paused')
    expect(run.isolationBlockId).toBeUndefined()
    expect(saved).not.toHaveBeenCalled()
  })

  it('does not start a write stage if a pause lands as preparation returns', async () => {
    const { agent, service, run, entry, saved } = fixture()
    run.currentStage = 'development'
    service['ensurePreflight'] = async () => {}
    service['prepareTargets'] = async () => {
      await service.pause(agent, run.id)
      saved.mockClear()
      return true
    }
    await service['loop'](entry, run)
    expect(run.status).toBe('paused')
    expect(run.stages.development?.visits).toBe(0)
    expect(saved).not.toHaveBeenCalled()
  })

  it('drains an obsolete worktree creation before a resumed drive starts', async () => {
    const { agent, service, run, entry, saved } = fixture()
    const started = latch()
    const finish = latch()
    const target = { sourcePath: '/workspace', path: '/isolated', isolated: true }
    vi.spyOn(revision, 'captureWorkspaceBaseline').mockResolvedValue({ dirty: false, revision: 'base' })
    vi.spyOn(isolation, 'createRepositoryTarget').mockImplementation(async () => {
      started.resolve()
      await finish.promise
      return target
    })
    const cleanup = vi.spyOn(isolation, 'removeRepositoryTargets').mockResolvedValue()
    const loop = service['loop'](entry, run)
    await started.promise
    await service.pause(agent, run.id)
    service['drive'] = vi.fn() // Hold the resumed drive while the old one drains.
    await expect(service.resume(agent, undefined, run.id)).rejects.toThrow(/EXECUTION_STOPPING/)
    finish.resolve()
    await loop
    service['active'].delete(run.id)
    await service.resume(agent, undefined, run.id)
    saved.mockClear()
    expect(cleanup).toHaveBeenCalledExactlyOnceWith([target])
    expect(run.status).toBe('running')
    expect(run.currentStage).toBe('requirements')
    expect(run.repositoryTargets).toEqual([])
    expect(saved).not.toHaveBeenCalled()
  })
})
