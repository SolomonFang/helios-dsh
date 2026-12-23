/** CSS rules for the Helios delivery surface. */
export const deliveryStyles = `
.helios-changes {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-3);
}
.helios-changes-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.helios-changes-toggle {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  flex: 1 1 260px;
  flex-wrap: wrap;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.helios-changes-toggle:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
.helios-changes-icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  border-radius: var(--dsw-radius-sm);
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 9%, transparent);
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-changes-heading {
  display: grid;
  gap: 1px;
  min-width: 0;
  flex: 1 1 auto;
}
.helios-changes-title {
  font-size: 13px;
  font-weight: 650;
  line-height: 19px;
}
.helios-changes-status {
  flex: 0 0 auto;
  border: 1px solid;
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 10px;
  font-weight: 650;
  line-height: 16px;
  white-space: nowrap;
}
.helios-changes-chevron {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-tertiary);
  transition: transform .15s ease;
}
.helios-changes-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.helios-rebase-branches {
  display: flex;
  align-items: center;
  gap: 8px 12px;
  flex-wrap: wrap;
}
.helios-rebase-branch {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--dsw-alias-label-tertiary);
}
.helios-rebase-branch span {
  overflow-wrap: anywhere;
}
.helios-rebase-branch select {
  min-height: 32px;
  max-width: 220px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  padding: 4px 8px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
}
.helios-changes-summary {
  font-size: 11px;
  line-height: 1.6;
  color: var(--dsw-alias-label-tertiary);
  overflow-wrap: anywhere;
}
.helios-changes-body {
  display: grid;
  gap: 10px;
}
.helios-changes-body[hidden] {
  display: none;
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
  gap: 0;
}
.helios-change-group {
  display: grid;
  gap: 7px;
  padding: 10px 0;
}
.helios-change-group:first-child {
  padding-top: 0;
}
.helios-change-group + .helios-change-group {
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.helios-change-group-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.helios-change-repo-main {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1 1 260px;
}
.helios-change-repo-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}
.helios-change-repo-title strong {
  font-size: 12px;
  max-width: min(100%, 360px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.helios-chip {
  display: inline-flex;
  align-items: center;
  max-width: 180px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  padding: 0 6px;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.helios-change-repo-path {
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 10px;
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.helios-change-repo-stats {
  padding-top: 1px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 1.6;
  white-space: nowrap;
}
.helios-change-repo-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 10px;
  line-height: 1.5;
}
.helios-change-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 0;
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
.helios-diff-drawer .helios-diff-header { flex: 0 0 auto; }
.helios-diff-drawer .helios-diff-body { flex: 1 1 auto; min-height: 0; }
.helios-diff-drawer::backdrop { background: color-mix(in srgb, var(--dsw-alias-bg-mask-3) 73%, transparent); }
@keyframes helios-diff-enter { from { transform: translateX(100%); } to { transform: translateX(0); } }
.helios-diff-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 18px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.helios-diff-header h2 { font-size: 16px; margin: 0 0 4px; overflow-wrap: anywhere; }
.helios-diff-header small { color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.helios-diff-header button { display: grid; place-items: center; min-width: 36px; min-height: 36px; color: inherit; background: var(--dsw-alias-interactive-bg-hover); border: 0; border-radius: var(--dsw-radius-sm); cursor: pointer; }
/* The native sidebar tab body is a fixed-height flex column with overflow hidden.
   Without an explicit flex child the diff grows past the pane and cannot scroll. */
.helios-diff-pane { display: flex; flex: 1 1 auto; flex-direction: column; height: 100%; min-height: 0; overflow: hidden; }
.helios-diff-pane .helios-diff-header { flex: 0 0 auto; }
.helios-diff-pane .helios-diff-body { flex: 1 1 auto; min-height: 0; }
.helios-diff-body { overflow: auto; overscroll-behavior: contain; padding: 12px; }
.helios-diff-body p { margin: 4px 0 12px; font-size: 13px; }
.helios-diff-body pre { margin: 0; overflow-x: auto; font-size: 12px; line-height: 1.65; background: var(--dsw-alias-markdown-code-block); }
.helios-diff-body code { display: block; width: max-content; min-width: 100%; }
.helios-diff-line { display: block; padding: 0 8px; white-space: pre; }
.helios-diff-line[data-kind='add'] { background: color-mix(in srgb, var(--helios-success-text) 13%, transparent); }
.helios-diff-line[data-kind='del'] { background: color-mix(in srgb, var(--helios-error-text) 13%, transparent); }
.helios-diff-line[data-kind='hunk'] { color: var(--helios-business-text); }
@media (max-width: 560px) {
  .helios-diff-drawer { width: 100%; }
  .helios-diff-header button { min-width: 44px; min-height: 44px; }
  .helios-changes-head { align-items: stretch; }
  .helios-changes-toggle { flex-basis: 100%; }
  .helios-changes-actions { width: 100%; }
  .helios-change-repo-stats { white-space: normal; }
  .helios-change-item { grid-template-columns: auto minmax(0, 1fr) auto; }
  .helios-change-chevron { display: none; }
}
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
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  padding: 6px 4px;
  font-size: 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 55%, transparent);
}
.helios-change-item:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: -2px;
  border-radius: var(--dsw-radius-sm);
}
.helios-change-list > li:last-child .helios-change-item {
  border-bottom: 0;
}
.helios-change-path {
  display: flex;
  align-items: baseline;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
}
.helios-change-dir {
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  text-overflow: ellipsis;
}
.helios-change-name {
  flex: 0 1 auto;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  text-overflow: ellipsis;
}
.helios-change-arrow {
  flex: 0 0 auto;
  margin: 0 4px;
  color: var(--dsw-alias-label-tertiary);
}
.helios-change-chevron {
  flex: 0 0 auto;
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
}`
