import { describe, expect, it } from 'vitest'
import { conciseTaskLabel, runCenterPollDelay, shouldNotifyRunTransition } from '../src/client/run-center-logic.js'

describe('run center logic', () => {
  it('uses bounded exponential polling backoff', () => {
    expect(runCenterPollDelay(0)).toBe(5000)
    expect(runCenterPollDelay(1)).toBe(10000)
    expect(runCenterPollDelay(2)).toBe(20000)
    expect(runCenterPollDelay(8)).toBe(60000)
  })

  it('normalizes and truncates long task labels by code point', () => {
    expect(conciseTaskLabel('  first line\nsecond   line  ')).toBe('first line second line')
    expect(conciseTaskLabel('short task')).toBe('short task')
    const label = conciseTaskLabel('a'.repeat(100))
    expect([...label]).toHaveLength(81)
    expect(label.endsWith('…')).toBe(true)
    expect(conciseTaskLabel(`${'😀'.repeat(80)}x`)).toBe(`${'😀'.repeat(80)}…`)
  })

  it('notifies only for new attention states while hidden and granted', () => {
    const waiting = { status: 'waiting_approval' } as const
    expect(shouldNotifyRunTransition(waiting, 'running:', 'granted', true)).toBe(true)
    expect(shouldNotifyRunTransition(waiting, 'waiting_approval:', 'granted', true)).toBe(false)
    expect(shouldNotifyRunTransition(waiting, undefined, 'granted', true)).toBe(false)
    expect(shouldNotifyRunTransition(waiting, 'running:', 'granted', false)).toBe(false)
    expect(shouldNotifyRunTransition(waiting, 'running:', 'denied', true)).toBe(false)
    expect(shouldNotifyRunTransition({ status: 'completed', deliveryState: 'pending' }, 'completed:', 'granted', true)).toBe(true)
    expect(shouldNotifyRunTransition({ status: 'paused', error: 'failed' }, 'running:', 'granted', true)).toBe(true)
    expect(shouldNotifyRunTransition({ status: 'paused' }, 'running:', 'granted', true)).toBe(false)
  })
})
