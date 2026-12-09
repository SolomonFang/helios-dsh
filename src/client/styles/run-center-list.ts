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
}`
