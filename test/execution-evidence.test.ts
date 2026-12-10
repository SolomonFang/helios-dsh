import { describe, expect, it } from 'vitest'
import { bindPassedChecksToHost } from '../src/execution-evidence.js'
import { stageOutputSchema } from '../src/domain.js'

const output = () => stageOutputSchema.parse({
  outcome: 'passed',
  summary: 'passed',
  artifact: '# tests',
  checks: [{ name: 'unit', status: 'passed', command: 'pnpm test', output: 'model claims success' }],
})

const shellCall = (command = 'pnpm test', tool = 'bash') => ({
  type: 'tool/call',
  data: { callId: 'call-1', name: tool, arguments: JSON.stringify({ command }) },
})
const shellResult = (isError = false) => ({
  type: 'tool/result',
  data: { message: { toolCallId: 'call-1', isError, content: [] } },
})

describe('host-recorded test evidence', () => {
  it('binds a passing check to the matching successful shell call', () => {
    const result = bindPassedChecksToHost(output(), [shellCall(), shellResult()])
    expect(result.checks[0]?.verification).toEqual({ callId: 'call-1', tool: 'bash' })
  })

  it('rejects missing, mismatched, failed, and non-shell evidence', () => {
    expect(() => bindPassedChecksToHost(output(), [])).toThrow(/no successful host-recorded shell execution/)
    expect(() => bindPassedChecksToHost(output(), [shellCall('pnpm lint'), shellResult()])).toThrow(/pnpm test/)
    expect(() => bindPassedChecksToHost(output(), [shellCall(), shellResult(true)])).toThrow(/no successful/)
    expect(() => bindPassedChecksToHost(output(), [shellCall('pnpm test', 'read_file'), shellResult()])).toThrow(/no successful/)
  })

  it('requires a real command instead of accepting model output text', () => {
    const value = output()
    value.checks[0]!.command = undefined
    expect(() => bindPassedChecksToHost(value, [shellCall(), shellResult()])).toThrow(/missing command/)
  })
})
