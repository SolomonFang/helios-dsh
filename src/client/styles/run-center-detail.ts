/** CSS rules for the Helios run center detail surface. */
export const runCenterDetailStyles = `
.helios-run-center-detail-backdrop {
  position: fixed;
  z-index: 100;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--dsw-alias-bg-mask-3);
}
.helios-run-center-detail {
  position: relative;
  width: min(920px, 100%);
  max-height: 90vh;
  overflow: auto;
  overscroll-behavior: contain;
  outline: none;
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-bg-base);
  box-shadow: 0 24px 80px color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent);
}
.helios-run-center-detail > .helios-pilot-records {
  margin: 12px 16px 0;
}
.helios-run-center-detail-close {
  position: sticky;
  z-index: 5;
  top: 12px;
  float: right;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  margin: 12px 12px -42px 0;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
@media (max-width: 760px) {
  .helios-run-center {
    padding: 14px;
  }
  .helios-run-center-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .helios-run-center-filters button {
    grid-column: 1 / -1;
  }
  .helios-run-center-filters button,
  .helios-run-center-filters select,
  .helios-run-center-filters input,
  .helios-run-center-header {
    min-height: 44px;
  }
  .helios-run-center-detail-close {
    width: 44px;
    height: 44px;
    margin-bottom: -56px;
  }
  .helios-run-center-detail .helios-run-header-actions {
    margin-right: 50px;
  }
  .helios-run-center-detail-backdrop {
    padding: 0;
  }
  .helios-run-center-detail {
    max-height: 100vh;
    max-height: 100dvh;
    border-radius: 0;
  }
}
.helios-run-center {
  gap: 18px;
  padding: 28px;
  background:
    radial-gradient(ellipse at 8% -10%, color-mix(in srgb, var(--dsw-alias-state-business-primary) 7%, transparent), transparent 42%),
    var(--dsw-alias-bg-base);
}
.helios-run-center-content {
  gap: 18px;
  container-type: inline-size;
}
.helios-run-center-hero {
  align-items: center;
  gap: 20px;
}
.helios-run-center-hero-copy {
  min-width: 0;
}
.helios-run-center-hero h2 {
  margin: 3px 0 6px;
  font-size: 26px;
  line-height: 34px;
  font-weight: 680;
  letter-spacing: -.025em;
}
.helios-run-center-hero p {
  max-width: 640px;
  font-size: 13px;
  line-height: 20px;
}
.helios-run-center-hero-actions {
  justify-content: flex-end;
  gap: 8px;
}
.helios-run-center-hero-actions button {
  min-height: 34px;
  border-radius: var(--dsw-radius-md);
  padding: 6px 12px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent);
}
.helios-run-center-hero-actions button.helios-run-center-back {
  border-color: color-mix(in srgb, var(--dsw-alias-button-primary-fill) 36%, transparent);
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
  box-shadow: 0 3px 12px color-mix(in srgb, var(--dsw-alias-button-primary-fill) 16%, transparent);
}
.helios-run-center-back svg {
  transform: rotate(180deg);
}
.helios-run-center-overview {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 20px;
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 72%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 72%, transparent);
  padding: 11px 0;
}
.helios-run-center-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 20px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
}
.helios-run-center-metrics span {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.helios-run-center-metrics span[data-kind]::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-run-center-metrics span[data-kind='attention'] {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-run-center-metrics span[data-kind='attention']::before {
  background: currentColor;
}
.helios-run-center-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.helios-run-center-filters select,
.helios-run-center-filters input {
  flex: 1 1 160px;
  max-width: 280px;
  min-width: 140px;
  border-radius: var(--dsw-radius-md);
  background: color-mix(in srgb, var(--dsw-specific-input-major) 86%, transparent);
}
.helios-run-center-filters input[type='search'] {
  flex-basis: 260px;
  max-width: 360px;
}
.helios-run-center-filters button {
  flex-shrink: 0;
  border-radius: var(--dsw-radius-md);
  background: color-mix(in srgb, var(--dsw-specific-input-major) 86%, transparent);
}
.helios-run-center-filters .helios-run-center-clear-filters {
  border-color: transparent;
  background: transparent;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
}
.helios-run-center-error,
.helios-run-center-move-feedback {
  position: sticky;
  z-index: 8;
  top: 0;
}
.helios-run-center-move-feedback {
  border-color: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 20%, transparent);
  background: color-mix(in srgb, var(--helios-business-text, var(--dsw-alias-state-business-primary)) 6%, transparent);
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-run-center-loading {
  margin: 0;
  padding: 24px 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  text-align: center;
  font-size: 12px;
}
.helios-run-center-scope {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  padding: 3px;
}
.helios-run-center-scope button {
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-sm);
  padding: 6px 12px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  cursor: pointer;
}
.helios-run-center-scope button[aria-pressed='true'] {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l2);
  font-weight: 620;
}
.helios-extra-filters,
.helios-evaluation-tools {
  display: grid;
  flex-basis: 100%;
  grid-column: 1 / -1;
  grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
  gap: 8px;
  min-width: 0;
}
.helios-run-center-filters .helios-extra-filters > *,
.helios-run-center-filters label select {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
.helios-run-center-filters label {
  display: grid;
  grid-template-columns: auto minmax(0, 320px);
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.helios-evaluation-tools button,
.helios-review-item {
  display: flex;
  gap: 5px;
  padding: 12px 14px;
  min-width: 0;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-secondary);
  text-align: start;
  overflow-wrap: anywhere;
  font: inherit;
  font-size: 12px;
  line-height: 1.55;
  cursor: pointer;
}
.helios-evaluation-tools button { flex-direction: column; }
.helios-evaluation-tools strong,
.helios-review-item strong {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
}
.helios-evaluation-tools button[aria-pressed='true'],
.helios-evaluation-tools button:hover:not(:disabled),
.helios-review-item:hover:not(:disabled) {
  border-color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 7%, var(--dsw-alias-bg-layer-1));
}
.helios-evaluation-tools button[aria-pressed='true'] strong,
.helios-review-item span { color: var(--helios-business-text, var(--dsw-alias-state-business-primary)); }
.helios-review-queue { display: grid; gap: 8px; font-size: 12px; }
.helios-review-item, .helios-review-queue > div { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
.helios-review-item strong { flex: 1 1 220px; }
.helios-run-center-scope button:focus-visible,
.helios-evaluation-tools button:focus-visible,
.helios-review-item:focus-visible {
  outline: 2px solid var(--helios-business-text, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.helios-run-center-workbench,
.helios-run-center-rows {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 22px;
}
.helios-run-center-rows {
  gap: 8px;
  container-type: inline-size;
}
.helios-run-center-group-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 16px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  margin-bottom: 10px;
}
.helios-run-center-group-header h3 {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 15px;
}
.helios-run-center-card {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 92%, transparent);
  border-radius: 10px;
  padding: 13px;
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: 0 2px 5px color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent), inset 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-primary-foreground) 3%, transparent);
  animation: helios-list-in .26s cubic-bezier(.2,.8,.2,1) both;
  transition: border-color .18s ease, box-shadow .18s ease, transform .18s ease, opacity .18s ease;
}
.helios-run-center-card[data-attention='true'] {
  border-color: color-mix(in srgb, var(--helios-warning-text, var(--dsw-alias-state-warn-primary)) 40%, var(--dsw-alias-border-l2));
}
.helios-run-center-card[data-attention='true']::before {
  content: '';
  position: absolute;
  inset: 12px auto 12px -1px;
  width: 2px;
  border-radius: 2px;
  background: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-run-center-card-topline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  min-height: 20px;
}
.helios-run-center-card-topline time {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.helios-run-center-card-topline [data-risk='L4'],
.helios-run-center-card-topline [data-risk='L3'] {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
  font-weight: 620;
}
.helios-run-center-card-status {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
  font-size: 11px;
  line-height: 18px;
  font-weight: 620;
}
.helios-run-center-card-status > span {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 10%, transparent);
}
.helios-run-center-card-status[data-status='failed'],
.helios-run-center-card-status[data-status='pausedError'],
.helios-run-center-card-status[data-status='integrationFailed'] {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-run-center-card-status[data-status='waiting_approval'],
.helios-run-center-card-status[data-status='needsClarification'],
.helios-run-center-card-status[data-status='needsBaseline'],
.helios-run-center-card-status[data-status='needsVerification'],
.helios-run-center-card-status[data-status='integrationConflict'],
.helios-run-center-card-status[data-status='pending'] {
  color: var(--helios-warning-text, var(--dsw-alias-state-warn-primary));
}
.helios-run-center-card-status[data-status='applied'] {
  color: var(--helios-success-text, var(--dsw-alias-state-success-primary));
}
.helios-run-center-card-status[data-status='cancelled'],
.helios-run-center-card-status[data-status='discarded'],
.helios-run-center-card-status[data-status='paused'],
.helios-run-center-card-status[data-status='queued'] {
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
}
.helios-run-center-card-title {
  display: -webkit-box;
  overflow: hidden;
  min-width: 0;
  border: 0 !important;
  border-radius: 3px !important;
  padding: 0 !important;
  background: transparent !important;
  color: var(--dsw-alias-label-primary) !important;
  text-align: left;
  cursor: pointer;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.helios-run-center-card-title strong {
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.55;
  font-weight: 640;
}
.helios-run-center-card-context {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 12px;
  margin-top: 0;
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 12px;
  overflow-wrap: anywhere;
}
.helios-run-center-card-context span + span::before {
  content: '·';
  margin-right: 12px;
  color: var(--dsw-alias-border-l3);
}
.helios-run-center-card-summary,
.helios-run-center-card-error {
  display: -webkit-box;
  overflow: hidden;
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
  font-size: 11px;
  line-height: 1.65;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.helios-run-center-card-error {
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-run-center-card-reason {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
}
.helios-run-center-card [role='alert'] {
  display: block;
}
.helios-run-center-card-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.helios-run-center-card-actions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 34px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 7px;
  padding: 4px 8px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-3) 65%, transparent);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 580;
  cursor: pointer;
}
.helios-run-center-card-actions button:disabled {
  opacity: .42;
  cursor: not-allowed;
}
.helios-run-more summary {
  cursor: pointer;
  padding: 8px 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.helios-run-center-card-actions button.helios-primary-action {
  border-color: color-mix(in srgb, var(--dsw-alias-button-primary-fill) 28%, transparent);
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.helios-run-center-card-actions button.helios-danger-action {
  border-color: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 24%, transparent);
  background: color-mix(in srgb, var(--helios-error-text, var(--dsw-alias-state-error-primary)) 5%, transparent);
  color: var(--helios-error-text, var(--dsw-alias-state-error-primary));
}
.helios-run-center-card-actions .helios-run-center-card-open {
  margin-left: auto;
  border-color: transparent;
  background: transparent;
  color: var(--helios-business-text, var(--dsw-alias-state-business-primary));
}
.helios-run-center-card-open svg {
  transition: transform .18s ease;
}
.helios-run-related {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  min-width: 0;
}
.helios-run-related-history {
  margin-left: 10px;
  border-left: 2px solid var(--dsw-alias-border-l2);
  padding-left: 12px;
}
.helios-run-related-history > summary {
  min-height: 36px;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  font-size: 12px;
  line-height: 32px;
}
.helios-run-related-history > .helios-run-center-rows { margin-top: 8px; }
.helios-run-latest {
  border-radius: var(--dsw-radius-sm);
  padding: 1px 6px;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
  font-size: 11px;
}
@container (min-width: 840px) {
  .helios-run-center-card {
    grid-template-columns: minmax(0, 1fr) 310px;
    gap: 8px 20px;
  }
  .helios-run-center-card > * { grid-column: 1; }
  .helios-run-center-card > .helios-run-center-card-actions {
    grid-column: 2;
    grid-row: 1 / span 3;
    align-self: center;
    justify-content: flex-end;
  }
  .helios-run-center-card-actions .helios-run-center-card-open { margin-left: 0; }
}
@media (hover: hover) {
  .helios-run-center-card:hover {
    border-color: color-mix(in srgb, var(--dsw-alias-border-l3) 88%, transparent);
    box-shadow: 0 8px 22px color-mix(in srgb, var(--dsw-alias-label-primary) 10%, transparent);
    transform: translateY(-2px);
  }
  .helios-run-center-card-open:hover svg {
    transform: translateX(2px);
  }
  .helios-run-center-hero-actions button:hover:not(:disabled),
  .helios-run-center-filters button:hover:not(:disabled) {
    border-color: var(--dsw-alias-border-l3);
    color: var(--dsw-alias-label-primary);
  }
  .helios-run-center-hero-actions button.helios-run-center-back:hover:not(:disabled) {
    background: var(--dsw-alias-button-primary-hover);
    color: var(--dsw-alias-label-primary-foreground);
    transform: translateY(-1px);
  }
}
@media (max-width: 900px) {
  .helios-run-center-hero {
    align-items: flex-start;
  }
  .helios-run-center-hero-actions {
    justify-content: flex-start;
  }
}
@media (max-width: 760px) {
  .helios-run-center {
    gap: 14px;
    padding: 18px 14px;
  }
  .helios-run-center-content {
    gap: 14px;
  }
  .helios-run-center-hero h2 {
    font-size: 23px;
    line-height: 30px;
  }
  .helios-run-center-overview {
    align-items: flex-start;
  }
  .helios-run-center-filters {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .helios-run-center-filters select,
  .helios-run-center-filters input {
    width: 100%;
    max-width: none;
    min-width: 0;
  }
  .helios-run-center-filters button {
    grid-column: auto;
    min-width: 0;
  }
  .helios-run-center-scope button,
  .helios-run-center-card-actions button,
  .helios-run-center-hero-actions button {
    min-height: 44px;
    padding: 7px 10px;
    font-size: 11px;
  }
  .helios-run-more summary {
    display: flex;
    align-items: center;
    min-height: 44px;
  }
  .helios-markdown button {
    min-width: 44px !important;
    min-height: 44px !important;
  }
}
@container (max-width: 600px) {
  .helios-run-center-filters { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .helios-run-center-filters > input, .helios-run-center-filters > select, .helios-run-center-filters label {
    grid-column: 1 / -1;
    min-width: 0;
    max-width: none;
    width: 100%;
    box-sizing: border-box;
  }
  .helios-run-center-filters label, .helios-evaluation-tools { grid-template-columns: minmax(0, 1fr); }
  .helios-run-center-scope button, .helios-run-center-filters button { min-height: 44px; }
  .helios-run-center-scope { width: 100%; }
  .helios-run-center-scope button { flex: 1 1 auto; padding-inline: 8px; }
}
@media (hover: hover) {
  .helios-action-bar button:hover:not(:disabled) {
    transform: translateY(-2px);
    box-shadow: 0 5px 14px color-mix(in srgb, var(--dsw-alias-label-primary) 9%, transparent);
  }
  .helios-action-bar button:hover:not(:disabled) svg {
    transform: scale(1.12) rotate(-4deg);
  }
  .helios-link-button:hover:not(:disabled) svg:last-child {
    transform: translateX(2px);
  }
  .helios-workflow-item:hover > span:first-child {
    transform: translateY(-1px) scale(1.06);
  }
}
.helios-workflow-item > span:first-child {
  transition: transform .22s cubic-bezier(.2,.8,.2,1), background-color .2s ease;
}
@keyframes helios-card-in {
  from { opacity: 0; transform: translateY(7px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes helios-panel-in {
  from { opacity: 0; transform: translateX(5px); }
  to { opacity: 1; transform: translateX(0); }
}
@keyframes helios-list-in {
  from { opacity: 0; transform: translateY(6px) scale(.99); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes helios-ambient {
  0% { transform: translate3d(0, 0, 0) scale(.92); opacity: .55; }
  100% { transform: translate3d(-28px, 18px, 0) scale(1.12); opacity: 1; }
}
@keyframes helios-shimmer {
  0%, 30% { transform: translateX(-110%); }
  70%, 100% { transform: translateX(110%); }
}
@keyframes helios-connector-flow {
  to { background-position: -200% 0; }
}
@keyframes helios-generating {
  0%, 100% { opacity: .5; transform: scale(.92) rotate(0); }
  50% { opacity: 1; transform: scale(1.12) rotate(8deg); }
}
@keyframes helios-content-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes helios-status-in {
  0% { opacity: .25; transform: translateY(-3px) scale(.96); }
  100% { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes helios-stage-in {
  0% { opacity: .35; transform: scale(.72); }
  70% { transform: scale(1.08); }
  100% { opacity: 1; transform: scale(1); }
}
@keyframes helios-dot-pulse {
  0%, 100% { box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 12%, transparent); }
  50% { box-shadow: 0 0 0 5px color-mix(in srgb, currentColor 5%, transparent); }
}
@keyframes helios-ring-pulse {
  0% { opacity: .5; transform: scale(1); }
  75%, 100% { opacity: 0; transform: scale(1.55); }
}
@keyframes helios-spin {
  to { transform: rotate(360deg); }
}
@media (hover: hover) {
  .helios-themed button:hover:not(:disabled) {
    opacity: .88;
  }
  .helios-themed summary:hover {
    color: var(--dsw-alias-label-primary);
  }
  .helios-themed .helios-stage:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover) !important;
    transform: translateY(-1px);
  }
  .helios-themed .helios-workflow-item:hover,
  .helios-themed .helios-agent-details:hover {
    border-color: var(--dsw-alias-border-l3) !important;
    box-shadow: 0 5px 18px color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent);
  }
}
.helios-themed button:active:not(:disabled) {
  transform: translateY(1px);
}
@media (max-width: 560px) {
  .helios-run-card {
    gap: 13px !important;
    padding: 14px !important;
    border-radius: var(--dsw-radius-lg) !important;
  }
  .helios-run-card:has(.helios-action-bar) {
    padding-bottom: calc(86px + env(safe-area-inset-bottom)) !important;
  }
  .helios-run-center-detail .helios-run-card:has(.helios-action-bar) {
    padding-bottom: 14px !important;
  }
  .helios-run-center-detail .helios-run-header-actions {
    margin-right: 50px;
  }
  .helios-run-center-detail .helios-action-bar {
    bottom: 0;
  }
  .helios-run-header {
    align-items: flex-start !important;
  }
  .helios-run-header-actions {
    margin-left: auto;
  }
  .helios-run-title {
    font-size: 14px !important;
  }
  .helios-brand {
    width: 34px;
    height: 34px;
    border-radius: 10px;
  }
  .helios-stage-list {
    display: none;
  }
  .helios-mobile-stage {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
    gap: 10px;
    border: 1px solid var(--dsw-alias-border-l2);
    border-radius: var(--dsw-radius-md);
    padding: 10px 12px;
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .helios-mobile-stage-current,
  .helios-mobile-stage label {
    display: grid;
    align-content: center;
    gap: 4px;
    min-width: 0;
  }
  .helios-mobile-stage span {
    color: var(--helios-label-tertiary, var(--dsw-alias-label-tertiary));
    font-size: 10px;
    line-height: 15px;
  }
  .helios-mobile-stage strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    font-weight: 600;
  }
  .helios-mobile-stage select {
    width: 100%;
    min-height: 34px;
    border: 1px solid var(--dsw-alias-border-l3);
    border-radius: var(--dsw-radius-sm);
    padding: 5px 7px;
    background: var(--dsw-specific-input-major);
    color: var(--dsw-alias-label-primary);
    font: inherit;
    font-size: 11px;
  }
  .helios-output-header,
  .helios-output-body {
    padding-inline: 12px;
  }
  .helios-action-bar {
    position: sticky;
    z-index: 4;
    bottom: calc(72px + env(safe-area-inset-bottom));
    align-items: stretch;
    gap: 8px;
    border: 1px solid var(--dsw-alias-border-l2);
    border-radius: var(--dsw-radius-md);
    padding: 9px;
    background: color-mix(in srgb, var(--dsw-alias-bg-base) 92%, transparent);
    box-shadow: 0 -6px 20px color-mix(in srgb, var(--dsw-alias-bg-base) 72%, transparent);
    backdrop-filter: blur(16px);
  }
  .helios-action-bar > button {
    flex: 1 1 calc(50% - 4px);
    min-width: 120px;
  }
  .helios-action-bar > button:only-child {
    flex-basis: 100%;
  }
  .helios-settings-hero {
    padding: 16px;
  }
  .helios-settings-hero-main {
    align-items: flex-start !important;
  }
  .helios-switch {
    padding-inline: 9px;
  }
  .helios-tab {
    font-size: 12px;
  }
  .helios-workflow-item {
    align-items: flex-start !important;
  }
  .helios-workflow-item select {
    margin-left: 39px;
  }
  .helios-tab,
  .helios-switch,
  .helios-details > summary,
  .helios-agent-details > summary {
    min-height: 44px;
  }
  .helios-run-related-history > summary {
    min-height: 44px;
    line-height: 44px;
  }
  .helios-link-button {
    min-height: 44px !important;
  }
  .helios-themed select,
  .helios-action-bar > button,
  .helios-changes-actions > button,
  .helios-run-header-actions button,
  .helios-output-header button,
  .helios-settings-discard {
    min-height: 44px !important;
  }
}
@media (max-width: 380px) {
  .helios-tab {
    font-size: 11px;
  }
  .helios-tab .helios-button-content {
    gap: 4px;
  }
  .helios-action-bar > button {
    flex-basis: 100%;
  }
  .helios-meta {
    font-size: 11px;
  }
}`
