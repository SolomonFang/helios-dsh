import type { CSSProperties } from 'react'
import { theme, tone } from './theme.js'

/** Shared button look for the run card and the integration block. */
export function buttonStyle(kind: 'primary' | 'secondary' | 'danger', disabled = false): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    border: `1px solid ${kind === 'secondary' ? theme.borderStrong : kind === 'danger' ? tone(theme.error, 20) : 'transparent'}`,
    borderRadius: theme.radiusMedium,
    minHeight: 38,
    padding: '8px 14px',
    font: 'inherit',
    fontSize: 13,
    fontWeight: 600,
    whiteSpace: 'nowrap',
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.42 : 1,
    background: kind === 'primary' ? theme.button : kind === 'danger' ? tone(theme.error, 5) : theme.input,
    color: kind === 'primary' ? theme.primaryForeground : kind === 'danger' ? theme.error : theme.primary,
    boxShadow: kind === 'primary' && !disabled ? `0 3px 10px ${tone(theme.button, 16)}` : 'none',
  }
}

export const visuallyHidden: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  border: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
}
