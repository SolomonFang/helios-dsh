import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertDeliveryToken, deliveryTokenFor } from '../src/delivery-confirmation.js'
import { deliveryBasisSnapshot } from '../src/delivery-basis.js'
import { cardRecordOf } from '../src/run-projection.js'
import { RunStore } from '../src/run-store.js'
import { makeRun } from './helpers.js'

const temporary: string[] = []
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function pendingRun() {
  return makeRun({
    status: 'completed', deliveryState: 'pending',
    repositoryTargets: [{ sourcePath: '/work/api', path: '/isolated/api', sourceBranch: 'refs/heads/main', isolated: true, checkpointed: true, deliveryHead: 'b'.repeat(40) }],
    integration: { status: 'failed', action: 'merge', attempt: 1, conflicts: [], fixAttempts: [] },
  })
}

describe('delivery confirmation binding', () => {
  it('keeps the Host token stable across the card projection but rejects a changed journal', () => {
    const run = pendingRun()
    const token = deliveryTokenFor(run)!
    expect(token).toMatch(/^[a-f0-9]{64}$/)
    expect(cardRecordOf(run).deliveryToken).toBe(token)
    expect(deliveryBasisSnapshot(run)).not.toContain('deliveryToken')
    expect(() => assertDeliveryToken(run, token)).not.toThrow()
    run.integration!.attempt = 2
    expect(() => assertDeliveryToken(run, token)).toThrow('STALE_DELIVERY')
    expect(() => assertDeliveryToken(run, undefined)).toThrow('STALE_DELIVERY')
  })

  it('does not persist the ephemeral delivery token in SQLite', () => {
    const directory = mkdtempSync(join(tmpdir(), 'helios-delivery-token-'))
    temporary.push(directory)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = pendingRun()
    run.deliveryToken = 'a'.repeat(64)
    const store = new RunStore(join(directory, 'runs.sqlite'))
    try {
      store.save({ session: { id: run.sessionId } } as Agent, run)
      const stored = store.getGlobal(run.id)!
      expect(stored.deliveryToken).toBeUndefined()
      expect(stored.writeVersion).toBe(1)
      expect(store.listAllItems()[0]?.writeVersion).toBe(stored.writeVersion)
      expect(deliveryTokenFor(stored)).toBe(deliveryTokenFor(run))
    } finally {
      store.close()
    }
  })
})
