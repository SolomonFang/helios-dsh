import { baseStyles } from './styles/base.js'
import { settingsStyles } from './styles/settings.js'
import { runCardStyles } from './styles/run-card.js'
import { runCenterListStyles } from './styles/run-center-list.js'
import { runCenterDetailStyles } from './styles/run-center-detail.js'
import { deliveryStyles } from './styles/delivery.js'
import { sessionInputStyles } from './styles/session-inputs.js'

export const theme = {
  base: 'var(--dsw-alias-bg-base)',
  card: 'var(--dsw-alias-bg-layer-1)',
  raised: 'var(--dsw-alias-bg-layer-3)',
  inset: 'var(--dsw-alias-markdown-code-block)',
  input: 'var(--dsw-specific-input-major)',
  settingsCard: 'var(--dsw-alias-settings-card-fill)',
  settingsBorder: 'var(--dsw-alias-settings-card-stroke)',
  primary: 'var(--dsw-alias-label-primary)',
  primaryForeground: 'var(--dsw-alias-label-primary-foreground)',
  secondary: 'var(--dsw-alias-label-secondary)',
  tertiary: 'var(--helios-label-tertiary, var(--dsw-alias-label-tertiary))',
  caption: 'var(--dsw-alias-label-caption)',
  border: 'var(--dsw-alias-border-l2)',
  borderStrong: 'var(--dsw-alias-border-l3)',
  selected: 'var(--dsw-alias-interactive-bg-hover-solid)',
  hover: 'var(--dsw-alias-interactive-bg-hover)',
  button: 'var(--dsw-alias-button-primary-fill)',
  buttonHover: 'var(--dsw-alias-button-primary-hover)',
  business: 'var(--helios-business-text, var(--dsw-alias-state-business-primary))',
  success: 'var(--helios-success-text, var(--dsw-alias-state-success-primary))',
  warning: 'var(--helios-warning-text, var(--dsw-alias-state-warn-primary))',
  error: 'var(--helios-error-text, var(--dsw-alias-state-error-primary))',
  radiusSmall: 'var(--dsw-radius-sm)',
  radiusMedium: 'var(--dsw-radius-md)',
  radiusLarge: 'var(--dsw-radius-lg)',
  radiusXLarge: 'var(--dsw-radius-xl)',
} as const

export function tone(color: string, percentage: number): string {
  return `color-mix(in srgb, ${color} ${percentage}%, transparent)`
}

let injectedStyle: HTMLStyleElement | undefined

/**
 * Inject the shared control styles once and return a disposer.
 *
 * Bundle hot replacement re-evaluates this module; the disposer and the
 * `isConnected` check prevent duplicate style elements and let plugin unload
 * remove the styles it owns.
 */
export function ensureThemedControlStyles(): () => void {
  if (typeof document === 'undefined' || !document.head) return () => {}
  try {
    if (!injectedStyle?.isConnected) {
      // A hot-replaced module starts with an empty local state; reuse the style
      // element the previous module instance injected instead of stacking another.
      injectedStyle = document.querySelector<HTMLStyleElement>('style[data-helios-theme]') ?? undefined
    }
    if (!injectedStyle?.isConnected) {
      const style = document.createElement('style')
      style.dataset.heliosTheme = 'true'
      style.textContent = themedControlStyles
      document.head.appendChild(style)
      injectedStyle = style
    }
    const style = injectedStyle
    return () => {
      style?.remove()
      if (injectedStyle === style) injectedStyle = undefined
    }
  } catch {
    // 样式注入失败不应阻断插件功能
    return () => {}
  }
}

export const themedControlStyles = [
  baseStyles,
  settingsStyles,
  runCardStyles,
  runCenterListStyles,
  runCenterDetailStyles,
  deliveryStyles,
  sessionInputStyles,
].join('\n')
