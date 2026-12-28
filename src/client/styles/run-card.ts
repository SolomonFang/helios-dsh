/** CSS rules for the Helios run card surface. */
export const runCardStyles = `
.helios-run-card {
  isolation: isolate;
  overflow: clip;
}
.helios-run-details {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}
.helios-run-details nav button { min-height: 32px; }
.helios-run-workspace {
  position: sticky;
  z-index: 4;
  top: 0;
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(max-content, 1fr);
  gap: 4px;
  overflow-x: auto;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  padding: 4px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 96%, transparent);
  backdrop-filter: blur(12px);
}
.helios-run-workspace button {
  border: 0 !important;
  border-radius: var(--dsw-radius-sm) !important;
  padding: 6px 11px !important;
  background: transparent !important;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary)) !important;
  white-space: nowrap;
  font-size: 12px;
  cursor: pointer;
}
.helios-run-workspace button[aria-pressed='true'] {
  background: var(--dsw-alias-bg-layer-3) !important;
  color: var(--dsw-alias-label-primary) !important;
  box-shadow: 0 1px 4px color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  font-weight: 600;
}
.helios-decision-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}
.helios-decision-workspace .helios-action-bar { position: static; }
.helios-run-approval {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  border-top: 1px solid var(--dsw-alias-border-l2);
  padding-top: 12px;
}
.helios-decision {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  padding: 14px;
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: 0 5px 18px color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent);
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.helios-decision-hero {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 72%, transparent);
  padding-bottom: 10px;
}
.helios-decision-hero-icon {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 9%, transparent);
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-decision-hero-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.helios-decision-hero-copy strong {
  color: var(--dsw-alias-label-primary);
  font-size: 16px;
  line-height: 22px;
  font-weight: 650;
}
.helios-decision-hero-copy span {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-decision-risk-badge {
  margin-left: auto;
  border: 1px solid color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 22%, transparent);
  border-radius: 999px;
  padding: 3px 9px;
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 6%, transparent);
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
  font-size: 11px;
  font-weight: 620;
  white-space: nowrap;
}
.helios-decision-risk-badge[data-level='L3'],
.helios-decision-risk-badge[data-level='L4'] {
  border-color: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 26%, transparent);
  background: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 8%, transparent);
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-decision-main {
  display: grid;
  gap: 10px;
}
.helios-decision-summary {
  border-radius: var(--dsw-radius-md);
  padding: 8px 11px;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}
.helios-decision-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 12px;
}
.helios-decision-facts strong { color: var(--dsw-alias-label-primary); }
.helios-decision-risk {
  border: 1px solid color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 18%, transparent);
  border-radius: var(--dsw-radius-md);
  padding: 5px 10px;
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 5%, transparent);
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-decision-risk[data-level='L3'],
.helios-decision-risk[data-level='L4'] {
  border-color: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 18%, transparent);
  background: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 5%, transparent);
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-decision-risk > summary > svg { flex-shrink: 0; }
.helios-decision-risk p {
  margin: 5px 0 6px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.55;
}
.helios-decision-expand-body {
  display: grid;
  gap: 8px;
  margin-top: 6px;
}
.helios-decision-alert {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  border-radius: var(--dsw-radius-sm);
  padding: 8px 10px;
  font-size: 12px;
}
.helios-decision-alert[data-tone='warning'] {
  background: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 7%, transparent);
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-decision-alert[data-tone='error'] {
  background: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 6%, transparent);
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-decision-sections { display: grid; gap: 8px; }
.helios-decision-urgent:empty { display: none; }
.helios-decision-urgent { display: grid; gap: 7px; }
.helios-decision-section {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 72%, transparent);
  border-radius: var(--dsw-radius-md);
  padding: 3px 10px;
  background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 56%, transparent);
}
.helios-decision-section-body {
  display: grid;
  gap: 7px;
  margin: 8px 0;
}
.helios-decision-section-body > div {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.helios-decision-section-body code {
  flex: 0 1 auto;
  min-width: 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  overflow-wrap: anywhere;
}
.helios-decision-section-body span { flex: 1 1 auto; min-width: 0; }
.helios-decision-task-list {
  display: grid;
  gap: 8px;
  margin: 8px 0;
  padding: 0;
  list-style: none;
}
.helios-decision-task-list li {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  align-items: start;
  gap: 8px;
}
.helios-decision-task-list li > code {
  border-radius: 5px;
  padding: 2px 5px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  text-align: center;
  font-size: 11px;
}
.helios-decision-task-list strong {
  display: block;
  color: var(--dsw-alias-label-primary);
  font-weight: 550;
}
.helios-decision-task-list span {
  display: block;
  margin-top: 2px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  overflow-wrap: anywhere;
  font-size: 11px;
}
.helios-decision-hint {
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 64%, transparent);
  padding: 7px 0 5px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-decision-after {
  border: 1px solid color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 18%, transparent);
  border-radius: var(--dsw-radius-md);
  padding: 11px 12px;
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 5%, transparent);
}
.helios-decision-after-heading {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-decision-after-content { margin-top: 5px; color: var(--dsw-alias-label-primary); }
.helios-decision-after-reject { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.helios-decision-links { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 16px; }
.helios-decision-links button { min-height: 32px !important; white-space: normal; }
.helios-decision .helios-details > summary { min-height: 32px; flex-wrap: wrap; color: var(--helios-business-text, var(--dsw-alias-state-business-primary)); }
.helios-decision .helios-details > summary::before { content: '▸'; }
.helios-decision .helios-details[open] > summary::before { content: '▾'; }
.helios-run-details:has(.helios-decision) > .helios-action-bar,
.helios-changes .helios-action-bar[role='group'] { position: static; }
.helios-run-details [tabindex='-1'] { scroll-margin-block: 20px; }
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
  box-shadow: 0 8px 22px color-mix(in srgb, var(--dsw-alias-button-primary-fill) 25%, transparent), inset 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-primary-foreground) 24%, transparent);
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
.helios-run-card[data-compact='true']::before,
.helios-run-card[data-compact='true']::after {
  display: none;
}
.helios-run-card[data-compact='true'] .helios-run-header {
  flex-wrap: nowrap;
  margin: 0;
  border-bottom: 0;
  padding: 0;
}
.helios-run-card[data-compact='true'] .helios-run-heading {
  flex: 1 1 auto;
  gap: 12px !important;
}
.helios-run-card[data-compact='true'] .helios-brand {
  width: 36px;
  height: 36px;
  border-color: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 18%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 7%, var(--dsw-alias-bg-layer-1));
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
  box-shadow: none;
  font-size: 14px;
}
.helios-run-card[data-compact='true']:hover .helios-brand {
  transform: none;
  box-shadow: none;
}
.helios-run-card[data-compact='true'] .helios-run-subtitle {
  margin-top: 2px;
  font-size: 12px !important;
  line-height: 18px !important;
}
.helios-run-card[data-compact='true'] .helios-run-header-actions {
  flex-shrink: 0;
}
.helios-run-card[data-compact='true'] .helios-status-badge {
  padding: 3px 9px;
  box-shadow: none;
}
.helios-run-card[data-compact='true'] .helios-run-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
  font-size: 16px !important;
  line-height: 23px !important;
}
.helios-run-card[data-compact='true'][data-expanded='true'] .helios-run-title {
  display: block;
  overflow: visible;
}
.helios-compact-progress {
  display: grid;
  gap: 12px;
  padding: 1px 2px 0;
}
.helios-compact-progress-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 12px;
  line-height: 18px;
}
.helios-compact-progress-meta > :first-child {
  color: var(--dsw-alias-label-secondary);
  font-weight: 600;
}
.helios-compact-progress-meta > :last-child {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}
.helios-compact-progress ol {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(72px, 1fr);
  overflow-x: auto;
  margin: 0;
  padding: 0 1px 2px;
  list-style: none;
}
.helios-compact-progress ol:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--helios-business-text, var(--dsw-alias-state-business-primary)));
  outline-offset: 3px;
  border-radius: var(--dsw-radius-sm);
}
.helios-compact-progress li {
  position: relative;
  display: grid;
  justify-items: center;
  gap: 7px;
  min-width: 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
}
.helios-compact-progress li:not(:last-child)::after {
  content: '';
  position: absolute;
  z-index: 0;
  top: 11px;
  left: calc(50% + 15px);
  width: calc(100% - 30px);
  height: 1px;
  background: var(--dsw-alias-border-l2);
}
.helios-compact-progress li[data-state='done']:not(:last-child)::after {
  background: color-mix(in srgb, var(--helios-success-text, var(--dsw-alias-state-success-primary)) 42%, transparent);
}
.helios-compact-progress-node {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-1);
  font-size: 11px;
  font-weight: 650;
  line-height: 1;
}
.helios-compact-progress li[data-state='done'] {
  color: var(--helios-success-text, var(--dsw-alias-state-success-primary));
}
.helios-compact-progress li[data-state='done'] .helios-compact-progress-node {
  border-color: color-mix(in srgb, currentColor 48%, transparent);
  background: color-mix(in srgb, currentColor 9%, var(--dsw-alias-bg-layer-1));
}
.helios-compact-progress li[data-state='current'] {
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
  font-weight: 650;
}
.helios-compact-progress li[data-state='current'] .helios-compact-progress-node {
  border-color: currentColor;
  background: color-mix(in srgb, currentColor 10%, var(--dsw-alias-bg-layer-1));
  box-shadow: 0 0 0 4px color-mix(in srgb, currentColor 6%, transparent);
}
.helios-compact-progress[data-run-status='paused'] li[data-state='current'],
.helios-compact-progress[data-run-status='waiting_approval'] li[data-state='current'] {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-compact-progress[data-run-status='failed'] li[data-state='current'] {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-compact-progress li[data-state='disabled'] { opacity: .55; }
.helios-compact-attention {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  align-items: start;
  gap: 11px;
  border: 1px solid color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 17%, transparent);
  border-radius: var(--dsw-radius-md);
  padding: 13px 14px;
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 4%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.helios-compact-attention[data-tone='warning'] {
  border-color: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 20%, transparent);
  background: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 4%, transparent);
}
.helios-compact-attention[data-tone='error'] {
  border-color: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 20%, transparent);
  background: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 4%, transparent);
}
.helios-compact-attention-icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: color-mix(in srgb, currentColor 7%, transparent);
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-compact-attention[data-tone='warning'] .helios-compact-attention-icon {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-compact-attention[data-tone='error'] .helios-compact-attention-icon {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-compact-attention-content {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.helios-compact-attention-content > strong {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  font-weight: 650;
}
.helios-compact-attention-items {
  color: var(--dsw-alias-label-secondary);
}
.helios-compact-attention ul {
  display: grid;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.helios-compact-attention li {
  position: relative;
  padding-left: 13px;
}
.helios-compact-attention li::before {
  content: '';
  position: absolute;
  top: .75em;
  left: 1px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
}
.helios-compact-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 18px;
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 68%, transparent);
  padding-top: 14px;
}
.helios-compact-footer-meta {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  flex-wrap: wrap;
  gap: 5px 16px;
  min-width: 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 12px;
  line-height: 18px;
}
.helios-compact-footer-meta > span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.helios-compact-footer-meta svg {
  flex-shrink: 0;
}
.helios-compact-risk[data-level='L3'],
.helios-compact-risk[data-level='L4'] {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-compact-detail-action {
  flex-shrink: 0;
  margin-left: auto;
}
.helios-run-card[data-expanded='true'] > .helios-compact-footer {
  justify-content: flex-end;
  border-top-color: transparent;
  padding-top: 0;
}
.helios-artifact-open { margin-top: 3px; }
.helios-compact-document-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 16px;
}
.helios-artifact-open-error {
  display: block;
  margin-top: 4px;
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  font-size: 11px;
  line-height: 1.5;
}
.helios-recovery-question-list {
  display: grid;
  gap: 6px;
  margin: 8px 0 3px;
  padding-left: 20px;
}
.helios-recovery-error-summary {
  display: grid;
  gap: 5px;
  border: 1px solid color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 18%, transparent);
  border-radius: var(--dsw-radius-md);
  padding: 10px 12px;
  background: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 4%, transparent);
}
.helios-recovery-error-summary > strong {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  font-size: 12px;
}
.helios-recovery-error-summary > span {
  color: var(--dsw-alias-label-primary);
}
.helios-recovery-error-summary .helios-details {
  margin-top: 2px;
}
.helios-recovery-context > summary {
  min-height: 32px;
}
.helios-recovery-preview { margin-top: 5px; }
@media (max-width: 560px) {
  .helios-run-details .helios-run-workspace button { min-height: 44px; }
  .helios-compact-progress-meta { flex-wrap: wrap; gap: 2px 12px; }
  .helios-compact-progress ol { grid-auto-columns: minmax(68px, 1fr); }
  .helios-compact-attention {
    grid-template-columns: 24px minmax(0, 1fr);
    gap: 9px;
    padding: 12px;
  }
  .helios-compact-attention-icon {
    width: 24px;
    height: 24px;
  }
  .helios-compact-footer {
    align-items: stretch;
    flex-direction: column;
  }
  .helios-compact-detail-action {
    width: 100%;
    min-height: 44px !important;
  }
}
`
