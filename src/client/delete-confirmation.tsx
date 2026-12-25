import { useEffect, useRef, useState, type RefObject } from 'react'
import { deletionImpactSchema, type DeletionImpact } from '../cohort.js'
import { InlineConfirmation } from './confirmation.js'
import { actionLabel, type HeliosTranslate } from './copy.js'
import { runCenterTitle } from './run-center-logic.js'
import type { CenterItem, RunCenterDriver } from './run-center.js'
import { theme } from './theme.js'

/** Mounted for a single explicit request only. Neither a late read nor a
 * successful retry can submit the destructive command. */
export function DeleteConfirmation({ item, sessionId, trigger, fallbackFocusRef, load, onConfirm, onDismiss, t }: {
  item: CenterItem
  sessionId: string
  trigger: HTMLButtonElement
  fallbackFocusRef: RefObject<HTMLElement | null>
  load: RunCenterDriver['deletionImpact']
  onConfirm: (token: string) => void
  onDismiss: () => void
  t: HeliosTranslate
}) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<DeletionImpact | 'failed' | 'stale'>()
  const returnFocusRef = useRef(trigger)
  useEffect(() => {
    let current = true
    async function check() {
      try {
        const data = deletionImpactSchema.parse(await load?.(item.sessionId || sessionId, item.id))
        if (current) setResult(data.runId === item.id && data.sessionId === item.sessionId && data.updatedAt === item.updatedAt ? data : 'stale')
      } catch {
        if (current) setResult('failed')
      }
    }
    void check()
    return () => { current = false }
  }, [item, sessionId, attempt, load])
  const impact = typeof result === 'object' ? result : undefined
  return <InlineConfirmation key={attempt} returnFocusRef={returnFocusRef} fallbackFocusRef={fallbackFocusRef}
    label={t('center.confirm.deleteTitle')} confirmLabel={actionLabel(t, 'delete')} dismissLabel={t('card.cancel.dismiss')}
    kind="danger" modal busy={false} confirmDisabled={!impact} onDismiss={onDismiss} onConfirm={() => { if (impact) onConfirm(impact.token) }}
    description={<span style={{ display: 'grid', gap: 6, overflowWrap: 'anywhere' }}>
      <strong>{t('center.confirm.target', { task: runCenterTitle(item) })} <code>{item.id}</code></strong>
      <span>{t('center.confirm.delete')}</span>
      {result === 'failed' ? <span role="alert">{t('center.delete.failed')} <button type="button" className="helios-link-button" onClick={() => {
        setResult(undefined)
        setAttempt(n => n + 1)
      }}>{t('center.delete.retry')}</button></span>
        : result === 'stale' ? <span role="alert">{t('center.delete.stale')}</span>
          : <span role="status" style={{ color: theme.primary }}>{!impact ? t('center.delete.checking') : !impact.codes.length ? t('center.delete.none') : <>
            {t('center.delete.affected', { count: impact.codes.length })}
            <code tabIndex={0} style={{ display: 'block', maxHeight: '25dvh', overflowY: 'auto', whiteSpace: 'normal' }}>{impact.codes.join(t('card.listSeparator'))}</code>
          </>}</span>}
    </span>} />
}
