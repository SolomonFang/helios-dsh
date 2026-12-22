export const sessionInputStyles = `
.helios-start-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  padding: 6px 2px;
  color: var(--dsw-alias-label-secondary, #5c6370);
  font-size: 12px;
  line-height: 20px;
}
.helios-start-bar,
.helios-start-bar * {
  box-sizing: border-box;
}
.helios-start-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.helios-start-label {
  color: var(--dsw-alias-label-tertiary, #7a8190);
}
.helios-start-select {
  max-width: 240px;
  min-height: 28px;
  padding: 2px 8px;
  border: 1px solid var(--dsw-alias-border-default, #d5d8df);
  border-radius: 6px;
  background: var(--dsw-alias-background-primary, #fff);
  color: var(--dsw-alias-label-primary, #23272f);
  font: inherit;
}
.helios-start-refresh {
  min-width: 26px;
  min-height: 26px;
  border: 1px solid var(--dsw-alias-border-default, #d5d8df);
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.helios-start-attention {
  color: var(--dsw-alias-warning, #b45309);
  font-weight: 600;
}
.helios-start-status {
  color: var(--dsw-alias-label-tertiary, #7a8190);
}
.helios-start-error {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-danger, #c0392b);
}
`
