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
.helios-decision {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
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
}`
