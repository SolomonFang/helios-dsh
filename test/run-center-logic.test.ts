import { describe, expect, it } from 'vitest'
import { canDeleteRun, conciseTaskLabel, quickCommandFor, runCenterColumn, runCenterColumnIds, runCenterDisplayStatus, runCenterPollDelay, runCenterStateKey, shouldPollRunCenter, shouldNotifyRunTransition } from '../src/client/run-center-logic.js'

describe('run center logic', () => {
  it('maps every built-in stage and terminal state into the six kanban columns', () => {
    expect(runCenterColumnIds).toEqual(['analysis', 'design', 'coding', 'review', 'done', 'cancelled'])
    expect(runCenterColumn({ status: 'queued', currentStage: 'requirements' })).toBe('analysis')
    expect(runCenterColumn({ status: 'running', currentStage: 'design' })).toBe('design')
    expect(runCenterColumn({ status: 'running', currentStage: 'development' })).toBe('coding')
    expect(runCenterColumn({ status: 'waiting_approval', currentStage: 'review' })).toBe('review')
    expect(runCenterColumn({ status: 'waiting_approval', currentStage: 'testing' })).toBe('review')
    expect(runCenterColumn({ status: 'completed', currentStage: 'testing' })).toBe('done')
    expect(runCenterColumn({ status: 'cancelled', currentStage: 'development' })).toBe('cancelled')
    expect(runCenterColumn({ status: 'failed', currentStage: 'custom_verification' })).toBe('review')
  })

  it('keeps polling hidden runs when the browser can notify', () => {
    expect(shouldPollRunCenter(true, 'granted')).toBe(true)
    expect(shouldPollRunCenter(true, 'denied')).toBe(false)
    expect(shouldPollRunCenter(false, 'default')).toBe(true)
  })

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

  it('allows deletion only after execution and isolated delivery are settled', () => {
    expect(canDeleteRun({ status: 'completed' })).toBe(true)
    expect(canDeleteRun({ status: 'cancelled' })).toBe(true)
    expect(canDeleteRun({ status: 'failed' })).toBe(true)
    expect(canDeleteRun({ status: 'running' })).toBe(false)
    expect(canDeleteRun({ status: 'waiting_approval' })).toBe(false)
    expect(canDeleteRun({ status: 'completed', deliveryState: 'pending' })).toBe(false)
    expect(canDeleteRun({ status: 'completed', deliveryState: 'applied' })).toBe(true)
    expect(canDeleteRun({ status: 'completed', deliveryState: 'discarded' })).toBe(true)
  })

  it('keeps approvals out of quick commands and exposes only safe shortcuts', () => {
    expect(quickCommandFor({ status: 'waiting_approval', attentionKind: 'approval' })).toBeUndefined()
    expect(quickCommandFor({ status: 'paused', attentionKind: 'clarification' })).toBeUndefined()
    expect(quickCommandFor({ status: 'failed' })).toBe('retry')
    expect(quickCommandFor({ status: 'paused', error: 'model failed' })).toBe('resume')
    expect(quickCommandFor({ status: 'completed', deliveryState: 'pending' })).toBeUndefined()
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
