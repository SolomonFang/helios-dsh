import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { isHeliosStartAllowed } from '../src/tools.js'

const agent = (agentPreset?: string) => ({
  session: { id: 'session-tools', header: { agentPreset } },
}) as unknown as Agent

const context = (current?: string) => ({
  get: (name: string) => name === 'agentPresets' && current !== undefined ? { presetForSession: () => current } : undefined,
}) as unknown as Context

describe('helios_start exposure', () => {
  it('is available in the Helios delivery-chain mode', () => {
    expect(isHeliosStartAllowed(context(), agent('helios'), false)).toBe(true)
  })

  it('follows a mode switch even when the session header is stale', () => {
    expect(isHeliosStartAllowed(context('helios'), agent('standard'), false)).toBe(true)
    expect(isHeliosStartAllowed(context('standard'), agent('helios'), false)).toBe(false)
  })

  it('is hidden in ordinary modes unless auto-dispatch is enabled', () => {
    expect(isHeliosStartAllowed(context(), agent('standard'), false)).toBe(false)
    expect(isHeliosStartAllowed(context(), agent(undefined), false)).toBe(false)
    expect(isHeliosStartAllowed(context(), agent('standard'), true)).toBe(true)
  })

  it('does not treat a stage preset as the dispatch mode', () => {
    expect(isHeliosStartAllowed(context(), agent('helios-review'), false)).toBe(false)
  })
})
