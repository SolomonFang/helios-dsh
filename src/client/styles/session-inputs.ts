export const sessionInputStyles = `
/* Role and base branch ride the composer tool row beside the power mode
   selection, so they keep that row's ghost-chip geometry: 28px tall, radius
   sm, transparent until hover, one 16px glyph plus a 13px value. */
.helios-start-tools {
  display: flex;
  align-items: center;
  gap: inherit;
  min-width: 0;
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.helios-start-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 auto;
  min-width: 0;
  height: 28px;
  max-width: 100%;
  padding: 0 4px 0 12px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  transition: background-color .15s ease, color .15s ease;
}
.helios-start-chip:hover,
.helios-start-chip:focus-within {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.helios-start-icon {
  flex: none;
}
.helios-start-select {
  appearance: none;
  -webkit-appearance: none;
  field-sizing: content;
  min-width: 0;
  width: auto;
  max-width: 190px;
  height: 28px;
  margin: 0;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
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
  flex: none;
  transform: rotate(90deg);
  color: var(--dsw-alias-label-caption);
}
.helios-start-refresh {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  transition: background-color .15s ease, color .15s ease;
}
.helios-start-refresh:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.helios-start-refresh:disabled {
  cursor: default;
  opacity: .5;
}
.helios-start-refresh[data-loading='true'] svg {
  animation: helios-start-rotate .8s linear infinite;
}
/* The waiting count is a status chip, not a tool: a tinted pill keeps it
   readable beside the ghost controls without gaining button chrome. */
.helios-start-attention {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--dsw-radius-sm);
  background: color-mix(in srgb, var(--helios-warning-text) 12%, transparent);
  font-variant-numeric: tabular-nums;
  color: var(--helios-warning-text);
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  white-space: nowrap;
}
.helios-start-status {
  flex: none;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
  line-height: 16px;
  white-space: nowrap;
}
.helios-start-error {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 260px;
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  font-size: 12px;
  line-height: 16px;
}
.helios-start-error-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.helios-start-retry {
  flex: none;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
@keyframes helios-start-rotate {
  to { transform: rotate(360deg); }
}
/* The composer row collapses labels (PermissionSelect's own @container rule)
   before it wraps; the Helios chips narrow in the same order instead of
   pushing the model selector onto a second line. */
@container (max-width: 720px) {
  .helios-start-chip {
    padding-left: 6px;
  }
  .helios-start-select {
    max-width: 150px;
  }
}
@container (max-width: 560px) {
  .helios-start-icon {
    display: none;
  }
  .helios-start-chip {
    padding-left: 8px;
  }
  .helios-start-select {
    max-width: 120px;
  }
}
/* Phone-width cards cannot hold the mode chips and both selects on one line;
   wrapping inside the group beats pushing the send control out of the row. */
@container (max-width: 460px) {
  .helios-start-tools {
    flex-wrap: wrap;
    row-gap: 6px;
  }
  .helios-start-select {
    max-width: 96px;
  }
}
`
