import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it, vi } from 'vitest'
import { DeliveryOperations, type DeliveryOperationsHost } from '../src/delivery/delivery-operations.js'
import * as isolation from '../src/isolation.js'
import type { RunStore } from '../src/run-store.js'
import type { RunSnapshot } from '../src/domain.js'
import { makeRun } from './helpers.js'
import { deliveryTokenFor } from '../src/delivery-confirmation.js'

function makeOps(run: RunSnapshot) {
  const saved: RunSnapshot[] = []
  const locks = new Set<string>()
  const host: DeliveryOperationsHost = {
    ctx: { logger: { warn: vi.fn() } } as unknown as DeliveryOperationsHost['ctx'],
    store: {
      save: (_agent: Agent, snapshot: RunSnapshot) => { saved.push(snapshot) },
      acquireRepositoryLocks: (_runId: string, keys: readonly string[]) => {
        for (const key of keys) locks.add(key)
        return { token: 'test-lock', keys }
      },
      releaseRepositoryLocks: (lock: { keys: readonly string[] }) => { for (const key of lock.keys) locks.delete(key) },
      latestIntegrationJob: () => undefined,
      updateIntegrationJob: () => undefined,
    } as unknown as RunStore,
    language: () => 'zh',
    config: () => { throw new Error('config should not be needed for guard checks') },
    workspaceFor: () => '/tmp',
    isStopping: () => false,
    serialized: async (_agent, operation) => operation(),
    read: async () => run,
    drive: vi.fn(),
  }
  return { ops: new DeliveryOperations(host), saved, locks }
}

const agent = {} as Agent

describe('DeliveryOperations', () => {
  it('rejects apply for runs that are not completed or not waiting to apply', async () => {
    const running = makeRun({ status: 'running', deliveryState: 'pending' })
    await expect(makeOps(running).ops.apply(agent, running.id, undefined)).rejects.toThrow('not completed')

    const done = makeRun({ status: 'completed', deliveryState: 'applied' })
    await expect(makeOps(done).ops.apply(agent, done.id, undefined)).rejects.toThrow('already merged')
  })

  it('rejects discard for active runs or runs without pending delivery state', async () => {
    const running = makeRun({ status: 'running', deliveryState: 'pending' })
    await expect(makeOps(running).ops.discard(agent, running.id, undefined)).rejects.toThrow('Cancel the active run before discarding')

    const applied = makeRun({ status: 'completed', deliveryState: 'applied' })
    await expect(makeOps(applied).ops.discard(agent, applied.id, undefined)).rejects.toThrow('already merged')
    const missing = makeRun({ status: 'completed', deliveryState: 'pending', repositoryTargets: [] })
    await expect(makeOps(missing).ops.discard(agent, missing.id, undefined)).rejects.toThrow('no isolated worktree')
  })

  it.each(['completed', 'failed', 'cancelled'] as const)('discards isolated changes after a %s run', async status => {
    const run = makeRun({ status, deliveryState: 'pending', repositoryTargets: [{ sourcePath: '/src', path: '/tree', isolated: true }] })
    const { ops, saved } = makeOps(run)
    const cleanup = vi.spyOn(isolation, 'removeRepositoryTargets').mockResolvedValue(undefined)
    try {
      const result = await ops.discard(agent, run.id, deliveryTokenFor(run))
      expect(cleanup).toHaveBeenCalledWith(run.repositoryTargets)
      expect(result.deliveryState).toBe('discarded')
      expect(saved).toContain(run)
    } finally { cleanup.mockRestore() }
  })

  it.each(['fixing', 'merging', 'rebasing'] as const)('blocks discard during %s before touching the worktree', async status => {
    const run = makeRun({ status: 'completed', deliveryState: 'pending', repositoryTargets: [{ sourcePath: '/src', path: '/tree', isolated: true }],
      integration: { status, attempt: 1, conflicts: [], fixAttempts: [] } })
    const { ops, saved } = makeOps(run)
    await expect(ops.discard(agent, run.id, undefined)).rejects.toThrow('still running')
    expect(saved).toEqual([])
    expect(run.deliveryState).toBe('pending')
  })

  it('exposes active conflict-fix state and closes cleanly', () => {
    const run = makeRun({ status: 'completed' })
    const { ops } = makeOps(run)
    expect(ops.hasActiveFix(run.id)).toBe(false)
    expect(() => ops.close()).not.toThrow()
    expect(ops.hasActiveFix(run.id)).toBe(false)
  })

  it('rejects an old confirmation after the conflict journal changes', async () => {
    const run = makeRun({ status: 'completed', deliveryState: 'pending', repositoryTargets: [{ sourcePath: '/src', path: '/tree', isolated: true }],
      integration: { status: 'conflict', action: 'rebase', attempt: 1, conflicts: [{ sourcePath: '/src', path: 'a.ts' }], fixAttempts: [] } })
    const { ops, saved } = makeOps(run)
    const oldToken = deliveryTokenFor(run)
    run.integration!.conflicts[0]!.path = 'changed-after-review.ts'
    await expect(ops.abort(agent, run.id, oldToken)).rejects.toThrow('STALE_DELIVERY')
    await expect(ops.fix(agent, run.id, oldToken)).rejects.toThrow('STALE_DELIVERY')
    expect(saved).toEqual([])
  })
})
