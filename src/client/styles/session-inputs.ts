export const sessionInputStyles = `
.helios-start-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  box-sizing: border-box;
  width: 100%;
  max-width: var(--dsh-composer-card-max-width, 912px);
  margin: 0 auto;
  padding: 0 20px;
  font-family: inherit;
  font-size: 12px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.helios-start-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.helios-start-branch-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}
.helios-start-chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  max-width: 100%;
  padding: 0 26px 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-specific-input-major);
  color: var(--dsw-alias-label-primary);
  transition: border-color .15s ease, box-shadow .15s ease;
}
.helios-start-chip:hover {
  border-color: var(--dsw-alias-border-l3);
}
.helios-start-chip:focus-within {
  border-color: var(--dsw-alias-state-business-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-business-primary) 20%, transparent);
}
.helios-start-icon {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}
.helios-start-label {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}
.helios-start-select {
  appearance: none;
  -webkit-appearance: none;
  min-width: 0;
  width: auto;
  field-sizing: content;
  max-width: 210px;
  height: 30px;
  margin: 0;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  text-overflow: ellipsis;
  cursor: pointer;
}
.helios-start-select option {
  background: var(--dsw-specific-menu);
  color: var(--dsw-alias-label-primary);
}
.helios-start-select:disabled {
  cursor: default;
  opacity: .55;
}
.helios-start-chevron {
  position: absolute;
  right: 8px;
  top: 50%;
  margin-top: -6px;
  transform: rotate(90deg);
  pointer-events: none;
  color: var(--dsw-alias-label-tertiary);
}
.helios-start-refresh {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  transition: background-color .15s ease, color .15s ease;
}
.helios-start-refresh:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.helios-start-refresh:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
.helios-start-refresh:disabled {
  cursor: default;
  opacity: .5;
}
.helios-start-refresh[data-loading='true'] svg {
  animation: helios-start-rotate .8s linear infinite;
}
.helios-start-attention {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  padding: 3px 10px;
  border: 1px solid color-mix(in srgb, var(--helios-warning-text) 22%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--helios-warning-text) 10%, transparent);
  color: var(--helios-warning-text);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 16px;
  white-space: nowrap;
}
.helios-start-status {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11.5px;
}
.helios-start-error {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-basis: 100%;
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  font-size: 12px;
}
.helios-start-retry {
  padding: 1px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.helios-start-retry:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
@keyframes helios-start-rotate {
  to { transform: rotate(360deg); }
}
@media (max-width: 560px) {
  .helios-start-bar {
    padding: 0 12px;
  }
  .helios-start-label {
    display: none;
  }
  .helios-start-select {
    max-width: 140px;
  }
}
`
