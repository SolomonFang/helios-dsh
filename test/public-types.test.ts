import { describe, expect, it } from 'vitest'
import type { HeliosRunCard as PublicCard, HeliosSettings as PublicSettings } from '../src/client/public.js'
import type { HeliosRunCard as ImplCard } from '../src/client/run-card.js'
import type { HeliosSettings as ImplSettings } from '../src/client/settings.js'

type PublicCardProps = Parameters<typeof PublicCard>[0]
type ImplCardProps = Parameters<typeof ImplCard>[0]
type PublicSettingsProps = Parameters<typeof PublicSettings>[0]
type ImplSettingsProps = Parameters<typeof ImplSettings>[0]

// Compile-time only: a caller holding the public props must be able to render
// the implementation, so a signature change on either side fails `pnpm
// typecheck`. The reverse direction is not asserted because the implementation
// also accepts internal snapshot types.
const implementationAcceptsPublic = (props: PublicCardProps): ImplCardProps => props
const settingsImplementationAcceptsPublic = (props: PublicSettingsProps): ImplSettingsProps => props

describe('public client type facade', () => {
  it('matches the card and settings implementations', () => {
    expect(typeof implementationAcceptsPublic).toBe('function')
    expect(typeof settingsImplementationAcceptsPublic).toBe('function')
  })
})
