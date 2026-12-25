export const sessionInputStyles = `
/* Role and base branch ride the composer tool row beside the power mode
   selection, using its desktop ghost-chip geometry: 28px tall, radius sm,
   transparent until hover, one 16px glyph plus a 13px value. */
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
.helios-start-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
  height: 28px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.helios-start-check[data-warning='true'] {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-start-check:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.helios-start-tools button:focus-visible,
.helios-start-chip:has(:focus-visible) {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.helios-start-error {
  min-width: 0;
  max-width: 150px;
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  font-size: 12px;
  line-height: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.helios-start-guide {
  box-sizing: border-box;
  width: min(440px, 94vw);
  max-height: 86dvh;
  overflow: auto;
  padding: 18px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  line-height: 1.6;
  white-space: normal;
  overflow-wrap: anywhere;
}
.helios-start-guide header, .helios-start-guide footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.helios-start-guide h2 { font-size: 16px; margin: 0; }
.helios-start-guide :is(h2, strong, dt) { color: var(--dsw-alias-label-primary); }
.helios-start-guide dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 9px 14px; }
.helios-start-guide dd { margin: 0; }
.helios-start-guide progress { width: 100%; accent-color: var(--dsw-alias-state-business-primary); }
.helios-start-guide blockquote {
  margin: 8px 0;
  border-left: 2px solid var(--dsw-alias-state-business-primary);
  padding: 6px 12px;
  background: var(--dsw-alias-bg-layer-2);
}
.helios-start-diagnostics {
  border-top: 1px solid var(--dsw-alias-border-l2);
  padding-top: 12px;
}
.helios-start-diagnostics h3 {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
}
.helios-start-diagnostics p {
  margin: 8px 0 0;
  font-size: 12px;
}
.helios-start-diagnostic-row {
  display: contents;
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
@media (max-width: 560px) {
  .helios-start-chip,
  .helios-start-check,
  .helios-start-select {
    height: 44px;
    min-height: 44px;
  }
}
`
