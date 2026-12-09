import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { isHeliosStartAllowed } from '../src/tools.js'

const agent = (agentPreset?: string) => ({
  session: { id: 'session-tools', header: { agentPreset } },
}) as unknown as Agent

describe('helios_start exposure', () => {
  it('is available in the Helios delivery-chain mode', () => {
    expect(isHeliosStartAllowed(agent('helios'), false)).toBe(true)
  })

  it('is hidden in ordinary modes unless auto-dispatch is enabled', () => {
    expect(isHeliosStartAllowed(agent('standard'), false)).toBe(false)
    expect(isHeliosStartAllowed(agent(undefined), false)).toBe(false)
    expect(isHeliosStartAllowed(agent('standard'), true)).toBe(true)
  })

  it('does not treat a stage preset as the dispatch mode', () => {
    expect(isHeliosStartAllowed(agent('helios-review'), false)).toBe(false)
  })
})
