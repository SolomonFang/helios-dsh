/** CSS rules for the Helios settings surface. */
export const settingsStyles = `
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
.helios-settings-discard {
  min-height: 38px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  padding: 8px 14px;
  background: var(--dsw-specific-input-major);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}`
