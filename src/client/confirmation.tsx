import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react'
import { buttonStyle } from './ui.js'
import { theme, tone } from './theme.js'

interface InlineConfirmationProps {
  label: string
  description: string
  confirmLabel: string
  dismissLabel: string
  kind: 'primary' | 'secondary' | 'danger'
  busy: boolean
  confirmIcon?: ReactNode
  returnFocusRef?: RefObject<HTMLElement | null>
  fallbackFocusRef?: RefObject<HTMLElement | null>
  onConfirm: () => void
  onDismiss: () => void
}

export function InlineConfirmation({ label, description, confirmLabel, dismissLabel, kind, busy, confirmIcon, returnFocusRef, fallbackFocusRef, onConfirm, onDismiss }: InlineConfirmationProps) {
  const descriptionId = useId()
  const dismissRef = useRef<HTMLButtonElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    triggerRef.current = returnFocusRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    dismissRef.current?.focus()
    return () => {
      const trigger = triggerRef.current
      // The trigger can be unmounted or disabled after the command starts.
      const target = trigger?.isConnected && !trigger.matches(':disabled')
        ? trigger
        : fallbackFocusRef?.current ?? document.querySelector<HTMLElement>('.helios-run-card')
      target?.focus()
    }
  }, [])

  const dismiss = () => {
    onDismiss()
  }

  return (
    <div
      className="helios-action-bar"
      role="group"
      aria-label={label}
      aria-describedby={descriptionId}
      onKeyDown={event => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }}
      style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 12px', border: `1px solid ${tone(kind === 'danger' ? theme.error : theme.business, 20)}`, borderRadius: theme.radiusMedium, background: tone(kind === 'danger' ? theme.error : theme.business, 5) }}
    >
      <span id={descriptionId} style={{ flex: 1, minWidth: 200, fontSize: 12, lineHeight: 1.6, color: kind === 'danger' ? theme.error : theme.secondary }}>{description}</span>
      <button
        type="button"
        style={buttonStyle(kind, busy)}
        disabled={busy}
        onClick={onConfirm}
      >{confirmIcon}{confirmLabel}</button>
      <button ref={dismissRef} type="button" style={buttonStyle('secondary', busy)} disabled={busy} onClick={dismiss}>{dismissLabel}</button>
    </div>
  )
}
