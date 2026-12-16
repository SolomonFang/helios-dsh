import { describe, expect, it } from 'vitest'
import { integrationActionOf, refreshChanges } from '../src/integration.js'
import { makeRun } from './helpers.js'

describe('integration helpers', () => {
  it('reports the current integration action only after a rebase or merge started', () => {
    const run = makeRun()
    expect(integrationActionOf(run)).toBeUndefined()

    run.integration = { status: 'rebasing', action: 'rebase', conflicts: [], attempt: 1, fixAttempts: [] }
    expect(integrationActionOf(run)).toBe('rebase')

    run.integration = { ...run.integration, status: 'merging', action: 'merge' }
    expect(integrationActionOf(run)).toBe('merge')
  })

  it('does not collect changes or persist when a run has no repository targets', async () => {
    const run = makeRun()
    let persisted = 0
    await refreshChanges(run, { persist: () => { persisted += 1 } })
    expect(run.changes).toBeUndefined()
    expect(persisted).toBe(0)
  })
})
