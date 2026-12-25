import { describe, expect, it } from 'vitest'
import { canDeleteRun, claimRunNotification, clearRunNotificationLedger, conciseTaskLabel, groupRuns, nextActionFor, runCenterDisplayStatus, runCenterPollDelay, runCenterStateKey, runCenterTitle, sameRunCenterItems, shouldPollRunCenter, shouldNotifyRunTransition, workspaceDisplayLabels } from '../src/client/run-center-logic.js'
import { makeRun } from './helpers.js'
import { runCenterItem } from '../src/format.js'

describe('run center logic', () => {
  it('keeps active integrations out of attention and offers inspection after failure', () => {
    const busy = { status: 'completed', deliveryState: 'pending', integrationStatus: 'fixing', updatedAt: '2026-12-01' } as const
    const failed = { ...busy, integrationStatus: 'failed', attentionKind: 'recover' } as const
    const conflict = { ...failed, integrationStatus: 'conflict' } as const
    expect(groupRuns([busy, failed, conflict])).toEqual({ active: [busy], attention: [failed, conflict], history: [] })
    expect(runCenterDisplayStatus(busy)).toBe('integrating')
    expect(runCenterDisplayStatus(failed)).toBe('integrationFailed')
    expect(runCenterDisplayStatus(conflict)).toBe('integrationConflict')
    expect(nextActionFor(busy)).toBeUndefined()
    expect(nextActionFor(failed)).toBe('inspectBlock')
    expect(nextActionFor(conflict)).toBe('inspectBlock')
    expect(shouldNotifyRunTransition(busy, runCenterStateKey(conflict), 'granted', true)).toBe(false)
    expect(shouldNotifyRunTransition(conflict, runCenterStateKey(busy), 'granted', true)).toBe(true)
  })

  it('puts the highest risk first, longest wait first despite refreshes, and unrated last', () => {
    const runs = [
      { status: 'running', updatedAt: '2026-12-02' },
      { status: 'failed', updatedAt: '2026-12-01' },
      { status: 'paused', riskLevel: 'L2', updatedAt: '2026-12-02' },
      { status: 'waiting_approval', riskLevel: 'L4', updatedAt: '2026-12-04', attentionSince: '2026-12-01' },
      { status: 'completed', deliveryState: 'pending', riskLevel: 'L4', updatedAt: '2026-12-03' },
      { status: 'queued', updatedAt: '2026-12-01' },
      { status: 'cancelled', updatedAt: '2026-12-01' },
      { status: 'completed', deliveryState: 'applied', updatedAt: '2026-12-01' },
    ] as const
    expect(groupRuns(runs)).toEqual({
      attention: [runs[3], runs[4], runs[2], runs[1]],
      active: [runs[0], runs[5]], history: [runs[6], runs[7]],
    })
  })

  it('keeps workflow blockers and actions visible despite pending delivery', () => {
    const missing = { status: 'completed', deliveryState: 'pending', attentionKind: 'verify' } as const
    expect(runCenterDisplayStatus(missing)).toBe('needsVerification')
    expect(nextActionFor(missing)).toBe('inspectChecks')
    for (const [status, next] of [
      ['failed', 'inspectBlock'], ['waiting_approval', 'reviewApproval'], ['running', undefined], ['queued', undefined],
      ['cancelled', 'reviewChanges'], ['paused', 'inspectPause'],
    ] as const) {
      const run = { status, deliveryState: 'pending' } as const
      expect(runCenterDisplayStatus(run)).toBe(status)
      expect(nextActionFor(run)).toBe(next)
    }
    const fault = { status: 'paused', error: 'timed out', deliveryState: 'pending' } as const
    expect(runCenterDisplayStatus(fault)).toBe('pausedError')
    expect(nextActionFor(fault)).toBe('inspectBlock')
    expect(nextActionFor({ ...fault, attentionKind: 'clarification' })).toBe('clarify')
    expect(nextActionFor({ status: 'completed', deliveryState: 'pending' })).toBe('reviewDelivery')
    expect(runCenterDisplayStatus({ status: 'completed', deliveryState: 'applied' })).toBe('applied')
    expect(runCenterDisplayStatus({ status: 'completed', deliveryState: 'discarded' })).toBe('discarded')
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

  it('prefers structured titles and disambiguates workspaces without exposing full paths in the list', () => {
    const run = makeRun({ task: 'Raw task with a much longer description', identity: { requirementId: 'er-1', iterationId: '260100', title: 'Invoice display', baselineCandidates: [], warnings: [] } })
    expect(runCenterTitle(runCenterItem(run))).toBe('Invoice display')
    expect(runCenterTitle({ task: '  Raw\ntask  ' })).toBe('Raw task')
    const labels = workspaceDisplayLabels(['/one/team/app', '/two/team/app', '/two/team/app', '/other/docs', 'C:\\work\\app', 'C:\\work\\app'])
    expect(labels.get('/one/team/app')).toBe('one/team/app')
    expect(labels.get('/two/team/app')).toBe('two/team/app')
    expect(labels.get('/other/docs')).toBe('docs')
    expect(labels.get('C:\\work\\app')).toBe('work/app')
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

  it('routes incomplete list projections to inspection, not a write', () => {
    expect(nextActionFor({ status: 'paused', attentionKind: 'baseline', error: 'missing branch' })).toBe('reviewBaseline')
    expect(nextActionFor({ status: 'waiting_approval', attentionKind: 'approval' })).toBe('reviewApproval')
    expect(nextActionFor({ status: 'paused', attentionKind: 'clarification' })).toBe('clarify')
    expect(nextActionFor({ status: 'failed' })).toBe('inspectBlock')
    expect(nextActionFor({ status: 'paused', error: 'model failed' })).toBe('inspectBlock')
    expect(nextActionFor({ status: 'completed', deliveryState: 'pending' })).toBe('reviewDelivery')
  })

  it('surfaces clarification and delivery states instead of generic paused or completed labels', () => {
    expect(runCenterDisplayStatus({ status: 'paused', deliveryState: 'pending', attentionKind: 'baseline', error: 'missing branch' })).toBe('needsBaseline')
    expect(runCenterDisplayStatus({ status: 'paused', attentionKind: 'clarification' })).toBe('needsClarification')
    expect(runCenterDisplayStatus({ status: 'completed', deliveryState: 'pending' })).toBe('pending')
    expect(runCenterDisplayStatus({ status: 'paused', error: 'model failed' })).toBe('pausedError')
  })

  it('includes the attention kind in the notification transition key', () => {
    expect(runCenterStateKey({ status: 'paused' })).not.toBe(runCenterStateKey({ status: 'paused', attentionKind: 'clarification' }))
  })

  it('claims a transition once across the center and detail card', () => {
    clearRunNotificationLedger()
    const run = { id: 'run-1', status: 'waiting_approval' as const }
    const previous = runCenterStateKey({ status: 'running' })
    expect(claimRunNotification(run, previous, 'granted', true)).toBe(true)
    expect(claimRunNotification(run, previous, 'granted', true)).toBe(false)
    const failed = { ...run, status: 'failed' as const }
    expect(claimRunNotification(failed, runCenterStateKey(run), 'granted', true)).toBe(true)
    expect(claimRunNotification(failed, runCenterStateKey(run), 'granted', true)).toBe(false)
    clearRunNotificationLedger()
  })

  it('uses the same transition key for center items and full snapshots', () => {
    clearRunNotificationLedger()
    const snapshot = makeRun({ status: 'waiting_approval' })
    const center = { id: snapshot.id, status: snapshot.status, attentionKind: 'approval' as const }
    const previous = runCenterStateKey({ status: 'running' })
    expect(runCenterStateKey(center)).toBe(runCenterStateKey(snapshot))
    expect(claimRunNotification(center, previous, 'granted', true)).toBe(true)
    expect(claimRunNotification(snapshot, previous, 'granted', true)).toBe(false)
    clearRunNotificationLedger()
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

  it('keeps list identity stable only for equal projections', () => {
    const item = runCenterItem(makeRun())
    expect(sameRunCenterItems([item], [structuredClone(item)])).toBe(true)
    expect(sameRunCenterItems([item], [{ ...item, writeVersion: 2 }])).toBe(false)
    expect(sameRunCenterItems([item], [])).toBe(false)
  })
})
