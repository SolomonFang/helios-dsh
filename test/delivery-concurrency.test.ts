import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { DeliveryOperations, type DeliveryOperationsHost } from '../src/delivery/delivery-operations.js'
import { deliveryTokenFor } from '../src/delivery-confirmation.js'
import { RunStore } from '../src/run-store.js'
import { makeRun } from './helpers.js'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('cross-host delivery fencing', () => {
  it('rejects a second rebase before either writer can interleave', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const directory = mkdtempSync(join(tmpdir(), 'helios-delivery-race-'))
    directories.push(directory)
    const repository = join(directory, 'repo')
    execFileSync('git', ['init', '-q', repository])
    writeFileSync(join(repository, 'file.txt'), 'base')
    execFileSync('git', ['add', 'file.txt'], { cwd: repository })
    execFileSync('git', ['-c', 'user.name=Helios Test', '-c', 'user.email=helios@test.invalid', 'commit', '-qm', 'init'], { cwd: repository })
    const file = join(directory, 'runs.sqlite')
    const firstStore = new RunStore(file, 'one')
    const secondStore = new RunStore(file, 'two')
    const run = makeRun({ status: 'completed', deliveryState: 'pending', repositoryTargets: [{ sourcePath: repository, path: join(directory, 'missing-worktree'), isolated: true, checkpointed: true, deliveryHead: 'b'.repeat(40) }] })
    const agent = { session: { id: run.sessionId } } as Agent
    const makeHost = (store: RunStore): DeliveryOperationsHost => ({
      ctx: { logger: { warn: vi.fn() } } as unknown as Context,
      store,
      language: () => 'en',
      config: () => { throw new Error('not needed for this race') },
      workspaceFor: () => repository,
      isStopping: () => false,
      serialized: async (_agent, operation) => operation(),
      read: async () => run,
      drive: vi.fn(),
    })
    const first = new DeliveryOperations(makeHost(firstStore))
    const second = new DeliveryOperations(makeHost(secondStore))
    try {
      const results = await Promise.allSettled([
        first.rebase(agent, run.id, undefined, deliveryTokenFor(run)),
        second.rebase(agent, run.id, undefined, deliveryTokenFor(run)),
      ])
      expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
      const busy = results.find(result => result.status === 'rejected' && String(result.reason).includes('REPOSITORY_BUSY'))
      expect(busy).toBeDefined()
    } finally {
      firstStore.close()
      secondStore.close()
    }
  })
})
