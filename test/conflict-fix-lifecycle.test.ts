import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { DeliveryOperations, type DeliveryOperationsHost } from '../src/delivery/delivery-operations.js'
import { deliveryTokenFor } from '../src/delivery-confirmation.js'
import { makeRun } from './helpers.js'
import type { RunStore } from '../src/run-store.js'
import type { ResolvedConfig } from '../src/domain.js'

it('disposes an unresponsive conflict child before releasing its write lock', async () => {
  const run = makeRun({ status: 'completed', deliveryState: 'pending', repositoryTargets: [{ sourcePath: '/source', path: '/missing-worktree', isolated: true, checkpointed: true, deliveryHead: 'b'.repeat(40) }],
    integration: { status: 'conflict', action: 'rebase', attempt: 1, conflicts: [{ sourcePath: '/source', path: 'a.ts' }], fixAttempts: [] } })
  const locks = new Set<string>()
  const store = {
    save: vi.fn(),
    acquireRepositoryLocks: (_runId: string, keys: readonly string[]) => {
      for (const key of keys) locks.add(key)
      return { token: 'lock-a', keys }
    },
    releaseRepositoryLocks: (lock: { keys: readonly string[] }) => { for (const key of lock.keys) locks.delete(key) },
  } as unknown as RunStore
  let finishDisposal!: () => void
  const dispose = vi.fn(() => new Promise<void>(resolve => { finishDisposal = resolve }))
  let activationPrompt = ''
  const ctx = {
    logger: { warn: vi.fn() },
    agents: { get: () => undefined },
    on: () => () => true,
    subagents: {
      startActivation: vi.fn(async (options: { prompt: Array<{ text: string }> }) => {
        activationPrompt = options.prompt.map(part => part.text).join('\n')
        return {
          childId: 'child-a',
          result: new Promise(() => {}),
          dispose,
        }
      }),
    },
  } as unknown as Context
  const host: DeliveryOperationsHost = {
    ctx,
    store,
    language: () => 'en',
    config: () => ({ agents: { development: { description: 'dev', instructions: 'CUSTOM CONFLICT RULE', preset: 'helios-development', backend: 'spawn', timeoutMs: 20 } } } as unknown as ResolvedConfig),
    workspaceFor: () => '/source',
    isStopping: () => false,
    serialized: async (_agent, operation) => operation(),
    read: async () => run,
    drive: vi.fn(),
  }
  const ops = new DeliveryOperations(host)
  await ops.fix({} as Agent, run.id, deliveryTokenFor(run))
  expect(activationPrompt).toContain('CUSTOM CONFLICT RULE')
  expect(activationPrompt).toContain('Working directory (Worktree)')
  expect(ops.hasActiveFix(run.id)).toBe(true)
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1))
  const closing = ops.close()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(ops.hasActiveFix(run.id)).toBe(true)
  expect(locks.size).toBe(1)
  finishDisposal()
  await closing
  expect(ops.hasActiveFix(run.id)).toBe(false)
  expect(locks.size).toBe(0)
  expect(run.integration?.fixAttempts.at(-1)?.status).toBe('failed')
})
