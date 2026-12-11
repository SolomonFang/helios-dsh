/** CSS rules for the Helios run center list surface. */
export const runCenterListStyles = `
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
.helios-run-center > * {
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
.helios-run-center-hero-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}
.helios-run-center-hero-actions button {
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
.helios-run-center-filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}
.helios-run-center-filters input[type='search'] {
  grid-column: span 2;
  min-width: 0;
}
.helios-run-center-filters button,
.helios-run-center-filters select,
.helios-run-center-filters input {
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
`
