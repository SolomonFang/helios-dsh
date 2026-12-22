import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it, vi } from 'vitest'
import { DeliveryOperations, type DeliveryOperationsHost } from '../src/delivery/delivery-operations.js'
import type { RunStore } from '../src/run-store.js'
import type { RunSnapshot } from '../src/domain.js'
import { makeRun } from './helpers.js'

function makeOps(run: RunSnapshot) {
  const saved: RunSnapshot[] = []
  const host: DeliveryOperationsHost = {
    ctx: { logger: { warn: vi.fn() } } as unknown as DeliveryOperationsHost['ctx'],
    store: { save: (_agent: Agent, snapshot: RunSnapshot) => { saved.push(snapshot) } } as unknown as RunStore,
    language: () => 'zh',
    config: () => { throw new Error('config should not be needed for guard checks') },
    workspaceFor: () => '/tmp',
    isStopping: () => false,
    serialized: async (_agent, operation) => operation(),
    read: async () => run,
  }
  return { ops: new DeliveryOperations(host), saved }
}

const agent = {} as Agent

describe('DeliveryOperations', () => {
  it('rejects apply for runs that are not completed or not waiting to apply', async () => {
    const running = makeRun({ status: 'running', deliveryState: 'pending' })
    await expect(makeOps(running).ops.apply(agent, running.id)).rejects.toThrow('Cannot apply a running run.')

    const done = makeRun({ status: 'completed', deliveryState: 'applied' })
    await expect(makeOps(done).ops.apply(agent, done.id)).rejects.toThrow('no isolated changes waiting to be applied')
  })

  it('rejects discard for active runs or runs without pending delivery state', async () => {
    const running = makeRun({ status: 'running', deliveryState: 'pending' })
    await expect(makeOps(running).ops.discard(agent, running.id)).rejects.toThrow('Cancel the active run before discarding')

    const applied = makeRun({ status: 'completed', deliveryState: 'applied' })
    await expect(makeOps(applied).ops.discard(agent, applied.id)).rejects.toThrow('no isolated changes to discard')
  })

  it('marks pending delivery discarded when discard succeeds cleanly', async () => {
    const run = makeRun({ status: 'completed', deliveryState: 'pending', repositoryTargets: [] })
    const { ops, saved } = makeOps(run)
    const result = await ops.discard(agent, run.id)
    expect(result.deliveryState).toBe('discarded')
    expect(saved).toContain(run)
  })

  it('exposes active conflict-fix state and closes cleanly', () => {
    const run = makeRun({ status: 'completed' })
    const { ops } = makeOps(run)
    expect(ops.hasActiveFix(run.id)).toBe(false)
    expect(() => ops.close()).not.toThrow()
    expect(ops.hasActiveFix(run.id)).toBe(false)
  })
})
