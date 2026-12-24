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

  it('derives a run reference from the standard start tool result', () => {
    const run = makeRun()
    const call = { type: 'tool/call', data: { callId: 'call-start', name: 'helios_start', arguments: '{}' } } as never
    const result = { type: 'tool/result', data: { message: {
      toolCallId: 'call-start', source: { kind: 'tool', callId: 'call-start' }, isError: false,
      content: [{ type: 'text', text: JSON.stringify({ id: run.id, workflow: run.workflowId, currentStage: run.currentStage, status: run.status }) }],
    } } } as never
    expect(runNodeDefinition.match(call)).toBeNull()
    expect(runNodeDefinition.match(result)).toEqual({ id: run.id, role: 'start' })
    expect(runNodeDefinition.start({} as never, { event: result } as never, {} as never)).toEqual({ runId: run.id })
    expect(runNodeDefinition.update({ state: { runId: '' } } as never, { event: result } as never)).toEqual({ runId: run.id })
  })

  it('derives a run reference from the public slash-command lifecycle', () => {
    const run = makeRun()
    const started = { type: 'command/run', data: { commandId: 'command-1', name: 'helios', args: ' run --role backend main' } } as never
    const done = { type: 'command/done', data: { commandId: 'command-1', kind: 'success', text: `Started Helios run.\nRun: ${run.id}\nWorkflow: default` } } as never
    expect(runNodeDefinition.match(started)).toBeNull()
    expect(runNodeDefinition.match(done)).toEqual({ id: run.id, role: 'start' })
    expect(runNodeDefinition.start({} as never, { event: done } as never, {} as never)).toEqual({ runId: run.id })
    expect(runNodeDefinition.update({ state: { runId: '' } } as never, { event: done } as never)).toEqual({ runId: run.id })
  })

  it('deduplicates legacy records and public start results by run id', () => {
    const run = makeRun()
    const result = { type: 'tool/result', data: { message: {
      toolCallId: 'call-start', source: { kind: 'tool', callId: 'call-start' }, isError: false,
      content: [{ type: 'text', text: JSON.stringify({ id: run.id, workflow: run.workflowId, currentStage: run.currentStage, status: run.status }) }],
    } } } as never
    expect(runNodeDefinition.match(event(run))).toEqual({ id: run.id, role: 'start' })
    expect(runNodeDefinition.match(result)).toEqual({ id: run.id, role: 'start' })
    expect(runNodeDefinition.update({ state: run } as never, { event: result } as never)).toBe(run)
  })
})
