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

export const themedControlStyles = `
.helios-themed {
  --helios-label-tertiary: color-mix(in srgb, var(--dsw-alias-label-tertiary) 76%, var(--dsw-alias-label-primary));
  --helios-business-text: color-mix(in srgb, var(--dsw-alias-state-business-primary) 85%, var(--dsw-alias-label-primary));
  --helios-warning-text: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 82%, var(--dsw-alias-label-primary));
  --helios-success-text: color-mix(in srgb, var(--dsw-alias-state-success-primary) 85%, var(--dsw-alias-label-primary));
  --helios-error-text: color-mix(in srgb, var(--dsw-alias-state-error-primary) 90%, var(--dsw-alias-label-primary));
}
/* 浅色主题：DSH 的状态色是给填充与描边用的高亮色，直接用作 11–13px 状态文字/链接时
   对比度不足。这里与浅色主题下近黑的 label-primary 深度混合，得到可读的强调色；
   深色主题沿用上面的配方。 */
body:not([data-ds-dark-theme]) .helios-themed {
  --helios-business-text: color-mix(in srgb, var(--dsw-alias-state-business-primary) 62%, var(--dsw-alias-label-primary));
  --helios-warning-text: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-label-primary));
  --helios-success-text: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-label-primary));
  --helios-error-text: color-mix(in srgb, var(--dsw-alias-state-error-primary) 82%, var(--dsw-alias-label-primary));
}
.helios-themed,
.helios-themed * {
  box-sizing: border-box;
  scrollbar-width: thin;
  scrollbar-color: var(--dsw-alias-border-l3) transparent;
}
.helios-themed button,
.helios-themed select,
.helios-themed textarea,
.helios-themed input {
  font-family: inherit;
}
.helios-themed button,
.helios-themed select,
.helios-themed textarea,
.helios-themed input,
.helios-themed summary {
  -webkit-tap-highlight-color: transparent;
}
.helios-themed button {
  transition: opacity .18s ease, background-color .18s ease, border-color .18s ease, color .18s ease, box-shadow .18s ease, transform .18s ease;
}
.helios-themed button:focus-visible,
.helios-themed select:focus-visible,
.helios-themed textarea:focus-visible,
.helios-themed input:focus-visible,
.helios-themed summary:focus-visible,
.helios-themed pre:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--helios-business-text, var(--dsw-alias-state-business-primary)));
  outline-offset: 3px;
}
.helios-themed button:disabled {
  cursor: default;
}
.helios-themed ::placeholder {
  color: var(--dsw-alias-label-caption);
}
.helios-card {
  position: relative;
  animation: helios-card-in .38s cubic-bezier(.2,.8,.2,1) both;
}
.helios-card::before {
  content: '';
  position: absolute;
  inset: 0 12% auto;
  height: 1px;
  background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 48%, transparent), transparent);
  pointer-events: none;
}
.helios-brand {
  position: relative;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-button-primary-fill) 45%, transparent);
  border-radius: 12px;
  background: linear-gradient(145deg, var(--dsw-alias-button-primary-fill), color-mix(in srgb, var(--dsw-alias-button-primary-fill) 72%, var(--helios-business-text, var(--dsw-alias-state-business-primary))));
  color: var(--dsw-alias-label-primary-foreground);
  box-shadow: 0 5px 16px color-mix(in srgb, var(--dsw-alias-button-primary-fill) 20%, transparent), inset 0 1px 0 color-mix(in srgb, white 24%, transparent);
  font-size: 15px;
  font-weight: 750;
  transition: transform .28s cubic-bezier(.2,.8,.2,1), box-shadow .28s ease;
}
.helios-eyebrow {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
  font-weight: 650;
  letter-spacing: .09em;
  line-height: 16px;
  text-transform: uppercase;
}
.helios-icon-label,
.helios-meta-item,
.helios-button-content {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.helios-status-badge {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
  animation: helios-status-in .32s cubic-bezier(.2,.8,.2,1) both;
}
.helios-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 12%, transparent);
}
.helios-status-badge[data-live='true'] .helios-status-dot {
  animation: helios-dot-pulse 2s ease-out infinite;
}
.helios-task {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 78%, transparent);
  border-radius: var(--dsw-radius-md);
  padding: 11px 13px;
  background: linear-gradient(120deg, color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 5%, transparent), transparent 72%);
}
.helios-link-button {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 0 !important;
  background: transparent !important;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary)) !important;
  padding: 5px 0 !important;
  min-height: 28px !important;
  font-size: 12px !important;
  font-weight: 600 !important;
  cursor: pointer;
}
.helios-chevron {
  flex-shrink: 0;
  transition: transform .2s ease;
}
.helios-details > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  width: fit-content;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  cursor: pointer;
  list-style: none;
  font-size: 12px;
  line-height: 22px;
}
.helios-details > summary::-webkit-details-marker {
  display: none;
}
.helios-details[open] > summary .helios-chevron {
  transform: rotate(90deg);
}
.helios-details[open] > .helios-details-body {
  animation: helios-content-in .24s ease both;
}
.helios-preflight,
.helios-approval-history {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 78%, transparent);
  border-radius: var(--dsw-radius-md);
  padding: 10px 12px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 76%, transparent);
}
.helios-preflight-body {
  display: grid;
  gap: 10px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.65;
}
.helios-preflight-body strong {
  display: block;
  margin-bottom: 2px;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.helios-path,
.helios-decision-feedback {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.helios-preflight-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-preflight-warnings {
  display: grid;
  gap: 4px;
  margin: 0;
  padding-left: 18px;
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-repository-list {
  display: grid;
  gap: 9px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.helios-repository-item {
  display: grid;
  gap: 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.55;
}
.helios-repository-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 5px 12px;
}
.helios-repository-heading strong {
  overflow-wrap: anywhere;
  font-size: 12px;
  font-weight: 600;
}
.helios-repository-heading span,
.helios-repository-meta {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
}
.helios-repository-warning {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-repository-execution-list {
  display: grid;
  gap: 8px;
  margin: 9px 0 0;
  padding: 0;
  list-style: none;
}
.helios-repository-execution {
  display: grid;
  gap: 5px;
  border-left: 2px solid var(--dsw-alias-border-l3);
  padding: 8px 10px;
  background: var(--dsw-alias-interactive-bg-hover);
  font-size: 12px;
  line-height: 1.6;
}
.helios-repository-execution[data-status='running'] {
  border-left-color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-repository-execution[data-status='completed'] {
  border-left-color: var(--helios-success-text, var(--dsw-alias-state-success-primary));
}
.helios-repository-execution[data-status='failed'] {
  border-left-color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-repository-execution-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.helios-repository-execution-heading strong {
  overflow-wrap: anywhere;
  font-weight: 600;
}
.helios-repository-execution-heading span {
  flex-shrink: 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-repository-execution-summary {
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
}
.helios-repository-execution-error {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  overflow-wrap: anywhere;
}
.helios-decision-list {
  display: grid;
  gap: 10px;
  margin: 10px 0 0;
  padding: 10px 0 0;
  border-top: 1px solid var(--dsw-alias-border-l2);
  list-style: none;
}
.helios-decision-item {
  display: grid;
  gap: 4px;
  font-size: 12px;
  line-height: 1.6;
}
.helios-decision-heading {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 12px;
}
.helios-decision-heading strong {
  font-weight: 600;
}
.helios-decision-heading span,
.helios-decision-meta {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-decision-feedback {
  border-left: 2px solid var(--dsw-alias-border-l2);
  padding-left: 9px;
  color: var(--dsw-alias-label-secondary);
}
.helios-delivery-summary {
  display: grid;
  gap: 10px;
  border: 1px solid color-mix(in srgb, var(--helios-success-text, var(--dsw-alias-state-success-primary)) 25%, transparent);
  border-radius: var(--dsw-radius-lg);
  padding: 14px;
  background: linear-gradient(125deg, color-mix(in srgb, var(--helios-success-text, var(--dsw-alias-state-success-primary)) 7%, transparent), transparent 70%);
}
.helios-delivery-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.helios-delivery-heading h3 {
  margin: 1px 0 0;
  font-size: 15px;
  line-height: 22px;
  font-weight: 650;
}
.helios-delivery-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-delivery-summary > pre {
  max-height: 360px;
  overflow: auto;
  margin: 0;
  border-radius: var(--dsw-radius-md);
  padding: 12px;
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
  line-height: 1.65;
}
.helios-copy-error {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  font-size: 12px;
}
.helios-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  flex-wrap: wrap;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 12px;
  line-height: 20px;
}
.helios-meta-item {
  min-width: 0;
}
.helios-mobile-stage {
  display: none;
}
.helios-stage-list {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(94px, 1fr);
  overflow-x: auto;
  padding: 5px 2px 7px;
  scroll-snap-type: x proximity;
}
.helios-stage {
  position: relative;
  display: grid;
  justify-items: center;
  align-content: start;
  gap: 3px;
  min-height: 91px;
  border: 1px solid transparent !important;
  border-radius: var(--dsw-radius-md) !important;
  background: transparent !important;
  color: var(--dsw-alias-label-secondary) !important;
  padding: 0 7px 8px !important;
  cursor: pointer;
  scroll-snap-align: start;
}
.helios-stage[data-selected='true'] {
  border-color: var(--dsw-alias-border-l2) !important;
  background: var(--dsw-alias-interactive-bg-hover) !important;
  color: var(--dsw-alias-label-primary) !important;
  box-shadow: 0 3px 10px color-mix(in srgb, black 5%, transparent);
}
.helios-stage-node-wrap {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 39px;
  margin-bottom: 2px;
}
.helios-stage:not(:last-child) .helios-stage-node-wrap::after {
  content: '';
  position: absolute;
  z-index: 0;
  top: 50%;
  left: calc(50% + 17px);
  width: calc(100% - 34px);
  height: 1px;
  background: var(--helios-connector, var(--dsw-alias-border-l2));
  transition: background-color .3s ease;
}
.helios-stage-node {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 27px;
  height: 27px;
  border: 1px solid currentColor;
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-1);
  font-size: 11px;
  font-weight: 650;
  line-height: 1;
  animation: helios-stage-in .3s cubic-bezier(.2,.8,.2,1) both;
  transition: color .25s ease, background-color .25s ease, box-shadow .25s ease;
}
.helios-stage[data-live='true'] .helios-stage-node::before {
  content: '';
  position: absolute;
  inset: -1px;
  border: 1px solid currentColor;
  border-radius: inherit;
  animation: helios-ring-pulse 2.2s ease-out infinite;
}
.helios-stage-label {
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
}
.helios-stage-status {
  max-width: 100%;
  overflow: hidden;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.helios-output {
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: inset 0 1px 0 color-mix(in srgb, white 3%, transparent);
}
.helios-output-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-interactive-bg-hover);
}
.helios-output-body {
  padding: 13px 14px;
  animation: helios-content-in .25s ease both;
}
.helios-finding-list {
  display: grid;
  gap: 7px;
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
}
.helios-finding {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  gap: 8px;
  align-items: start;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-interactive-bg-hover);
  line-height: 1.55;
  animation: helios-list-in .32s cubic-bezier(.2,.8,.2,1) both;
}
.helios-severity {
  border-radius: 6px;
  padding: 2px 5px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  text-align: center;
  font-size: 11px;
  font-weight: 600;
}
.helios-severity[data-severity='critical'],
.helios-severity[data-severity='high'] {
  background: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 10%, transparent);
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-severity[data-severity='medium'] {
  background: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 10%, transparent);
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-severity[data-severity='low'] {
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 9%, transparent);
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-finding-content {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.helios-finding-content code {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  overflow-wrap: anywhere;
  font-size: 11px;
}
.helios-evidence {
  margin-top: 10px;
}
.helios-check-list {
  display: grid;
  gap: 8px;
  margin: 9px 0 0;
  padding: 0;
  list-style: none;
}
.helios-check-item {
  display: grid;
  gap: 5px;
  border-left: 2px solid var(--dsw-alias-border-l3);
  padding: 7px 10px;
  background: var(--dsw-alias-interactive-bg-hover);
}
.helios-check-item[data-status='passed'] {
  border-left-color: var(--helios-success-text, var(--dsw-alias-state-success-primary));
}
.helios-check-item[data-status='failed'] {
  border-left-color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-check-item[data-status='warning'] {
  border-left-color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-check-heading {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}
.helios-check-heading strong {
  font-weight: 600;
}
.helios-check-heading span {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-check-item code {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  overflow-wrap: anywhere;
  font-size: 11px;
}
.helios-check-item pre {
  max-height: 180px;
  overflow: auto;
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 11px;
  line-height: 1.55;
}
.helios-criteria-list {
  display: grid;
  gap: 9px;
  margin-top: 9px;
}
.helios-criterion {
  display: grid;
  gap: 6px;
  border-left: 2px solid var(--dsw-alias-border-l3);
  padding: 8px 10px;
  background: var(--dsw-alias-interactive-bg-hover);
}
.helios-criterion[data-status='met'] {
  border-left-color: var(--helios-success-text, var(--dsw-alias-state-success-primary));
}
.helios-criterion[data-status='unmet'] {
  border-left-color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-criterion-heading {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 8px;
  align-items: start;
  font-size: 12px;
}
.helios-criterion-heading strong {
  font-weight: 500;
}
.helios-criterion-heading span {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-criterion ul {
  display: grid;
  gap: 4px;
  margin: 0;
  padding-left: 16px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-criterion li span {
  margin-right: 5px;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-criterion li code {
  margin-right: 5px;
  overflow-wrap: anywhere;
}
.helios-notice {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  border: 1px solid currentColor;
  border-radius: var(--dsw-radius-md);
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.6;
  animation: helios-content-in .25s ease both;
}
.helios-feedback {
  display: grid;
  gap: 7px;
  padding-top: 2px;
}
.helios-action-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 2px;
  /* Keep the approval controls reachable while the artifact and evidence scroll. */
  position: sticky;
  z-index: 3;
  bottom: 0;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 94%, transparent);
  backdrop-filter: blur(10px);
}
.helios-spinner {
  width: 12px;
  height: 12px;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: helios-spin .7s linear infinite;
}
.helios-settings-hero {
  position: relative;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 20%, var(--dsw-alias-settings-card-stroke));
  border-radius: var(--dsw-radius-xl);
  padding: 20px;
  background:
    radial-gradient(circle at 90% 0%, color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 17%, transparent), transparent 45%),
    linear-gradient(135deg, color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 8%, var(--dsw-alias-settings-card-fill)), var(--dsw-alias-settings-card-fill) 65%);
  box-shadow: 0 8px 30px color-mix(in srgb, black 5%, transparent);
  animation: helios-card-in .38s cubic-bezier(.2,.8,.2,1) both;
}
.helios-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-markdown-code-block);
}
.helios-tab {
  min-height: 37px;
  border: 0 !important;
  border-radius: calc(var(--dsw-radius-md) - 3px) !important;
  background: transparent !important;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary)) !important;
  cursor: pointer;
  font-size: 13px;
}
.helios-tab[aria-selected='true'] {
  background: var(--dsw-alias-bg-layer-3) !important;
  color: var(--dsw-alias-label-primary) !important;
  box-shadow: 0 2px 8px color-mix(in srgb, black 8%, transparent);
  font-weight: 600;
}
.helios-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-height: 38px;
  padding: 8px 11px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 72%, transparent);
  cursor: pointer;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 550;
}
.helios-switch input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.helios-switch-track {
  position: relative;
  width: 32px;
  height: 18px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3);
  transition: background-color .2s ease;
}
.helios-switch-track::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--dsw-alias-switch-thumb);
  box-shadow: 0 1px 3px color-mix(in srgb, black 22%, transparent), 0 0 0 1px var(--dsw-alias-border-l3);
  transition: transform .22s cubic-bezier(.2,.8,.2,1), background-color .2s ease;
}
.helios-switch input:checked + .helios-switch-track {
  background: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-switch input:checked + .helios-switch-track::after {
  transform: translateX(14px);
  background: var(--dsw-alias-label-primary-foreground);
}
.helios-switch input:focus-visible + .helios-switch-track {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--helios-business-text, var(--dsw-alias-state-business-primary)));
  outline-offset: 3px;
}
.helios-switch:has(input:disabled) {
  cursor: default;
  opacity: .6;
}
.helios-mode-options {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.helios-mode-option {
  position: relative;
  display: grid;
  align-content: start;
  gap: 4px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  padding: 10px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 12px;
  line-height: 1.55;
  cursor: pointer;
  transition: border-color .18s ease, background-color .18s ease, box-shadow .18s ease;
}
.helios-mode-option input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}
.helios-mode-option:has(input:focus-visible) {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--helios-business-text, var(--dsw-alias-state-business-primary)));
  outline-offset: 3px;
}
.helios-mode-option:has(input:disabled) {
  cursor: default;
  opacity: .6;
}
.helios-mode-option strong {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
}
.helios-mode-option[data-selected='true'] {
  border-color: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 35%, transparent);
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 6%, transparent);
}
.helios-mode-option[data-selected='true'] strong {
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-workflow-list {
  display: grid;
  gap: 9px;
}
.helios-workflow-item {
  animation: helios-content-in .3s ease both;
  transition: border-color .2s ease, box-shadow .2s ease, opacity .2s ease, transform .2s ease;
}
.helios-agent-details {
  overflow: hidden;
  transition: border-color .2s ease, box-shadow .2s ease;
  animation: helios-list-in .34s cubic-bezier(.2,.8,.2,1) both;
}
.helios-agent-details > summary {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  list-style: none;
  cursor: pointer;
}
.helios-agent-details > summary::-webkit-details-marker {
  display: none;
}
.helios-agent-details[open] > summary .helios-agent-chevron {
  transform: rotate(90deg);
}
.helios-agent-chevron {
  flex-shrink: 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  transition: transform .2s ease;
}
.helios-agent-editor {
  padding-top: 12px;
  animation: helios-content-in .24s ease both;
}
.helios-save-bar {
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
}
.helios-run-card {
  isolation: isolate;
  overflow: clip;
}
.helios-run-card::after {
  content: '';
  position: absolute;
  z-index: -1;
  top: -110px;
  right: -80px;
  width: 280px;
  height: 230px;
  border-radius: 50%;
  background: radial-gradient(circle, color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 10%, transparent), transparent 68%);
  opacity: 0;
  pointer-events: none;
  transition: opacity .5s ease;
}
.helios-run-card[data-running='true']::after {
  opacity: 1;
  animation: helios-ambient 6s ease-in-out infinite alternate;
}
.helios-card:hover .helios-brand,
.helios-settings-hero:hover .helios-brand {
  transform: translateY(-2px) rotate(-3deg);
  box-shadow: 0 8px 22px color-mix(in srgb, var(--dsw-alias-button-primary-fill) 25%, transparent), inset 0 1px 0 color-mix(in srgb, white 24%, transparent);
}
.helios-status-badge::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(105deg, transparent 25%, color-mix(in srgb, currentColor 10%, transparent) 50%, transparent 75%);
  transform: translateX(-110%);
  pointer-events: none;
}
.helios-status-badge[data-live='true']::after {
  animation: helios-shimmer 3.2s ease-in-out infinite;
}
.helios-stage[data-live='true']:not(:last-child) .helios-stage-node-wrap::after {
  background: linear-gradient(90deg, var(--helios-business-text, var(--dsw-alias-state-business-primary)), var(--dsw-alias-border-l2), var(--helios-business-text, var(--dsw-alias-state-business-primary)));
  background-size: 200% 100%;
  animation: helios-connector-flow 2.4s linear infinite;
}
.helios-expand-content {
  animation: helios-content-in .28s ease both;
}
.helios-generating {
  animation: helios-generating 1.8s ease-in-out infinite;
}
.helios-tab-panel {
  animation: helios-panel-in .3s cubic-bezier(.2,.8,.2,1) both;
}
.helios-button-content svg,
.helios-action-bar button svg,
.helios-link-button svg {
  transition: transform .2s cubic-bezier(.2,.8,.2,1);
}
.helios-run-center-header {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--dsw-alias-border-l2) !important;
  border-radius: var(--dsw-radius-md) !important;
  padding: 5px 9px !important;
  background: var(--dsw-alias-bg-layer-1) !important;
  color: var(--dsw-alias-label-secondary) !important;
  font-size: 11px !important;
}
.helios-run-center-header span {
  border-radius: 999px;
  padding: 0 6px;
  background: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
  color: var(--dsw-alias-label-primary-foreground);
  font-size: 10px;
}
.helios-run-center {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 16px;
  height: 100%;
  overflow: auto;
  padding: 24px;
  color: var(--dsw-alias-label-primary);
}
.helios-run-center > *,
.helios-run-center-list,
.helios-run-center-item-main {
  min-width: 0;
}
.helios-run-center-content {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 16px;
  min-width: 0;
}
.helios-run-center-hero {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
}
.helios-run-center-hero h2 {
  margin: 2px 0 5px;
  font-size: 22px;
  line-height: 30px;
  font-weight: 650;
}
.helios-run-center-hero p {
  margin: 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 12px;
}
.helios-run-center-hero-actions,
.helios-run-center-item-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}
.helios-run-center-hero-actions button,
.helios-run-center-item-actions button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  padding: 5px 10px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.helios-run-center-item-actions button.helios-primary-action {
  border-color: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 30%, transparent);
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.helios-run-center-item-actions button.helios-danger-action {
  border-color: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 24%, transparent);
  background: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 6%, transparent);
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-run-center-filters {
  display: grid;
  grid-template-columns: auto repeat(4, minmax(120px, 1fr));
  gap: 8px;
}
.helios-run-center-filters button,
.helios-run-center-filters select {
  min-height: 36px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  padding: 7px 10px;
  background: var(--dsw-specific-input-major);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
}
.helios-run-center-filters button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
}
.helios-run-center-filters button[data-active='true'] {
  border-color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-run-center-empty {
  display: grid;
  justify-items: center;
  gap: 8px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  padding: 40px 20px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 12px;
}
.helios-run-center-empty strong {
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
}
.helios-run-center-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}
.helios-run-center-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  padding: 14px 16px;
  background: var(--dsw-alias-bg-layer-1);
}
.helios-run-center-item[data-attention='true'] {
  border-left: 3px solid var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-run-center-item-main {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 7px;
  min-width: 0;
}
.helios-run-center-item-title {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 4px 12px;
}
.helios-run-center-item-title strong {
  display: -webkit-box;
  min-width: 0;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: 13px;
  line-height: 1.55;
  font-weight: 600;
}
.helios-run-center-item-title span {
  flex-shrink: 0;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
  font-size: 12px;
}
.helios-run-center-item-title span[data-status='pausedError'],
.helios-run-center-item-title span[data-status='failed'] {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-run-center-item-title span[data-status='waiting_approval'],
.helios-run-center-item-title span[data-status='needsClarification'],
.helios-run-center-item-title span[data-status='pending'] {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-run-center-item-title span[data-status='completed'] {
  color: var(--helios-success-text, var(--dsw-alias-state-success-primary));
}
.helios-run-center-item-title span[data-status='cancelled'],
.helios-run-center-item-title span[data-status='paused'] {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
}
.helios-run-center-item-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-run-center-item-meta span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.helios-run-center-item-summary {
  display: -webkit-box;
  overflow: hidden;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.6;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.helios-run-center-item-error {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  font-size: 11px;
}
.helios-run-center-item-actions {
  flex-shrink: 0;
  justify-content: flex-end;
}
.helios-run-center-detail-backdrop {
  position: fixed;
  z-index: 100;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: color-mix(in srgb, black 45%, transparent);
}
.helios-run-center-detail {
  position: relative;
  width: min(920px, 100%);
  max-height: 90vh;
  overflow: auto;
  overscroll-behavior: contain;
  outline: none;
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-bg-base);
  box-shadow: 0 24px 80px color-mix(in srgb, black 30%, transparent);
}
.helios-run-center-detail-close {
  position: sticky;
  z-index: 5;
  top: 12px;
  float: right;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  margin: 12px 12px -42px 0;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
@media (max-width: 760px) {
  .helios-run-center {
    padding: 14px;
  }
  .helios-run-center-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .helios-run-center-filters button {
    grid-column: 1 / -1;
  }
  .helios-run-center-item {
    align-items: stretch;
    flex-direction: column;
  }
  .helios-run-center-item-title span {
    flex-shrink: 1;
  }
  .helios-run-center-item-actions {
    justify-content: flex-start;
    max-width: 100%;
  }
  .helios-run-center-item-actions button,
  .helios-run-center-filters button,
  .helios-run-center-filters select,
  .helios-run-center-header {
    min-height: 44px;
  }
  .helios-run-center-detail-close {
    width: 44px;
    height: 44px;
    margin-bottom: -56px;
  }
  .helios-run-center-detail .helios-run-header-actions {
    margin-right: 50px;
  }
  .helios-run-center-detail-backdrop {
    padding: 0;
  }
  .helios-run-center-detail {
    max-height: 100vh;
    max-height: 100dvh;
    border-radius: 0;
  }
}
.helios-run-center {
  gap: 18px;
  padding: 28px;
  background:
    radial-gradient(ellipse at 8% -10%, color-mix(in srgb, var(--dsw-alias-state-business-primary) 7%, transparent), transparent 42%),
    var(--dsw-alias-bg-base);
}
.helios-run-center-content {
  gap: 18px;
}
.helios-run-center-hero {
  align-items: center;
  gap: 20px;
}
.helios-run-center-hero-copy {
  min-width: 260px;
}
.helios-run-center-hero h2 {
  margin: 3px 0 6px;
  font-size: 26px;
  line-height: 34px;
  font-weight: 680;
  letter-spacing: -.025em;
}
.helios-run-center-hero p {
  max-width: 640px;
  font-size: 13px;
  line-height: 20px;
}
.helios-run-center-hero-actions {
  justify-content: flex-end;
  gap: 8px;
}
.helios-run-center-hero-actions button {
  min-height: 34px;
  border-radius: var(--dsw-radius-md);
  padding: 6px 12px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent);
}
.helios-run-center-hero-actions button.helios-run-center-back {
  border-color: color-mix(in srgb, var(--dsw-alias-button-primary-fill) 36%, transparent);
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
  box-shadow: 0 3px 12px color-mix(in srgb, var(--dsw-alias-button-primary-fill) 16%, transparent);
}
.helios-run-center-back svg {
  transform: rotate(180deg);
}
.helios-run-center-overview {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 20px;
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 72%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 72%, transparent);
  padding: 11px 0;
}
.helios-run-center-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 20px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
}
.helios-run-center-metrics span {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.helios-run-center-metrics span[data-kind]::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-run-center-metrics span[data-kind='attention'] {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-run-center-metrics span[data-kind='attention']::before {
  background: currentColor;
}
.helios-run-center-drag-hint {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-run-center-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.helios-run-center-filters select {
  flex: 1 1 160px;
  max-width: 280px;
  min-width: 140px;
  border-radius: var(--dsw-radius-md);
  background: color-mix(in srgb, var(--dsw-specific-input-major) 86%, transparent);
}
.helios-run-center-filters button {
  flex-shrink: 0;
  border-radius: var(--dsw-radius-md);
  background: color-mix(in srgb, var(--dsw-specific-input-major) 86%, transparent);
}
.helios-run-center-filters button[data-active='true'] {
  background: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 8%, transparent);
}
.helios-run-center-filters .helios-run-center-clear-filters {
  border-color: transparent;
  background: transparent;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
}
.helios-run-center-move-feedback {
  border-color: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 20%, transparent);
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 6%, transparent);
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-run-center-loading {
  margin: 0;
  padding: 24px 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  text-align: center;
  font-size: 12px;
}
.helios-run-center-board {
  display: grid;
  grid-template-columns: repeat(6, minmax(248px, 1fr));
  align-items: start;
  gap: 14px;
  min-width: 0;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  padding: 2px 2px 18px;
  scroll-padding: 2px;
  scroll-snap-type: x proximity;
}
.helios-run-center-column {
  --helios-column-accent: #8b95a7;
  min-width: 0;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 82%, transparent);
  border-top: 2px solid var(--helios-column-accent);
  border-radius: 12px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 62%, transparent);
  box-shadow: 0 1px 2px color-mix(in srgb, black 4%, transparent);
  scroll-snap-align: start;
  transition: border-color .18s ease, background-color .18s ease, box-shadow .18s ease;
}
.helios-run-center-column[data-column='analysis'] { --helios-column-accent: #6c9eff; }
.helios-run-center-column[data-column='design'] { --helios-column-accent: #aa91e8; }
.helios-run-center-column[data-column='coding'] { --helios-column-accent: #d9a45f; }
.helios-run-center-column[data-column='review'] { --helios-column-accent: #4eb5a6; }
.helios-run-center-column[data-column='done'] { --helios-column-accent: #62b983; }
.helios-run-center-column[data-column='cancelled'] { --helios-column-accent: #8992a1; }
.helios-run-center-column[data-drop-target='true'] {
  border-color: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 46%, transparent);
  background: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 4%, var(--dsw-alias-bg-layer-1));
}
.helios-run-center-column[data-drop-target='true'][data-drop-allowed='true'] {
  border-color: var(--helios-column-accent);
  background: color-mix(in srgb, var(--helios-column-accent) 7%, var(--dsw-alias-bg-layer-1));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--helios-column-accent) 10%, transparent), 0 10px 28px color-mix(in srgb, black 10%, transparent);
}
.helios-run-center-column-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 14px 12px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--helios-column-accent) 6%, transparent), transparent);
}
.helios-run-center-column-header > div {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 9px;
}
.helios-run-center-column-header h3 {
  overflow: hidden;
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  font-weight: 680;
  letter-spacing: -.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.helios-run-center-column-dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--helios-column-accent);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--helios-column-accent) 11%, transparent);
}
.helios-run-center-column-count {
  display: grid;
  place-items: center;
  min-width: 24px;
  height: 22px;
  border-radius: 7px;
  padding: 0 7px;
  background: color-mix(in srgb, var(--helios-column-accent) 10%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  font-weight: 650;
}
.helios-run-center-column-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 10px;
  min-height: 180px;
  padding: 2px 10px 10px;
}
.helios-run-center-card {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 92%, transparent);
  border-radius: 10px;
  padding: 13px;
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: 0 2px 5px color-mix(in srgb, black 5%, transparent), inset 0 1px 0 color-mix(in srgb, white 3%, transparent);
  animation: helios-list-in .26s cubic-bezier(.2,.8,.2,1) both;
  transition: border-color .18s ease, box-shadow .18s ease, transform .18s ease, opacity .18s ease;
}
.helios-run-center-card[draggable='true'] {
  cursor: grab;
}
.helios-run-center-card[draggable='true']:active {
  cursor: grabbing;
}
.helios-run-center-card[data-attention='true'] {
  border-color: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 40%, var(--dsw-alias-border-l2));
}
.helios-run-center-card[data-attention='true']::before {
  content: '';
  position: absolute;
  inset: 12px auto 12px -1px;
  width: 2px;
  border-radius: 2px;
  background: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-run-center-card[data-dragging='true'] {
  opacity: .42;
  transform: scale(.98);
}
.helios-run-center-card-topline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 20px;
}
.helios-run-center-card-status {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
  font-size: 11px;
  line-height: 18px;
  font-weight: 620;
}
.helios-run-center-card-status > span {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 10%, transparent);
}
.helios-run-center-card-status[data-status='failed'],
.helios-run-center-card-status[data-status='pausedError'] {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-run-center-card-status[data-status='waiting_approval'],
.helios-run-center-card-status[data-status='needsClarification'],
.helios-run-center-card-status[data-status='pending'] {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-run-center-card-status[data-status='completed'] {
  color: var(--helios-success-text, var(--dsw-alias-state-success-primary));
}
.helios-run-center-card-status[data-status='cancelled'],
.helios-run-center-card-status[data-status='paused'],
.helios-run-center-card-status[data-status='queued'] {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
}
.helios-run-center-card-grip {
  display: grid;
  place-items: center;
  width: 22px;
  height: 20px;
  margin: -2px -4px -2px 0;
  color: var(--dsw-alias-label-caption);
}
.helios-run-center-card-title {
  display: -webkit-box;
  overflow: hidden;
  min-width: 0;
  border: 0 !important;
  border-radius: 3px !important;
  padding: 0 !important;
  background: transparent !important;
  color: var(--dsw-alias-label-primary) !important;
  text-align: left;
  cursor: pointer;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}
.helios-run-center-card-title strong {
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.55;
  font-weight: 640;
}
.helios-run-center-card-context {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 12px;
  margin-top: -5px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-run-center-card-context span + span::before {
  content: '·';
  margin-right: 12px;
  color: var(--dsw-alias-border-l3);
}
.helios-run-center-card-summary,
.helios-run-center-card-error {
  display: -webkit-box;
  overflow: hidden;
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
  font-size: 11px;
  line-height: 1.65;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.helios-run-center-card-error {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-run-center-card-workspace {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 10px;
}
.helios-run-center-card-workspace svg {
  flex-shrink: 0;
}
.helios-run-center-card-workspace span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.helios-run-center-card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 70%, transparent);
  padding-top: 9px;
  color: var(--dsw-alias-label-caption);
  font-size: 10px;
  line-height: 16px;
}
.helios-run-center-card-meta time {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.helios-run-center-card-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.helios-run-center-card-actions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 29px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 7px;
  padding: 4px 8px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-3) 65%, transparent);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 10px;
  font-weight: 580;
  cursor: pointer;
}
.helios-run-center-card-actions button:disabled {
  opacity: .42;
  cursor: not-allowed;
}
.helios-run-center-card-actions button.helios-primary-action {
  border-color: color-mix(in srgb, var(--dsw-alias-button-primary-fill) 28%, transparent);
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.helios-run-center-card-actions button.helios-danger-action {
  border-color: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 24%, transparent);
  background: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 5%, transparent);
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-run-center-card-actions .helios-run-center-card-open {
  margin-left: auto;
  border-color: transparent;
  background: transparent;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-run-center-card-open svg {
  transition: transform .18s ease;
}
.helios-run-center-column-empty {
  display: grid;
  place-items: center;
  min-height: 112px;
  border: 1px dashed color-mix(in srgb, var(--dsw-alias-border-l3) 70%, transparent);
  border-radius: 9px;
  color: var(--dsw-alias-label-caption);
  font-size: 11px;
  transition: border-color .18s ease, color .18s ease;
}
.helios-run-center-column[data-drop-target='true'][data-drop-allowed='true'] .helios-run-center-column-empty {
  border-color: var(--helios-column-accent);
  color: var(--dsw-alias-label-secondary);
}
@media (hover: hover) {
  .helios-run-center-card:hover {
    border-color: color-mix(in srgb, var(--dsw-alias-border-l3) 88%, transparent);
    box-shadow: 0 8px 22px color-mix(in srgb, black 10%, transparent);
    transform: translateY(-2px);
  }
  .helios-run-center-card[data-dragging='true']:hover {
    transform: scale(.98);
  }
  .helios-run-center-card-open:hover svg {
    transform: translateX(2px);
  }
  .helios-run-center-hero-actions button:hover:not(:disabled),
  .helios-run-center-filters button:hover:not(:disabled) {
    border-color: var(--dsw-alias-border-l3);
    color: var(--dsw-alias-label-primary);
  }
  .helios-run-center-hero-actions button.helios-run-center-back:hover:not(:disabled) {
    background: var(--dsw-alias-button-primary-hover);
    color: var(--dsw-alias-label-primary-foreground);
    transform: translateY(-1px);
  }
}
@media (hover: none) {
  .helios-run-center-drag-hint {
    display: none;
  }
}
@media (max-width: 900px) {
  .helios-run-center-hero {
    align-items: flex-start;
  }
  .helios-run-center-hero-actions {
    justify-content: flex-start;
  }
}
@media (max-width: 760px) {
  .helios-run-center {
    gap: 14px;
    padding: 18px 14px;
  }
  .helios-run-center-content {
    gap: 14px;
  }
  .helios-run-center-hero h2 {
    font-size: 23px;
    line-height: 30px;
  }
  .helios-run-center-overview {
    align-items: flex-start;
  }
  .helios-run-center-filters {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .helios-run-center-filters select {
    width: 100%;
    max-width: none;
    min-width: 0;
  }
  .helios-run-center-filters button {
    grid-column: auto;
    min-width: 0;
  }
  .helios-run-center-board {
    grid-template-columns: repeat(6, minmax(276px, 78vw));
    gap: 12px;
  }
  .helios-run-center-card-actions button {
    min-height: 38px;
    padding: 7px 10px;
    font-size: 11px;
  }
}
@media (hover: hover) {
  .helios-action-bar button:hover:not(:disabled) {
    transform: translateY(-2px);
    box-shadow: 0 5px 14px color-mix(in srgb, black 9%, transparent);
  }
  .helios-action-bar button:hover:not(:disabled) svg {
    transform: scale(1.12) rotate(-4deg);
  }
  .helios-link-button:hover:not(:disabled) svg:last-child {
    transform: translateX(2px);
  }
  .helios-workflow-item:hover > span:first-child {
    transform: translateY(-1px) scale(1.06);
  }
}
.helios-workflow-item > span:first-child {
  transition: transform .22s cubic-bezier(.2,.8,.2,1), background-color .2s ease;
}
@keyframes helios-card-in {
  from { opacity: 0; transform: translateY(7px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes helios-panel-in {
  from { opacity: 0; transform: translateX(5px); }
  to { opacity: 1; transform: translateX(0); }
}
@keyframes helios-list-in {
  from { opacity: 0; transform: translateY(6px) scale(.99); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes helios-ambient {
  0% { transform: translate3d(0, 0, 0) scale(.92); opacity: .55; }
  100% { transform: translate3d(-28px, 18px, 0) scale(1.12); opacity: 1; }
}
@keyframes helios-shimmer {
  0%, 30% { transform: translateX(-110%); }
  70%, 100% { transform: translateX(110%); }
}
@keyframes helios-connector-flow {
  to { background-position: -200% 0; }
}
@keyframes helios-generating {
  0%, 100% { opacity: .5; transform: scale(.92) rotate(0); }
  50% { opacity: 1; transform: scale(1.12) rotate(8deg); }
}
@keyframes helios-content-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes helios-status-in {
  0% { opacity: .25; transform: translateY(-3px) scale(.96); }
  100% { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes helios-stage-in {
  0% { opacity: .35; transform: scale(.72); }
  70% { transform: scale(1.08); }
  100% { opacity: 1; transform: scale(1); }
}
@keyframes helios-dot-pulse {
  0%, 100% { box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 12%, transparent); }
  50% { box-shadow: 0 0 0 5px color-mix(in srgb, currentColor 5%, transparent); }
}
@keyframes helios-ring-pulse {
  0% { opacity: .5; transform: scale(1); }
  75%, 100% { opacity: 0; transform: scale(1.55); }
}
@keyframes helios-spin {
  to { transform: rotate(360deg); }
}
@media (hover: hover) {
  .helios-themed button:hover:not(:disabled) {
    opacity: .88;
  }
  .helios-themed summary:hover {
    color: var(--dsw-alias-label-primary);
  }
  .helios-themed .helios-stage:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover) !important;
    transform: translateY(-1px);
  }
  .helios-themed .helios-workflow-item:hover,
  .helios-themed .helios-agent-details:hover,
  .helios-themed .helios-mode-option:hover {
    border-color: var(--dsw-alias-border-l3) !important;
    box-shadow: 0 5px 18px color-mix(in srgb, black 5%, transparent);
  }
}
.helios-themed button:active:not(:disabled) {
  transform: translateY(1px);
}
@media (max-width: 560px) {
  .helios-run-card {
    gap: 13px !important;
    padding: 14px !important;
    border-radius: var(--dsw-radius-lg) !important;
  }
  .helios-run-card:has(.helios-action-bar) {
    padding-bottom: calc(86px + env(safe-area-inset-bottom)) !important;
  }
  .helios-run-center-detail .helios-run-card:has(.helios-action-bar) {
    padding-bottom: 14px !important;
  }
  .helios-run-center-detail .helios-run-header-actions {
    margin-right: 50px;
  }
  .helios-run-center-detail .helios-action-bar {
    bottom: 0;
  }
  .helios-run-header {
    align-items: flex-start !important;
  }
  .helios-run-header-actions {
    margin-left: auto;
  }
  .helios-run-title {
    font-size: 14px !important;
  }
  .helios-brand {
    width: 34px;
    height: 34px;
    border-radius: 10px;
  }
  .helios-stage-list {
    display: none;
  }
  .helios-mobile-stage {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
    gap: 10px;
    border: 1px solid var(--dsw-alias-border-l2);
    border-radius: var(--dsw-radius-md);
    padding: 10px 12px;
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .helios-mobile-stage-current,
  .helios-mobile-stage label {
    display: grid;
    align-content: center;
    gap: 4px;
    min-width: 0;
  }
  .helios-mobile-stage span {
    color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
    font-size: 10px;
    line-height: 15px;
  }
  .helios-mobile-stage strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    font-weight: 600;
  }
  .helios-mobile-stage select {
    width: 100%;
    min-height: 34px;
    border: 1px solid var(--dsw-alias-border-l3);
    border-radius: var(--dsw-radius-sm);
    padding: 5px 7px;
    background: var(--dsw-specific-input-major);
    color: var(--dsw-alias-label-primary);
    font: inherit;
    font-size: 11px;
  }
  .helios-output-header,
  .helios-output-body {
    padding-inline: 12px;
  }
  .helios-action-bar {
    position: sticky;
    z-index: 4;
    bottom: calc(72px + env(safe-area-inset-bottom));
    align-items: stretch;
    gap: 8px;
    border: 1px solid var(--dsw-alias-border-l2);
    border-radius: var(--dsw-radius-md);
    padding: 9px;
    background: color-mix(in srgb, var(--dsw-alias-bg-base) 92%, transparent);
    box-shadow: 0 -6px 20px color-mix(in srgb, var(--dsw-alias-bg-base) 72%, transparent);
    backdrop-filter: blur(16px);
  }
  .helios-action-bar > button {
    flex: 1 1 calc(50% - 4px);
    min-width: 120px;
  }
  .helios-action-bar > button:only-child {
    flex-basis: 100%;
  }
  .helios-settings-hero {
    padding: 16px;
  }
  .helios-settings-hero-main {
    align-items: flex-start !important;
  }
  .helios-switch {
    padding-inline: 9px;
  }
  .helios-tab {
    font-size: 12px;
  }
  .helios-mode-options {
    grid-template-columns: 1fr;
  }
  .helios-workflow-item {
    align-items: flex-start !important;
  }
  .helios-workflow-item select {
    margin-left: 39px;
  }
  .helios-tab,
  .helios-switch,
  .helios-details > summary,
  .helios-agent-details > summary {
    min-height: 44px;
  }
  .helios-link-button {
    min-height: 44px !important;
  }
  .helios-themed select,
  .helios-action-bar > button,
  .helios-changes-actions > button,
  .helios-run-header-actions button {
    min-height: 44px !important;
  }
}
@media (max-width: 380px) {
  .helios-tab {
    font-size: 11px;
  }
  .helios-tab .helios-button-content {
    gap: 4px;
  }
  .helios-action-bar > button {
    flex-basis: 100%;
  }
  .helios-meta {
    font-size: 11px;
  }
}
.helios-changes {
  display: grid;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-3);
}
.helios-changes-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.helios-changes-title {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.helios-changes-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.helios-changes-summary {
  font-size: 11px;
  line-height: 1.6;
  color: var(--dsw-alias-label-tertiary);
  overflow-wrap: anywhere;
}
.helios-changes-empty {
  padding: 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1.65;
}
.helios-change-groups {
  display: grid;
  gap: 10px;
}
.helios-change-group {
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-1);
}
.helios-change-group-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  background: var(--dsw-alias-interactive-bg-hover);
}
.helios-change-group-head strong {
  font-size: 12px;
  overflow-wrap: anywhere;
}
.helios-change-list {
  margin: 0;
  padding: 6px 10px;
  list-style: none;
  display: grid;
  gap: 2px;
  max-height: 320px;
  overflow: auto;
}
.helios-diff-drawer {
  position: fixed;
  inset: 0 0 0 auto;
  margin: 0;
  padding: 0;
  width: min(760px, 88vw);
  max-width: 100%;
  height: 100%;
  max-height: 100%;
  box-sizing: border-box;
  border: 0;
  border-left: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}
.helios-diff-drawer[open] { display: flex; flex-direction: column; animation: helios-diff-enter .18s ease-out; }
.helios-diff-drawer::backdrop { background: rgb(0 0 0 / .35); }
@keyframes helios-diff-enter { from { transform: translateX(100%); } to { transform: translateX(0); } }
.helios-diff-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 18px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.helios-diff-header h2 { font-size: 16px; margin: 0 0 4px; overflow-wrap: anywhere; }
.helios-diff-header small { color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.helios-diff-header button { display: grid; place-items: center; min-width: 36px; min-height: 36px; color: inherit; background: var(--dsw-alias-interactive-bg-hover); border: 0; border-radius: var(--dsw-radius-sm); cursor: pointer; }
.helios-diff-body { overflow: auto; overscroll-behavior: contain; padding: 12px; }
.helios-diff-body p { margin: 4px 0 12px; font-size: 13px; }
.helios-diff-body pre { margin: 0; overflow-x: auto; font-size: 12px; line-height: 1.65; background: var(--dsw-alias-markdown-code-block); }
.helios-diff-body code { display: block; width: max-content; min-width: 100%; }
.helios-diff-line { display: block; padding: 0 8px; white-space: pre; }
.helios-diff-line[data-kind='add'] { background: color-mix(in srgb, var(--helios-success-text) 13%, transparent); }
.helios-diff-line[data-kind='del'] { background: color-mix(in srgb, var(--helios-error-text) 13%, transparent); }
.helios-diff-line[data-kind='hunk'] { color: var(--helios-business-text); }
@media (max-width: 560px) { .helios-diff-drawer { width: 100%; } }
.helios-change-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
.helios-change-item {
  width: 100%;
  text-align: start;
  cursor: pointer;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  padding: 4px 2px;
  font-size: 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 55%, transparent);
}
.helios-change-list > li:last-child .helios-change-item {
  border-bottom: 0;
}
.helios-change-path {
  overflow-wrap: anywhere;
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
}
.helios-change-path del {
  color: var(--dsw-alias-label-tertiary);
}
.helios-change-badge {
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: 999px;
  padding: 0 6px;
  font-size: 10px;
  line-height: 16px;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
}
.helios-change-badge[data-type='added'] {
  color: var(--helios-success-text);
  border-color: color-mix(in srgb, var(--helios-success-text) 35%, transparent);
}
.helios-change-badge[data-type='deleted'] {
  color: var(--helios-error-text);
  border-color: color-mix(in srgb, var(--helios-error-text) 35%, transparent);
}
.helios-change-badge[data-type='renamed'] {
  color: var(--helios-business-text);
  border-color: color-mix(in srgb, var(--helios-business-text) 35%, transparent);
}
.helios-diff-stat {
  display: inline-flex;
  gap: 6px;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  white-space: nowrap;
}
.helios-diff-stat [data-kind='add'] {
  color: var(--helios-success-text);
}
.helios-diff-stat [data-kind='del'] {
  color: var(--helios-error-text);
}
.helios-integration-notice {
  display: grid;
  gap: 8px;
  padding: 11px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
}
.helios-integration-conflicts ul {
  margin: 4px 0 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.7;
}
.helios-integration-conflicts code {
  overflow-wrap: anywhere;
}
.helios-integration-raw pre {
  margin: 6px 0 0;
  padding: 9px 10px;
  max-height: 240px;
  overflow: auto;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-markdown-code-block);
  font-size: 11px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (max-width: 560px) {
  .helios-changes-actions > button {
    flex: 1 1 auto;
  }
  .helios-change-item {
    grid-template-columns: minmax(0, 1fr);
    gap: 3px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .helios-themed,
  .helios-themed::before,
  .helios-themed::after,
  .helios-themed *,
  .helios-themed *::before,
  .helios-themed *::after {
    scroll-behavior: auto !important;
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .01ms !important;
  }
}
`
