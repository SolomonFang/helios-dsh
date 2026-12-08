import { describe, expect, it } from 'vitest'
import { themedControlStyles } from '../src/client/theme.js'

describe('themed control styles', () => {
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
