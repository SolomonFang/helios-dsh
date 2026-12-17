import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { autoDispatchText, type Config } from '../src/index.js'

type SessionId = Parameters<Context['agents']['get']>[0]
const sessionId = (value: string | undefined) => value as SessionId | undefined

const rootAgent = { session: { id: 'root' } } as unknown as Agent
const childAgent = { session: { id: 'child' } } as unknown as Agent

const context = {
  agents: {
    get: (id: string) => id === 'root' ? rootAgent : id === 'child' ? childAgent : undefined,
  },
  subagents: {
    rootOf: (agent: Agent) => agent === childAgent ? rootAgent : agent,
  },
} as unknown as Context

const config = (autoDispatch: boolean) => ({
  autoDispatch: { get: () => autoDispatch },
}) as unknown as Config

describe('auto-dispatch guidance', () => {
  it('is shown to the root session that owns helios_start', () => {
    const text = autoDispatchText(context, config(true), sessionId('root'))
    expect(text).toContain('helios_start')
    expect(text).toContain('selected per session')
    expect(text).toContain('otherwise omit mode')
    expect(text).toContain('Do not independently grade the task')
  })

  it('stays empty for stage subagents, unknown sessions, and disabled auto-dispatch', () => {
    expect(autoDispatchText(context, config(true), sessionId('child'))).toBe('')
    expect(autoDispatchText(context, config(true), sessionId('missing'))).toBe('')
    expect(autoDispatchText(context, config(true), undefined)).toBe('')
    expect(autoDispatchText(context, config(false), sessionId('root'))).toBe('')
  })
})
