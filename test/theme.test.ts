import { describe, expect, it } from 'vitest'
import { themedControlStyles } from '../src/client/theme.js'
import { baseStyles } from '../src/client/styles/base.js'
import { deliveryStyles } from '../src/client/styles/delivery.js'
import { runCardStyles } from '../src/client/styles/run-card.js'
import { runCenterDetailStyles } from '../src/client/styles/run-center-detail.js'
import { runCenterListStyles } from '../src/client/styles/run-center-list.js'
import { settingsStyles } from '../src/client/styles/settings.js'
import { sessionModeStyles } from '../src/client/styles/session-mode.js'

describe('themed control styles', () => {
  it('keeps each surface style in its own module', () => {
    expect(baseStyles).toContain('.helios-themed {')
    expect(settingsStyles).toContain('.helios-settings-hero {')
    expect(runCardStyles).toContain('.helios-run-card {')
    expect(runCenterListStyles).toContain('.helios-run-center-header {')
    expect(runCenterDetailStyles.length).toBeGreaterThan(10_000)
    expect(deliveryStyles).toContain('.helios-changes {')
    expect(deliveryStyles).toContain('.helios-integration-notice {')
  })

  it('keeps the session delivery mode selector borderless and content-sized', () => {
    expect(sessionModeStyles).toMatch(/\.helios-session-mode-select\s*\{[^}]*border:\s*0;/s)
    expect(sessionModeStyles).toMatch(/\.helios-session-mode-select\s*\{[^}]*field-sizing:\s*content;/s)
    expect(sessionModeStyles).not.toMatch(/\.helios-session-mode-select\s*\{[^}]*border:\s*1px/s)
  })

  it('makes the sidebar diff a bounded flex scroll area', () => {
    expect(deliveryStyles).toMatch(/\.helios-diff-pane\s*\{[^}]*height:\s*100%/s)
    expect(deliveryStyles).toMatch(/\.helios-diff-pane \.helios-diff-body\s*\{[^}]*flex:\s*1 1 auto/s)
    expect(deliveryStyles).toMatch(/\.helios-diff-body\s*\{[^}]*overflow:\s*auto/s)
  })

  it('clips decorative run-card overflow without creating a scroll container', () => {
    expect(themedControlStyles).toMatch(/\.helios-run-card\s*\{[^}]*overflow: clip;/)
  })

  it('includes root and pseudo elements in reduced-motion handling', () => {
    const reducedMotion = themedControlStyles.slice(themedControlStyles.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reducedMotion).toContain('.helios-themed,')
    expect(reducedMotion).toContain('.helios-themed::before,')
    expect(reducedMotion).toContain('.helios-themed::after,')
  })

  it('provides 44px mobile targets for primary controls', () => {
    const mobile = themedControlStyles.slice(themedControlStyles.indexOf('@media (max-width: 560px)'))
    expect(mobile).toContain('min-height: 44px;')
    expect(mobile).toContain('min-height: 44px !important;')
  })
})
