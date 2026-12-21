import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import type { Context } from '@deepseek-ai/cordis'
import { registerCommands } from '../src/commands.js'
import type { HeliosService } from '../src/runner.js'
import { makeExecution, makeRun } from './helpers.js'

type Handler = (input: { agent: Agent; rawInput: string }) => Promise<CommandResult>

function harness(cwd = '/workspace') {
  const calls: Array<{ method: string; args: unknown[] }> = []
  let handler: Handler | undefined
  const ctx = {
    commands: {
      register: (definition: { handler: Handler }) => { handler = definition.handler },
    },
  } as unknown as Context
  const agent = { session: { id: 'session-commands', header: { cwd } } } as unknown as Agent
  const method = (name: string, result?: unknown) => (...args: unknown[]) => {
    calls.push({ method: name, args })
    return Promise.resolve(result)
  }
  const completed = makeRun({ status: 'completed', currentStage: 'testing' })
  completed.stages.testing!.history = [makeExecution(1, {
    output: { outcome: 'passed', summary: 'All checks passed', artifact: '# Test artifact', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
  })]
  const service = {
    start: method('start', makeRun()),
    get: method('get', completed),
    listRuns: method('listRuns', []),
    listAllRuns: method('listAllRuns', []),
    listAllRunItems: method('listAllRunItems', []),
    attentionCount: method('attentionCount', 0),
    inspectRun: method('inspectRun', makeRun()),
    approve: method('approve', makeRun()),
    reject: method('reject', makeRun()),
    clarify: method('clarify', makeRun()),
    pause: method('pause', makeRun()),
    resume: method('resume', makeRun()),
    retry: method('retry', makeRun()),
    skip: method('skip', makeRun()),
    cancel: method('cancel', makeRun()),
    delete: method('delete', makeRun()),
    apply: method('apply', makeRun()),
    discard: method('discard', makeRun()),
    rebase: method('rebase', makeRun()),
    merge: method('merge', makeRun()),
    fix: method('fix', makeRun()),
    abort: method('abort', makeRun()),
    revalidate: method('revalidate', makeRun()),
    refreshBranches: method('refreshBranches', makeRun()),
    refreshChanges: method('refreshChanges', makeRun()),
    previewStart: method('previewStart', { id: 'preview-1', status: 'running', url: 'http://127.0.0.1:3000', logs: 'ready', command: ['npm', 'run', 'dev'] }),
    previewStop: (...args: unknown[]) => {
      calls.push({ method: 'previewStop', args })
      return { id: 'preview-1', status: 'stopped', command: ['npm', 'run', 'dev'] }
    },
    previewList: (...args: unknown[]) => {
      calls.push({ method: 'previewList', args })
      return [{ id: 'preview-1', status: 'running', url: 'http://127.0.0.1:3000', command: ['npm', 'run', 'dev'] }]
    },
    config: (...args: unknown[]) => {
      calls.push({ method: 'config', args })
      return {
        repositoryRoots: [],
        agents: { requirements: { description: 'Requirements', preset: 'helios-requirements', backend: 'spawn' } },
        workflows: { default: { entry: 'requirements', stages: { requirements: { agent: 'requirements', enabled: true } } } },
        sources: [],
      }
    },
    language: () => 'en',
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
    await run('/helios skip --run run-5 the test environment is unavailable')
    await run('/helios cancel run-4')
    expect(calls).toEqual([
      { method: 'approve', args: [agent, undefined, 'looks good'] },
      { method: 'approve', args: [agent, 'run-2', 'looks good'] },
      { method: 'reject', args: [agent, 'please revert the --run flag', undefined] },
      { method: 'resume', args: [agent, '--allow-original block-1', 'run-3'] },
      { method: 'skip', args: [agent, 'the test environment is unavailable', 'run-5'] },
      { method: 'cancel', args: [agent, 'run-4'] },
    ])
  })

  it('parses run options before the task', async () => {
    const { run, calls, agent } = harness()
    await run('/helios run --role frontend --branch release/260100 --mode fast add login')
    await run('/helios run --workflow secure-delivery --base-branch main --role backend harden auth')
    expect(calls).toEqual([
      { method: 'start', args: [agent, 'add login', 'default', 'fast', { role: 'frontend', baseBranch: 'release/260100' }] },
      { method: 'start', args: [agent, 'harden auth', 'secure-delivery', undefined, { role: 'backend', baseBranch: 'main' }] },
    ])
  })

  it('starts, stops and lists local previews', async () => {
    const { run, calls } = harness()
    const started = await run('/helios preview start repo-1')
    expect(started.kind).toBe('success')
    expect(started.text).toContain('http://127.0.0.1:3000')
    expect((await run('/helios preview stop preview-1')).text).toContain('stopped')
    expect((await run('/helios preview list')).text).toContain('preview-1')
    expect(calls.filter(call => call.method.startsWith('preview')).map(call => call.method)).toEqual(['previewStart', 'previewStop', 'previewList'])
  })

  it('requires role and base branch options before starting a run', async () => {
    const { run, calls } = harness()
    const missingRole = await run('/helios run --branch main add login')
    const missingBranch = await run('/helios run --role frontend add login')
    expect(missingRole.kind === 'error' ? missingRole.text : '').toContain('--role <frontend|backend|fullstack> --branch <local-branch>')
    expect(missingBranch.kind === 'error' ? missingBranch.text : '').toContain('--branch <local-branch>')
    expect(calls.filter(call => call.method === 'start')).toEqual([])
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

  it('routes every delivery control to its service method', async () => {
    const { run, calls } = harness()
    const actions = [
      ['approve --run run-1', 'approve'],
      ['reject --run run-1 revise', 'reject'],
      ['clarify --run run-1 {"CL-1":"default"}', 'clarify'],
      ['pause run-1', 'pause'],
      ['resume --run run-1 continue', 'resume'],
      ['retry --run run-1 retry', 'retry'],
      ['skip --run run-1 environment is broken', 'skip'],
      ['cancel run-1', 'cancel'],
      ['delete run-1', 'delete'],
      ['apply run-1', 'apply'],
      ['discard run-1', 'discard'],
      ['rebase run-1', 'rebase'],
      ['merge run-1', 'merge'],
      ['fix run-1', 'fix'],
      ['abort run-1', 'abort'],
      ['revalidate run-1', 'revalidate'],
      ['branches run-1', 'refreshBranches'],
      ['changes run-1', 'refreshChanges'],
    ] as const
    for (const [input, method] of actions) {
      const result = await run(`/helios ${input}`)
      expect(result.kind, `${input}: ${result.kind === 'error' ? result.text : ''}`).toBe('success')
      expect(calls.at(-1)?.method).toBe(method)
      const args = calls.at(-1)?.args ?? []
      const runId = method === 'approve' || method === 'rebase' ? args[1] : args.at(-1)
      expect(runId).toBe('run-1')
    }
  })

  it('forwards selected rebase branches', async () => {
    const { run, calls, agent } = harness()
    await run('/helios rebase --run run-1 main release')
    expect(calls.at(-1)).toEqual({ method: 'rebase', args: [agent, 'run-1', ['main', 'release']] })
  })

  it('renders status, run lists, configuration, artifacts and the result summary', async () => {
    const { run, calls } = harness()
    for (const input of [
      'status run-1',
      'runs',
      'runs --all',
      'attention',
      'inspect run-1 --json',
      'agents',
      'workflows',
      'artifact testing',
      'summary run-1',
    ]) {
      const result = await run(`/helios ${input}`)
      expect(result.kind, `${input}: ${result.kind === 'error' ? result.text : ''}`).toBe('success')
      expect(result.kind === 'success' ? result.text : '').toBeTruthy()
    }
    expect(calls.map(call => call.method)).toEqual([
      'get', 'listRuns', 'listAllRuns', 'listAllRunItems', 'attentionCount',
      'inspectRun', 'config', 'config', 'get', 'get',
    ])
  })
})

describe('/helios trust', () => {
  let root = ''
  const previousHome = process.env.DSH_HOME

  afterEach(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (root) rmSync(root, { recursive: true, force: true })
    root = ''
  })

  function project(yaml?: string): string {
    root = mkdtempSync(join(tmpdir(), 'helios-trust-command-'))
    process.env.DSH_HOME = join(root, 'home')
    const workdir = join(root, 'project')
    mkdirSync(workdir, { recursive: true })
    if (yaml !== undefined) writeFileSync(join(workdir, '.helios.yml'), yaml)
    return workdir
  }

  it('reports when the project has no config', async () => {
    const { run } = harness(project())
    const result = await run('/helios trust')
    expect(result.kind).toBe('success')
    expect(result.text).toContain('no .helios.yml')
  })

  it('lists declared commands as pending, then approved, then revoked', async () => {
    const workdir = project('context:\n  enabled: true\n  command: [python3, lookup.py]\n')
    const { run } = harness(workdir)

    const pending = await run('/helios trust')
    expect(pending.text).toContain('pending')
    expect(pending.text).toContain('context.command: python3 lookup.py')

    const accepted = await run('/helios trust --accept')
    expect(accepted.text).toContain('Approved these project commands')

    const listed = await run('/helios trust')
    expect(listed.text).toContain('approved')
    expect(listed.text).not.toContain('pending')

    await run('/helios trust --revoke')
    const revoked = await run('/helios trust')
    expect(revoked.text).toContain('pending')
  })

  it('reports agent definitions the project overrides', async () => {
    const workdir = project('spec:\n  cli: custom-cli\nagents:\n  development:\n    instructions: 按项目约定实现\n')
    const { run } = harness(workdir)
    const listed = await run('/helios trust')
    // The harness runs in English.
    expect(listed.text).toContain('not gated by approval')
    expect(listed.text).toContain('development: instructions')
  })

  it('rejects an unknown flag', async () => {
    const { run } = harness(project('spec:\n  cli: custom-cli\n'))
    const result = await run('/helios trust --frobnicate')
    expect(result.kind).toBe('error')
    expect(result.text).toContain('Usage: /helios trust')
  })
})
