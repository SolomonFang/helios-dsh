import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react'
import { buttonStyle } from './ui.js'
import { theme, tone } from './theme.js'

interface InlineConfirmationProps {
  label: string
  description: ReactNode
  confirmLabel: string
  dismissLabel: string
  kind: 'primary' | 'secondary' | 'danger'
  busy: boolean
  modal?: boolean
  confirmDisabled?: boolean
  confirmIcon?: ReactNode
  returnFocusRef?: RefObject<HTMLElement | null>
  fallbackFocusRef?: RefObject<HTMLElement | null>
  onConfirm: () => void
  onDismiss: () => void
}

export function InlineConfirmation({ label, description, confirmLabel, dismissLabel, kind, busy, modal = false, confirmDisabled, confirmIcon, returnFocusRef, fallbackFocusRef, onConfirm, onDismiss }: InlineConfirmationProps) {
  const descriptionId = useId()
  const dismissRef = useRef<HTMLButtonElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const restoringFocus = useRef(false)

  useEffect(() => {
    if (!modal || !containerRef.current) return
    const overlay = containerRef.current.parentElement
    const parent = overlay?.parentElement
    if (!overlay || !parent) return
    const hidden: Array<{ element: HTMLElement; inert: boolean; inertAttribute: string | null; ariaHidden: string | null }> = []
    for (const element of Array.from(parent.children)) {
      if (element === overlay || !(element instanceof HTMLElement)) continue
      hidden.push({ element, inert: element.inert, inertAttribute: element.getAttribute('inert'), ariaHidden: element.getAttribute('aria-hidden') })
      element.inert = true
      element.setAttribute('inert', '')
      element.setAttribute('aria-hidden', 'true')
    }
    const previousBodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const locks: Array<{ element: HTMLElement; overflowY: string }> = []
    let ancestor: HTMLElement | null = parent
    while (ancestor) {
      if (typeof getComputedStyle === 'function' && /(auto|scroll)/.test(getComputedStyle(ancestor).overflowY)) {
        locks.push({ element: ancestor, overflowY: ancestor.style.overflowY })
        ancestor.style.overflowY = 'hidden'
      }
      ancestor = ancestor.parentElement
    }
    return () => {
      for (const item of hidden) {
        item.element.inert = item.inert
        if (item.inertAttribute === null) item.element.removeAttribute('inert')
        else item.element.setAttribute('inert', item.inertAttribute)
        if (item.ariaHidden === null) item.element.removeAttribute('aria-hidden')
        else item.element.setAttribute('aria-hidden', item.ariaHidden)
      }
      for (const lock of locks) lock.element.style.overflowY = lock.overflowY
      document.body.style.overflow = previousBodyOverflow
    }
  }, [modal])

  useEffect(() => {
    triggerRef.current = returnFocusRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    dismissRef.current?.focus()
    return () => {
      restoringFocus.current = true
      const trigger = triggerRef.current
      // The trigger can be unmounted or disabled after the command starts.
      const target = trigger?.isConnected && !trigger.matches(':disabled')
        ? trigger
        : fallbackFocusRef?.current ?? document.querySelector<HTMLElement>('.helios-run-card')
      target?.focus()
    }
  }, [])

  useEffect(() => {
    if (!modal) return
    const keepFocus = (event: FocusEvent) => {
      if (!restoringFocus.current && containerRef.current && !containerRef.current.contains(event.target as Node)) dismissRef.current?.focus()
    }
    document.addEventListener('focusin', keepFocus)
    return () => document.removeEventListener('focusin', keepFocus)
  }, [modal])

  const dismiss = () => {
    onDismiss()
  }

  const content = <div
      ref={containerRef}
      className="helios-action-bar"
      role={modal ? 'dialog' : 'group'}
      aria-label={label}
      aria-modal={modal || undefined}
      aria-describedby={descriptionId}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          dismiss()
          return
        }
        if (!modal || event.key !== 'Tab') return
        const elements = [...containerRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])') ?? []]
          .filter(element => element.getAttribute('aria-hidden') !== 'true')
        const first = elements[0]
        const last = elements.at(-1)
        if (!first || !last) return
        if (event.shiftKey && (document.activeElement === first || !containerRef.current?.contains(document.activeElement))) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && (document.activeElement === last || !containerRef.current?.contains(document.activeElement))) {
          event.preventDefault()
          first.focus()
        }
      }}
      style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 12px', border: `1px solid ${tone(kind === 'danger' ? theme.error : theme.business, 20)}`, borderRadius: theme.radiusMedium, background: tone(kind === 'danger' ? theme.error : theme.business, 5), ...(modal ? { width: 'min(560px, calc(100vw - 32px))', maxHeight: '85dvh', overflowY: 'auto' } : {}) }}
    >
      <span id={descriptionId} style={{ flex: 1, minWidth: 200, fontSize: 12, lineHeight: 1.6, color: kind === 'danger' ? theme.error : theme.secondary }}>{description}</span>
      <button
        type="button"
        style={buttonStyle(kind, busy || !!confirmDisabled)}
        disabled={busy || confirmDisabled}
        onClick={onConfirm}
      >{confirmIcon}{confirmLabel}</button>
      <button ref={dismissRef} type="button" style={buttonStyle('secondary', busy)} disabled={busy} onClick={dismiss}>{dismissLabel}</button>
    </div>
  return modal ? <div className="helios-confirmation-backdrop" role="presentation" onClick={event => { if (event.target === event.currentTarget) dismiss() }} style={{ position: 'fixed', inset: 0, zIndex: 120, display: 'grid', placeItems: 'center', padding: 16, background: 'var(--dsw-alias-bg-mask-3)' }}>{content}</div> : content
}
