import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runNodeDefinition } from '../src/client/run-card.js'
import { makeRun } from './helpers.js'

function assemble(entries: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const require = createRequire(import.meta.url)
  const packageJson = require.resolve('@deepseek-ai/dsh-client-ui-conversation/package.json')
  const source = readFileSync(join(dirname(packageJson), 'lib', 'client.js'), 'utf8')
  let loaded: { ConversationNodeAssembler: new (...args: any[]) => any } | undefined
  const window = {
    __ModuleLoader__: {
      load(entry: { id: string; factory: (require: NodeRequire) => unknown }) {
        if (entry.id === '@deepseek-ai/dsh-client-ui-conversation') loaded = entry.factory(require) as typeof loaded
      },
    },
  }
  const globalWindow = globalThis as { window?: unknown }
  const previousWindow = globalWindow.window
  globalWindow.window = window
  try {
    new Function('window', source)(window)
  } finally {
    if (previousWindow === undefined) delete globalWindow.window
    else globalWindow.window = previousWindow
  }
  if (!loaded) throw new Error('Conversation client bundle did not register')
  const { ConversationNodeAssembler } = loaded
  const events = {
    entries: () => [runNodeDefinition],
    fallbackEntry: () => undefined,
    forEvent: () => new Set([{ definition: runNodeDefinition, match: runNodeDefinition.match.bind(runNodeDefinition) }]),
  }
  const assembler = new ConversationNodeAssembler(events, {
    entries: () => [{
      target: 'chat',
      create: () => ({
        empty: { nodes: [] },
        replace: (input: any) => ({ nodes: input.nodes }),
        apply: (input: any) => ({ nodes: input.upserts }),
      }),
    }],
  })
  assembler.replaceWindow(entries.map((event, index) => ({
    type: 'event',
    event: { seq: index + 1, time: index + 1, ...event },
  })) as never, false)
  assembler.activateTarget('chat')
  return (assembler.snapshot('chat') as { nodes: Array<Record<string, unknown>> }).nodes
}

function toolResult(run: ReturnType<typeof makeRun>): Record<string, unknown> {
  return { type: 'tool/result', data: { message: {
    toolCallId: 'call-start', source: { kind: 'tool', callId: 'call-start' }, isError: false,
    content: [{ type: 'text', text: JSON.stringify({ id: run.id, workflow: run.workflowId, currentStage: run.currentStage, status: run.status }) }],
  } } }
}

function commandDone(run: ReturnType<typeof makeRun>): Record<string, unknown> {
  return { type: 'command/done', data: { commandId: 'command-1', kind: 'success', text: `Started Helios run.\nRun: ${run.id}\nWorkflow: default` } }
}

describe('run card conversation assembly', () => {
  it('creates a card from only the public start tool result', () => {
    const run = makeRun()
    const nodes = assemble([toolResult(run)])
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toMatchObject({ kind: 'helios-run', data: { runId: run.id } })
  })

  it('creates a card from only the public slash command result', () => {
    const run = makeRun()
    const nodes = assemble([commandDone(run)])
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toMatchObject({ kind: 'helios-run', data: { runId: run.id } })
  })

  it('merges legacy records and public start results into one card', () => {
    const run = makeRun()
    const nodes = assemble([
      { type: 'plugin:helios/run', data: run },
      toolResult(run),
      commandDone(run),
    ])
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toMatchObject({ kind: 'helios-run', data: run })
  })
})
