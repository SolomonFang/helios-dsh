/** CSS rules for the Helios base surface. */
export const baseStyles = `
.helios-themed {
  --helios-label-tertiary: color-mix(in srgb, var(--dsw-alias-label-tertiary) 76%, var(--dsw-alias-label-primary));
  --helios-business-text: color-mix(in srgb, var(--dsw-alias-state-business-primary) 85%, var(--dsw-alias-label-primary));
  --helios-warning-text: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 82%, var(--dsw-alias-label-primary));
  --helios-success-text: color-mix(in srgb, var(--dsw-alias-state-success-primary) 85%, var(--dsw-alias-label-primary));
  --helios-error-text: color-mix(in srgb, var(--dsw-alias-state-error-primary) 90%, var(--dsw-alias-label-primary));
}
/* 浅色主题：DSH 的状态色是给填充与描边用的高亮色，直接用作 11–13px 状态文字/链接时
   对比度不足。这里与浅色主题下近黑的 label-primary 深度混合，得到可读的强调色；
   深色主题沿用上面的配方。 */
body:not([data-ds-dark-theme]) .helios-themed {
  --helios-business-text: color-mix(in srgb, var(--dsw-alias-state-business-primary) 62%, var(--dsw-alias-label-primary));
  --helios-warning-text: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-label-primary));
  --helios-success-text: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-label-primary));
  --helios-error-text: color-mix(in srgb, var(--dsw-alias-state-error-primary) 82%, var(--dsw-alias-label-primary));
}
.helios-themed,
.helios-themed * {
  box-sizing: border-box;
  scrollbar-width: thin;
  scrollbar-color: var(--dsw-alias-border-l3) transparent;
}
.helios-themed button,
.helios-themed select,
.helios-themed textarea,
.helios-themed input {
  font-family: inherit;
}
.helios-themed button,
.helios-themed select,
.helios-themed textarea,
.helios-themed input,
.helios-themed summary {
  -webkit-tap-highlight-color: transparent;
}
.helios-themed button {
  transition: opacity .18s ease, background-color .18s ease, border-color .18s ease, color .18s ease, box-shadow .18s ease, transform .18s ease;
}
.helios-themed button:focus-visible,
.helios-themed select:focus-visible,
.helios-themed textarea:focus-visible,
.helios-themed input:focus-visible,
.helios-themed summary:focus-visible,
.helios-themed details:focus-visible,
.helios-themed pre:focus-visible,
.helios-markdown:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--helios-business-text, var(--dsw-alias-state-business-primary)));
  outline-offset: 3px;
}
.helios-themed button:disabled {
  cursor: default;
}
.helios-themed ::placeholder {
  color: var(--dsw-alias-label-caption);
}
.helios-card {
  position: relative;
  animation: helios-card-in .38s cubic-bezier(.2,.8,.2,1) both;
}
.helios-card::before {
  content: '';
  position: absolute;
  inset: 0 12% auto;
  height: 1px;
  background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 48%, transparent), transparent);
  pointer-events: none;
}
.helios-brand {
  position: relative;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-button-primary-fill) 45%, transparent);
  border-radius: 12px;
  background: linear-gradient(145deg, var(--dsw-alias-button-primary-fill), color-mix(in srgb, var(--dsw-alias-button-primary-fill) 72%, var(--helios-business-text, var(--dsw-alias-state-business-primary))));
  color: var(--dsw-alias-label-primary-foreground);
  box-shadow: 0 5px 16px color-mix(in srgb, var(--dsw-alias-button-primary-fill) 20%, transparent), inset 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-primary-foreground) 24%, transparent);
  font-size: 15px;
  font-weight: 750;
  transition: transform .28s cubic-bezier(.2,.8,.2,1), box-shadow .28s ease;
}
.helios-run-header {
  margin: -2px -2px 0;
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 76%, transparent);
  padding: 0 2px 15px;
}
.helios-run-title {
  color: var(--dsw-alias-label-primary);
  letter-spacing: -.015em;
}
.helios-eyebrow {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
  font-weight: 650;
  letter-spacing: .09em;
  line-height: 16px;
  text-transform: uppercase;
}
.helios-icon-label,
.helios-meta-item,
.helios-button-content {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.helios-status-badge {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: 1px solid currentColor;
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
  animation: helios-status-in .32s cubic-bezier(.2,.8,.2,1) both;
}
.helios-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 12%, transparent);
}
.helios-status-badge[data-live='true'] .helios-status-dot {
  animation: helios-dot-pulse 2s ease-out infinite;
}
.helios-task {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 78%, transparent);
  border-radius: var(--dsw-radius-md);
  padding: 12px 14px;
  background: linear-gradient(120deg, color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 5%, transparent), transparent 72%);
}
.helios-task-heading {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-link-button {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 0 !important;
  background: transparent !important;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary)) !important;
  padding: 5px 0 !important;
  min-height: 28px !important;
  font-size: 12px !important;
  font-weight: 600 !important;
  cursor: pointer;
}
.helios-chevron {
  flex-shrink: 0;
  transition: transform .2s ease;
}
.helios-details > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  width: fit-content;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  cursor: pointer;
  list-style: none;
  font-size: 12px;
  line-height: 22px;
}
.helios-details > summary::-webkit-details-marker {
  display: none;
}
.helios-details[open] > summary .helios-chevron {
  transform: rotate(90deg);
}
.helios-details[open] > .helios-details-body {
  animation: helios-content-in .24s ease both;
}
.helios-preflight,
.helios-approval-history {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 78%, transparent);
  border-radius: var(--dsw-radius-md);
  padding: 10px 12px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 76%, transparent);
}
.helios-preflight-body {
  display: grid;
  gap: 10px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.65;
}
.helios-preflight-body strong {
  display: block;
  margin-bottom: 2px;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.helios-path,
.helios-decision-feedback {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.helios-preflight-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-preflight-warnings {
  display: grid;
  gap: 4px;
  margin: 0;
  padding-left: 18px;
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-repository-list {
  display: grid;
  gap: 9px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.helios-repository-item {
  display: grid;
  gap: 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.55;
}
.helios-repository-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 5px 12px;
}
.helios-repository-heading strong {
  overflow-wrap: anywhere;
  font-size: 12px;
  font-weight: 600;
}
.helios-repository-heading span,
.helios-repository-meta {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
}
.helios-repository-warning {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-repository-execution-list {
  display: grid;
  gap: 8px;
  margin: 9px 0 0;
  padding: 0;
  list-style: none;
}
.helios-repository-execution {
  display: grid;
  gap: 5px;
  border-left: 2px solid var(--dsw-alias-border-l3);
  padding: 8px 10px;
  background: var(--dsw-alias-interactive-bg-hover);
  font-size: 12px;
  line-height: 1.6;
}
.helios-repository-execution[data-status='running'] {
  border-left-color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-repository-execution[data-status='completed'] {
  border-left-color: var(--helios-success-text, var(--dsw-alias-state-success-primary));
}
.helios-repository-execution[data-status='failed'] {
  border-left-color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-repository-execution-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.helios-repository-execution-heading strong {
  overflow-wrap: anywhere;
  font-weight: 600;
}
.helios-repository-execution-heading span {
  flex-shrink: 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-repository-execution-summary {
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
}
.helios-repository-execution-error {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  overflow-wrap: anywhere;
}
.helios-decision-list {
  display: grid;
  gap: 10px;
  margin: 10px 0 0;
  padding: 10px 0 0;
  border-top: 1px solid var(--dsw-alias-border-l2);
  list-style: none;
}
.helios-decision-item {
  display: grid;
  gap: 4px;
  font-size: 12px;
  line-height: 1.6;
}
.helios-decision-heading {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 12px;
}
.helios-decision-heading strong {
  font-weight: 600;
}
.helios-decision-heading span,
.helios-decision-meta {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-decision-feedback {
  border-left: 2px solid var(--dsw-alias-border-l2);
  padding-left: 9px;
  color: var(--dsw-alias-label-secondary);
}
.helios-delivery-summary {
  display: grid;
  gap: 10px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-secondary) 20%, transparent);
  border-radius: var(--dsw-radius-lg);
  padding: 14px;
  grid-template-columns: minmax(0, 1fr);
}
.helios-delivery-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.helios-delivery-heading h3 {
  margin: 1px 0 0;
  font-size: 15px;
  line-height: 22px;
  font-weight: 650;
}
.helios-delivery-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin: 8px 0;
  border-radius: var(--dsw-radius-sm);
  padding: 7px 9px;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-delivery-overview {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 72%, transparent);
  border-radius: var(--dsw-radius-md);
  padding: 11px 13px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 72%, transparent);
}
.helios-delivery-overview-stage {
  color: var(--dsw-alias-label-primary);
}
.helios-delivery-overview-summary {
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 64%, transparent);
  padding-top: 7px;
  color: var(--dsw-alias-label-secondary);
}
.helios-delivery-summary > details > summary {
  cursor: pointer;
  color: var(--dsw-alias-label-secondary);
}
.helios-delivery-summary > details > pre {
  max-height: 360px;
  overflow: auto;
  margin: 0;
  border-radius: var(--dsw-radius-md);
  padding: 12px;
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
  line-height: 1.65;
}
.helios-copy-error {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  font-size: 12px;
}
.helios-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  flex-wrap: wrap;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 12px;
  line-height: 20px;
}
.helios-meta-item {
  min-width: 0;
}
.helios-mobile-stage {
  display: none;
}
.helios-stage-list {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(94px, 1fr);
  overflow-x: auto;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 68%, transparent);
  border-radius: var(--dsw-radius-lg);
  padding: 6px;
  background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 64%, transparent);
  scroll-snap-type: x proximity;
}
.helios-stage {
  position: relative;
  display: grid;
  justify-items: center;
  align-content: start;
  gap: 3px;
  min-height: 91px;
  border: 1px solid transparent !important;
  border-radius: var(--dsw-radius-md) !important;
  background: transparent !important;
  color: var(--dsw-alias-label-secondary) !important;
  padding: 0 7px 8px !important;
  cursor: pointer;
  scroll-snap-align: start;
}
.helios-stage[data-selected='true'] {
  border-color: var(--dsw-alias-border-l2) !important;
  background: var(--dsw-alias-interactive-bg-hover) !important;
  color: var(--dsw-alias-label-primary) !important;
  box-shadow: 0 3px 10px color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent);
}
.helios-stage-node-wrap {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 39px;
  margin-bottom: 2px;
}
.helios-stage:not(:last-child) .helios-stage-node-wrap::after {
  content: '';
  position: absolute;
  z-index: 0;
  top: 50%;
  left: calc(50% + 17px);
  width: calc(100% - 34px);
  height: 1px;
  background: var(--helios-connector, var(--dsw-alias-border-l2));
  transition: background-color .3s ease;
}
.helios-stage-node {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 27px;
  height: 27px;
  border: 1px solid currentColor;
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-1);
  font-size: 11px;
  font-weight: 650;
  line-height: 1;
  animation: helios-stage-in .3s cubic-bezier(.2,.8,.2,1) both;
  transition: color .25s ease, background-color .25s ease, box-shadow .25s ease;
}
.helios-stage[data-live='true'] .helios-stage-node::before {
  content: '';
  position: absolute;
  inset: -1px;
  border: 1px solid currentColor;
  border-radius: inherit;
  animation: helios-ring-pulse 2.2s ease-out infinite;
}
.helios-stage-label {
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
}
.helios-stage-status {
  max-width: 100%;
  overflow: hidden;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.helios-output {
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-primary-foreground) 3%, transparent);
}
.helios-output-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-interactive-bg-hover);
}
.helios-output-body {
  padding: 13px 14px;
  animation: helios-content-in .25s ease both;
}
.helios-stage-summary {
  border-left: 2px solid color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 52%, transparent);
  border-radius: 0 var(--dsw-radius-sm) var(--dsw-radius-sm) 0;
  padding: 7px 10px;
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 4%, transparent);
}
.helios-finding-list {
  display: grid;
  gap: 7px;
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
}
.helios-finding {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  gap: 8px;
  align-items: start;
  border: 1px solid transparent;
  border-left-width: 3px;
  padding: 9px 11px;
  border-radius: var(--dsw-radius-sm);
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 82%, transparent);
  line-height: 1.55;
  animation: helios-list-in .32s cubic-bezier(.2,.8,.2,1) both;
}
.helios-finding[data-severity='critical'],
.helios-finding[data-severity='high'] {
  border-left-color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  background: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 4%, var(--dsw-alias-bg-layer-1));
}
.helios-finding[data-severity='medium'] {
  border-left-color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-finding[data-severity='low'],
.helios-finding[data-severity='info'] {
  border-left-color: var(--dsw-alias-border-l3);
}
.helios-severity {
  border-radius: 6px;
  padding: 2px 5px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  text-align: center;
  font-size: 11px;
  font-weight: 600;
}
.helios-severity[data-severity='critical'],
.helios-severity[data-severity='high'] {
  background: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 10%, transparent);
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-severity[data-severity='medium'] {
  background: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 10%, transparent);
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-severity[data-severity='low'] {
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 9%, transparent);
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-finding-content {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.helios-finding-content code {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  overflow-wrap: anywhere;
  font-size: 11px;
}
.helios-finding-content .helios-finding-code {
  max-height: 260px;
  overflow: auto;
  margin: 5px 0 0;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  padding: 9px 11px;
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-primary);
  white-space: pre;
  overflow-wrap: normal;
  tab-size: 2;
  font: var(--dsw-font-markdown-code-block-small);
  line-height: 1.6;
}
.helios-finding-content .helios-finding-code code {
  color: inherit;
  overflow-wrap: normal;
  font: inherit;
}
.helios-markdown {
  max-height: min(480px, 60vh);
  max-height: min(480px, 60dvh);
  overflow: auto;
  overscroll-behavior: contain;
  margin-top: 8px;
  border-radius: var(--dsw-radius-md);
  padding: 12px 14px;
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.helios-themed .helios-markdown :where(h1, h2, h3, h4, h5, h6) {
  margin: 14px 0 7px;
  color: var(--dsw-alias-label-primary);
  font-weight: 650;
  line-height: 1.4;
}
.helios-themed .helios-markdown :where(h1) { font-size: 19px; }
.helios-themed .helios-markdown :where(h2) { font-size: 16px; }
.helios-themed .helios-markdown :where(h3) { font-size: 14px; }
.helios-themed .helios-markdown :where(h4, h5, h6) { font-size: 13px; }
.helios-themed .helios-markdown :where(h1, h2, h3, h4, h5, h6):first-child { margin-top: 0; }
.helios-themed .helios-markdown :where(p, li, blockquote) {
  color: var(--dsw-alias-label-secondary);
  line-height: 1.7;
}
.helios-summary-source {
  margin-top: 8px;
}
.helios-summary-source pre,
.helios-run-diagnostic {
  max-height: 300px;
  overflow: auto;
  border-radius: var(--dsw-radius-sm);
  padding: 10px;
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
  line-height: 1.65;
}
.helios-markdown-fallback {
  margin: 0;
  color: inherit;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
  line-height: 1.65;
}
.helios-markdown[data-markdown-factory='true'] > .helios-markdown-fallback {
  display: none;
}
/* DSH's Factory error boundary renders an empty marker. Keep an independent
   plaintext sibling so a registered-but-crashed Factory cannot hide the run's
   only complete artifact. */
.helios-markdown:has([data-factory-error]) > .helios-markdown-fallback {
  display: block;
}
.helios-markdown:has([data-factory-error]) > .helios-markdown-rendered {
  display: none;
}
.helios-finding-file {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
  overflow-wrap: anywhere;
  text-align: left;
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11px;
  cursor: pointer;
}
.helios-evidence {
  margin-top: 10px;
}
.helios-check-list {
  display: grid;
  gap: 8px;
  margin: 9px 0 0;
  padding: 0;
  list-style: none;
}
.helios-check-item {
  display: grid;
  gap: 5px;
  border-left: 2px solid var(--dsw-alias-border-l3);
  padding: 7px 10px;
  background: var(--dsw-alias-interactive-bg-hover);
}
.helios-check-item[data-status='passed'] {
  border-left-color: var(--helios-success-text, var(--dsw-alias-state-success-primary));
}
.helios-check-item[data-status='failed'] {
  border-left-color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-check-item[data-status='warning'] {
  border-left-color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-check-heading {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}
.helios-check-heading strong {
  font-weight: 600;
}
.helios-check-heading span {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-check-item code {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  overflow-wrap: anywhere;
  font-size: 11px;
}
.helios-check-item pre {
  max-height: 180px;
  overflow: auto;
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 11px;
  line-height: 1.55;
}
.helios-criteria-list {
  display: grid;
  gap: 9px;
  margin-top: 9px;
}
.helios-criterion {
  display: grid;
  gap: 6px;
  border-left: 2px solid var(--dsw-alias-border-l3);
  padding: 8px 10px;
  background: var(--dsw-alias-interactive-bg-hover);
}
.helios-criterion[data-status='met'] {
  border-left-color: var(--helios-success-text, var(--dsw-alias-state-success-primary));
}
.helios-criterion[data-status='unmet'] {
  border-left-color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-criterion[data-status='deferred'] {
  border-left-color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-criterion-heading {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 8px;
  align-items: start;
  font-size: 12px;
}
.helios-criterion-heading strong {
  font-weight: 500;
}
.helios-criterion-heading span {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-criterion ul {
  display: grid;
  gap: 4px;
  margin: 0;
  padding-left: 16px;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
.helios-criterion li span {
  margin-right: 5px;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-criterion li code {
  margin-right: 5px;
  overflow-wrap: anywhere;
}
.helios-notice {
  display: flex;
  align-items: flex-start;
  min-width: 0;
  overflow-wrap: anywhere;
  gap: 9px;
  border: 1px solid currentColor;
  border-radius: var(--dsw-radius-md);
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.6;
  animation: helios-content-in .25s ease both;
}
.helios-notice > * { min-width: 0; }
.helios-feedback {
  display: grid;
  gap: 7px;
  padding-top: 2px;
}
.helios-action-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 2px;
  /* Keep the decision controls visible once their natural position is reached. */
  position: sticky;
  z-index: 3;
  bottom: 0;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 94%, transparent);
  backdrop-filter: blur(10px);
}
.helios-spinner {
  width: 12px;
  height: 12px;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: helios-spin .7s linear infinite;
}`
