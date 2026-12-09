import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import type { Context } from '@deepseek-ai/cordis'
import { registerCommands } from '../src/commands.js'
import type { HeliosService } from '../src/runner.js'
import { makeRun } from './helpers.js'

type Handler = (input: { agent: Agent; rawInput: string }) => Promise<CommandResult>

function harness() {
  const calls: Array<{ method: string; args: unknown[] }> = []
  let handler: Handler | undefined
  const ctx = {
    commands: {
      register: (definition: { handler: Handler }) => { handler = definition.handler },
    },
  } as unknown as Context
  const agent = { session: { id: 'session-commands', header: { cwd: '/workspace' } } } as unknown as Agent
  const method = (name: string, result?: unknown) => (...args: unknown[]) => {
    calls.push({ method: name, args })
    return Promise.resolve(result)
  }
  const service = {
    start: method('start', makeRun()),
    get: method('get', makeRun()),
    listRuns: method('listRuns', []),
    listAllRuns: method('listAllRuns', []),
    listAllRunItems: method('listAllRunItems', []),
    attentionCount: method('attentionCount', 0),
    inspectRun: method('inspectRun', makeRun()),
    approve: method('approve', makeRun()),
    reject: method('reject', makeRun()),
    pause: method('pause', makeRun()),
    resume: method('resume', makeRun()),
    retry: method('retry', makeRun()),
    cancel: method('cancel', makeRun()),
    delete: method('delete', makeRun()),
    apply: method('apply', makeRun()),
    discard: method('discard', makeRun()),
    rebase: method('rebase', makeRun()),
    merge: method('merge', makeRun()),
    fix: method('fix', makeRun()),
    abort: method('abort', makeRun()),
    refreshChanges: method('refreshChanges', makeRun()),
    config: method('config', { repositoryRoots: [], agents: {}, workflows: {}, sources: [] }),
  } as unknown as HeliosService
  registerCommands(ctx, service)
  if (!handler) throw new Error('command handler was not registered')
  const run = (rawInput: string): Promise<CommandResult> => handler!({ agent, rawInput: rawInput.replace(/^\/helios\s+/, '') })
  return { run, calls, agent }
}

describe('/helios command parsing', () => {
  it('pins the current run and forwards feedback', async () => {
    const { run, calls, agent } = harness()
    await run('/helios approve looks good')
    await run('/helios approve --run run-2 looks good')
    await run('/helios reject please revert the --run flag')
    await run('/helios resume --run run-3 --allow-original block-1')
    await run('/helios cancel run-4')
    expect(calls).toEqual([
      { method: 'approve', args: [agent, undefined, 'looks good'] },
      { method: 'approve', args: [agent, 'run-2', 'looks good'] },
      { method: 'reject', args: [agent, 'please revert the --run flag', undefined] },
      { method: 'resume', args: [agent, '--allow-original block-1', 'run-3'] },
      { method: 'cancel', args: [agent, 'run-4'] },
    ])
  })

  it('parses run options before the task', async () => {
    const { run, calls, agent } = harness()
    await run('/helios run --mode fast add login')
    await run('/helios run --workflow secure-delivery harden auth')
    expect(calls).toEqual([
      { method: 'start', args: [agent, 'add login', 'default', 'fast'] },
      { method: 'start', args: [agent, 'harden auth', 'secure-delivery', undefined] },
    ])
  })

  it('validates list filters and renders JSON', async () => {
    const { run, calls } = harness()
    const result = await run('/helios runs --all --attention --status paused --mode strict --json')
    expect(result.kind).toBe('success')
    expect(JSON.parse(result.kind === 'success' ? (result.text ?? '{}') : '{}')).toEqual({ runs: [], attentionCount: 0 })
    expect(calls[0]?.method).toBe('listAllRunItems')
    expect(calls[0]?.args[1]).toEqual({ status: 'paused', mode: 'strict', attention: true })
    const invalid = await run('/helios runs --all --status nope')
    expect(invalid.kind).toBe('error')
  })

  it('rejects unknown actions with help', async () => {
    const { run } = harness()
    const result = await run('/helios nope')
    expect(result.kind).toBe('error')
    expect(result.kind === 'error' ? result.text : '').toContain('Unknown action: nope')
  })
})
