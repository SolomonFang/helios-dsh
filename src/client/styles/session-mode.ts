/** CSS rules for the per-session delivery mode selector. */
export const sessionModeStyles = `
.helios-session-mode {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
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
  height: 28px;
  padding: 0 2px 0 8px;
  border-radius: var(--dsw-radius-sm);
  transition: background-color 120ms ease;
}
.helios-session-mode-field:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.helios-session-mode-label {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  user-select: none;
}
.helios-session-mode-control {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
}
.helios-session-mode-select {
  appearance: none;
  -webkit-appearance: none;
  field-sizing: content;
  max-width: 190px;
  height: 28px;
  margin: 0;
  padding: 0 20px 0 2px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  cursor: pointer;
}
.helios-session-mode-select:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.helios-session-mode-select:disabled {
  cursor: default;
  opacity: .6;
}
.helios-session-mode-chevron {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--dsw-alias-label-tertiary);
  pointer-events: none;
  transition: color 120ms ease, transform 120ms ease;
}
.helios-session-mode-field:hover .helios-session-mode-chevron {
  color: var(--dsw-alias-label-secondary);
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
  .helios-session-mode-field {
    padding-left: 4px;
  }
  .helios-session-mode-select {
    max-width: 150px;
  }
}
`
