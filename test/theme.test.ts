import { describe, expect, it } from 'vitest'
import { themedControlStyles } from '../src/client/theme.js'
import { baseStyles } from '../src/client/styles/base.js'
import { deliveryStyles } from '../src/client/styles/delivery.js'
import { runCardStyles } from '../src/client/styles/run-card.js'
import { runCenterDetailStyles } from '../src/client/styles/run-center-detail.js'
import { runCenterListStyles } from '../src/client/styles/run-center-list.js'
import { settingsStyles } from '../src/client/styles/settings.js'
import { sessionInputStyles } from '../src/client/styles/session-inputs.js'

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

  it('keeps the session start controls on the composer tool row geometry', () => {
    expect(sessionInputStyles).toMatch(/\.helios-start-chip\s*\{[^}]*height:\s*28px;/s)
    expect(sessionInputStyles).toMatch(/\.helios-start-chip\s*\{[^}]*background:\s*transparent;/s)
    expect(sessionInputStyles).not.toContain('.helios-start-bar {')
    expect(sessionInputStyles).toContain('.helios-start-select {')
    expect(sessionInputStyles).toContain("@container (max-width: 560px)")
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

  it('keeps session select, chip and status heights aligned on mobile', () => {
    const mobile = sessionInputStyles.slice(sessionInputStyles.indexOf('@media (max-width: 560px)'))
    expect(mobile).toMatch(/\.helios-start-chip,\s*\.helios-start-check,\s*\.helios-start-select\s*\{[^}]*height:\s*44px;[^}]*min-height:\s*44px;/s)
  })

  it('uses the same status tones for workflow and delivery outcomes', () => {
    expect(runCenterDetailStyles).toMatch(/\.helios-run-center-card-status\[data-status='integrationFailed'\][^{]*\{[^}]*--helios-error-text/s)
    for (const status of ['needsVerification', 'integrationConflict']) {
      expect(runCenterDetailStyles).toMatch(new RegExp(`\\.helios-run-center-card-status\\[data-status='${status}'\\][^{]*\\{[^}]*--helios-warning-text`, 's'))
    }
    expect(runCenterDetailStyles).toMatch(/\.helios-run-center-card-status\[data-status='discarded'\][^{]*\{[^}]*--helios-label-tertiary/s)
  })
})
