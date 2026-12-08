import { describe, expect, it } from 'vitest'
import { conciseTaskLabel, quickCommandFor, runCenterDisplayStatus, runCenterPollDelay, runCenterStateKey, shouldNotifyRunTransition } from '../src/client/run-center-logic.js'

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

  it('keeps approvals out of quick commands and exposes only safe shortcuts', () => {
    expect(quickCommandFor({ status: 'waiting_approval', attentionKind: 'approval' })).toBeUndefined()
    expect(quickCommandFor({ status: 'paused', attentionKind: 'clarification' })).toBeUndefined()
    expect(quickCommandFor({ status: 'failed' })).toBe('retry')
    expect(quickCommandFor({ status: 'paused', error: 'model failed' })).toBe('resume')
    expect(quickCommandFor({ status: 'completed', deliveryState: 'pending' })).toBe('merge')
  })

  it('surfaces clarification and delivery states instead of generic paused or completed labels', () => {
    expect(runCenterDisplayStatus({ status: 'paused', attentionKind: 'clarification' })).toBe('needsClarification')
    expect(runCenterDisplayStatus({ status: 'completed', deliveryState: 'pending' })).toBe('pending')
    expect(runCenterDisplayStatus({ status: 'paused', error: 'model failed' })).toBe('pausedError')
  })

  it('includes the attention kind in the notification transition key', () => {
    expect(runCenterStateKey({ status: 'paused' })).not.toBe(runCenterStateKey({ status: 'paused', attentionKind: 'clarification' }))
  })

  it('notifies only for new attention states while hidden and granted', () => {
    const waiting = { status: 'waiting_approval' } as const
    expect(shouldNotifyRunTransition(waiting, runCenterStateKey({ status: 'running' }), 'granted', true)).toBe(true)
    expect(shouldNotifyRunTransition(waiting, runCenterStateKey(waiting), 'granted', true)).toBe(false)
    expect(shouldNotifyRunTransition(waiting, undefined, 'granted', true)).toBe(false)
    expect(shouldNotifyRunTransition(waiting, runCenterStateKey({ status: 'running' }), 'granted', false)).toBe(false)
    expect(shouldNotifyRunTransition(waiting, runCenterStateKey({ status: 'running' }), 'denied', true)).toBe(false)
    expect(shouldNotifyRunTransition({ status: 'completed', deliveryState: 'pending' }, runCenterStateKey({ status: 'completed' }), 'granted', true)).toBe(true)
    expect(shouldNotifyRunTransition({ status: 'paused', error: 'failed' }, runCenterStateKey({ status: 'running' }), 'granted', true)).toBe(true)
    expect(shouldNotifyRunTransition({ status: 'paused', attentionKind: 'clarification' }, runCenterStateKey({ status: 'running' }), 'granted', true)).toBe(true)
    expect(shouldNotifyRunTransition({ status: 'paused', attentionKind: 'clarification' }, runCenterStateKey({ status: 'paused' }), 'granted', true)).toBe(true)
    expect(shouldNotifyRunTransition({ status: 'paused' }, runCenterStateKey({ status: 'running' }), 'granted', true)).toBe(false)
  })
})
