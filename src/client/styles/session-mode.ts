/** CSS rules for the per-session delivery mode selector. */
export const sessionModeStyles = `
.helios-session-mode {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 20px;
}
.helios-session-mode,
.helios-session-mode * {
  box-sizing: border-box;
}
.helios-session-mode-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.helios-session-mode-label {
  color: var(--dsw-alias-label-tertiary);
}
.helios-session-mode-select {
  min-height: 28px;
  max-width: 190px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  cursor: pointer;
}
.helios-session-mode-select:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover-solid);
}
.helios-session-mode-select:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.helios-session-mode-select:disabled {
  cursor: default;
  opacity: .6;
}
.helios-session-mode-error {
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
}
.helios-session-mode-retry {
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 11px;
  text-decoration: underline;
  cursor: pointer;
}
.helios-session-mode-retry:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
@media (max-width: 640px) {
  .helios-session-mode-label {
    display: none;
  }
  .helios-session-mode-select {
    max-width: 150px;
  }
}
`
