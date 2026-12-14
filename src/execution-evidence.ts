import type { StageOutput } from './domain.js'

interface ToolCall {
  callId: string
  tool: string
  command: string
  failed: boolean
  output?: string
  outputHash?: string
}

function shellTool(name: string): boolean {
  return /(?:^|[-_])(?:bash|pwsh|shell)(?:$|[-_])/i.test(name)
    || ['exec', 'execute_command', 'run_command', 'terminal'].includes(name.toLowerCase())
}

function commandOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const args = JSON.parse(value) as Record<string, unknown>
    for (const key of ['command', 'cmd', 'script', 'code']) {
      const command = args[key]
      if (typeof command === 'string' && command.trim()) return command.trim()
    }
  } catch {
    return undefined
  }
  return undefined
}

function toolCalls(events: ReadonlyArray<unknown>): ToolCall[] {
  const calls = new Map<string, Omit<ToolCall, 'failed' | 'output' | 'outputHash'>>()
  const results = new Map<string, Pick<ToolCall, 'failed' | 'output' | 'outputHash'>>()
  for (const event of events) {
    const record = event as { type?: unknown; data?: unknown }
    if (record?.type === 'tool/call') {
      const data = record.data as { callId?: unknown; name?: unknown; arguments?: unknown }
      if (typeof data.callId !== 'string' || typeof data.name !== 'string' || !shellTool(data.name)) continue
      const command = commandOf(data.arguments)
      if (command) calls.set(data.callId, { callId: data.callId, tool: data.name, command })
    } else if (record?.type === 'tool/result') {
      const data = record.data as { message?: { toolCallId?: unknown; isError?: unknown; content?: unknown; outputHash?: unknown } }
      const callId = data.message?.toolCallId
      if (typeof callId !== 'string') continue
      results.set(callId, {
        failed: data.message?.isError === true,
        ...(typeof data.message?.content === 'string' ? { output: data.message.content } : {}),
        ...(typeof data.message?.outputHash === 'string' ? { outputHash: data.message.outputHash } : {}),
      })
    }
  }
  return [...calls.values()].flatMap(call => {
    const result = results.get(call.callId)
    return result === undefined ? [] : [{ ...call, ...result }]
  })
}

export function bindPassedChecksToHost(output: StageOutput, events: ReadonlyArray<unknown>): StageOutput {
  const calls = toolCalls(events)
  for (const check of output.checks) {
    if (check.status !== 'passed') continue
    const command = check.command?.trim()
    const evidence = command
      ? calls.find(call => !call.failed && call.command === command)
      : undefined
    if (!evidence) {
      throw new Error(`Test check "${check.name}" has no successful host-recorded shell execution for command: ${command || '(missing command)'}.`)
    }
    check.verification = {
      callId: evidence.callId,
      tool: evidence.tool,
      ...(evidence.outputHash ? { outputHash: evidence.outputHash } : {}),
    }
    if (evidence.output) check.output = evidence.output
    else delete check.output
  }
  return output
}
