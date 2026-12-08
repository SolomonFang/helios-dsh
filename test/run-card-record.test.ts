import { describe, expect, it } from 'vitest'
import { runNodeDefinition } from '../src/client/run-card.js'
import { makeRun } from './helpers.js'

const event = (data: unknown) => ({ type: 'plugin:helios/run', data }) as never

describe('run card replay', () => {
  it('matches only records with a string id', () => {
    expect(runNodeDefinition.match(event({ id: 1 }))).toBeNull()
    expect(runNodeDefinition.match(event(null))).toBeNull()
    const run = makeRun()
    expect(runNodeDefinition.match(event(run))).toEqual({ id: run.id, role: 'start' })
  })

  it('returns null instead of throwing for a malformed record', () => {
    const malformed = { id: 'broken' }
    expect(runNodeDefinition.start({} as never, { event: event(malformed) } as never, {} as never)).toBeNull()
    expect(runNodeDefinition.update({} as never, { event: event(malformed) } as never)).toBeNull()
  })
})
