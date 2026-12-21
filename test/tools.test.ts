import { execFileSync } from 'node:child_process'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { isHeliosStartAllowed, registerTools } from '../src/tools.js'
import { sessionCwd, type HeliosService } from '../src/runner.js'
import { makeExecution, makeRun } from './helpers.js'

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

describe('sessionCwd', () => {
  const session = (cwd: string) => ({ session: { id: 'session-cwd', header: { cwd } } }) as unknown as Agent
  const projection = (get: () => string) => ({
    get: (name: string) => name === 'workingDirectory' ? { get } : undefined,
  }) as unknown as Context

  it('follows the committed working-directory change instead of the creation header', () => {
    expect(sessionCwd(projection(() => '/worktrees/run/repo'), session('/workspace'))).toBe('/worktrees/run/repo')
  })

  it('falls back to the header when no projection is provided', () => {
    expect(sessionCwd(context(), session('/workspace'))).toBe('/workspace')
  })

  it('falls back to the header when the projection throws', () => {
    expect(sessionCwd(projection(() => { throw new Error('unavailable') }), session('/workspace'))).toBe('/workspace')
  })
})


function toolHarness(cwd = '/workspace', autoDispatch = false) {
  const run = makeRun()
  run.stages.requirements!.history = [makeExecution(1, {
    output: { outcome: 'completed', summary: 'Requirements ready', artifact: '# Requirements', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
  })]
  const currentAgent = { session: { id: 'tool-session', header: { cwd, agentPreset: 'helios' } } } as unknown as Agent
  const liveAgents: Agent[] = [currentAgent]
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>()
  let projectedCwd: string | undefined
  const ctx = {
    subagents: { rootOf: (candidate: Agent) => candidate.session.id === 'nested' ? currentAgent : candidate },
    agents: {
      list: () => liveAgents,
      get: (id: unknown) => liveAgents.find(agent => String(agent.session.id) === String(id)),
    },
    tools: { include: () => () => {} },
    on: (event: string, handler: (...args: unknown[]) => unknown) => {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return () => {}
    },
    effect: (callback: () => unknown) => {
      const result = callback()
      return typeof result === 'function' ? result : () => {}
    },
    get: (name: string) => name === 'workingDirectory' && projectedCwd !== undefined
      ? { get: () => projectedCwd }
      : undefined,
  } as unknown as Context
  const service = {
    start: vi.fn(async () => run),
    get: vi.fn(async () => run),
    listRuns: vi.fn(async () => [run]),
    config: vi.fn(() => ({ agents: { requirements: { description: 'Requirements' } }, workflows: { default: { entry: 'requirements' } }, sources: ['test'] })),
    reviewRange: vi.fn(() => undefined),
    hasRunTarget: vi.fn(() => false),
    previewStart: vi.fn(async () => ({ id: 'preview-1', status: 'running', logs: '' })),
    previewStop: vi.fn(() => ({ id: 'preview-1', status: 'stopped', logs: '' })),
    previewList: vi.fn(() => []),
  } as unknown as HeliosService
  const registration = registerTools(ctx, service, { autoDispatch: () => autoDispatch })
  const execute = (name: string, args: unknown, agent: Agent | undefined = currentAgent) => {
    const definition = registration.tools.getAll().find(tool => tool.name === name)
    if (!definition) throw new Error(`Tool not registered for agent: ${name}`)
    return definition.execute(args as never, { agent } as never)
  }
  const visible = (name: string, agent = currentAgent) => registration.tools.getAll(agent as never).some(tool => tool.name === name)
  const setProjectedCwd = (value: string | undefined) => { projectedCwd = value }
  return { run, currentAgent, liveAgents, handlers, registration, service, execute, visible, sync: registration.sync, setProjectedCwd }
}

describe('registered Helios tools', () => {
  it('registers every public tool and forwards start, status, list and artifact arguments', async () => {
    const { run, currentAgent, registration, service, execute } = toolHarness()
    expect(registration.tools.getAll().map(tool => tool.name)).toEqual(['helios_git_diff', 'helios_start', 'helios_status', 'helios_list', 'helios_artifact', 'helios_preview'])

    const started = await execute('helios_start', { task: 'Deliver feature', role: 'backend', base_branch: 'main', workflow: 'default', mode: 'strict' }) as { id: string }
    expect(started.id).toBe(run.id)
    expect(service.start).toHaveBeenCalledWith(currentAgent, 'Deliver feature', 'default', 'strict', { role: 'backend', baseBranch: 'main' })
    await execute('helios_status', { run_id: run.id })
    expect(service.get).toHaveBeenCalledWith(currentAgent, run.id)
    expect(await execute('helios_list', { kind: 'runs' })).toMatchObject({ runs: [{ id: run.id }] })
    expect(await execute('helios_list', { kind: 'agents' })).toMatchObject({ sources: ['test'] })
    expect(await execute('helios_artifact', { stage: 'requirements', run_id: run.id })).toMatchObject({
      runId: run.id,
      stage: 'requirements',
      artifact: '# Requirements',
    })
    await expect(execute('helios_artifact', { stage: 'design', run_id: run.id })).rejects.toThrow('No artifact for stage design')
    expect(await execute('helios_preview', { action: 'start', repository_id: 'repo-1' })).toMatchObject({ id: 'preview-1' })
    expect(service.previewStart).toHaveBeenCalledWith(currentAgent, 'repo-1')
    expect(await execute('helios_preview', { action: 'stop', preview_id: 'preview-1' })).toMatchObject({ status: 'stopped' })
    expect(service.previewStop).toHaveBeenCalledWith(currentAgent, 'preview-1')
    expect(await execute('helios_preview', { action: 'list' })).toEqual({ previews: [] })
    expect(service.previewList).toHaveBeenCalledWith(currentAgent, undefined)
    await expect(execute('helios_preview', { action: 'start' })).rejects.toThrow('repository_id')
    await expect(execute('helios_status', {}, null as unknown as Agent)).rejects.toThrow('active agent')
  })

  it('uses the auto-dispatch setting and root-agent boundary for tool visibility', () => {
    const { currentAgent, visible, sync } = toolHarness('/workspace', false)
    expect(visible('helios_start')).toBe(true)
    expect(visible('helios_status')).toBe(true)
    expect(visible('helios_list')).toBe(true)
    expect(visible('helios_artifact')).toBe(true)
    expect(visible('helios_git_diff')).toBe(true)

    const ordinary = { session: { id: 'ordinary', header: { cwd: '/workspace', agentPreset: 'standard' } } } as unknown as Agent
    sync(ordinary)
    expect(visible('helios_start', ordinary)).toBe(false)
    const nested = { session: { id: 'nested', header: { cwd: '/workspace', agentPreset: 'standard' } } } as unknown as Agent
    sync(nested)
    expect(visible('helios_status', nested)).toBe(false)
  })

  it('forwards the requirement-card fields extracted by the AI before starting the run', async () => {
    const { currentAgent, service, execute } = toolHarness()
    await execute('helios_start', {
      task: '原始需求：支持解析波兰电子发票xml文件',
      role: 'frontend',
      base_branch: 'release/270115',
      requirement_id: 'er-212158',
      iteration_id: '270115',
      requirement_title: '支持解析波兰电子发票xml文件-丁浩',
      platform: '中控 后端',
      workflow: 'default',
      mode: 'standard',
    })
    expect(service.start).toHaveBeenLastCalledWith(currentAgent, '原始需求：支持解析波兰电子发票xml文件', 'default', 'standard', {
      role: 'frontend',
      baseBranch: 'release/270115',
      requirementId: 'er-212158',
      iterationId: '270115',
      title: '支持解析波兰电子发票xml文件-丁浩',
      platform: '中控 后端',
    })
  })

  it('requires the user role and base branch in the helios_start schema', async () => {
    const { execute } = toolHarness()
    await expect(execute('helios_start', { task: 'Deliver feature', base_branch: 'main' })).rejects.toThrow(/role/)
    await expect(execute('helios_start', { task: 'Deliver feature', role: 'frontend' })).rejects.toThrow(/base_branch/)
  })

  it('allows ordinary modes to dispatch only when auto-dispatch is enabled', () => {
    const { currentAgent, visible, sync } = toolHarness('/workspace', true)
    const ordinary = { session: { id: 'ordinary', header: { cwd: currentAgent.session.header.cwd, agentPreset: 'standard' } } } as unknown as Agent
    sync(ordinary)
    expect(visible('helios_start', ordinary)).toBe(true)
  })

  it('recomputes visibility when an agent is created, its preset changes, or a step starts', async () => {
    const { liveAgents, handlers, registration, visible } = toolHarness()
    const header = { cwd: '/workspace', agentPreset: 'standard' }
    const ordinary = { session: { id: 'ordinary', header } } as unknown as Agent
    liveAgents.push(ordinary)
    for (const handler of handlers.get('agent/created') ?? []) handler({ agent: ordinary })
    expect(visible('helios_start', ordinary)).toBe(false)

    header.agentPreset = 'helios'
    for (const handler of handlers.get('session/event') ?? []) {
      handler({ id: 'ordinary' }, { type: 'agent-preset/selected' })
    }
    expect(visible('helios_start', ordinary)).toBe(true)

    header.agentPreset = 'standard'
    const decision = { kind: 'continue' }
    for (const handler of handlers.get('agent/pre-step') ?? []) {
      await expect(handler(
        { agent: ordinary, signal: new AbortController().signal },
        async () => decision,
      )).resolves.toBe(decision)
    }
    expect(visible('helios_start', ordinary)).toBe(false)
    const rendered = registration.tools.getAll()[0]!.output.render({}, { ok: true })
    expect(rendered).toEqual([{ type: 'text', text: '{\n  "ok": true\n}' }])
  })

  it('recomputes visibility when the session workspace root changes', () => {
    const { liveAgents, handlers, visible, service, sync, setProjectedCwd } = toolHarness()
    const nested = { session: { id: 'nested', header: { cwd: '/workspace', agentPreset: 'standard' } } } as unknown as Agent
    liveAgents.push(nested)
    sync(nested)
    expect(visible('helios_git_diff', nested)).toBe(false)

    vi.mocked(service.hasRunTarget).mockImplementation((_agent, cwd) => cwd === '/worktree')
    setProjectedCwd('/worktree')
    for (const handler of handlers.get('session/event') ?? []) {
      handler({ id: 'nested' }, { type: 'workspace-root/change' })
    }
    expect(visible('helios_git_diff', nested)).toBe(true)
  })
})


describe('helios_git_diff execution', () => {
  it('returns the real workspace diff without modifying the repository', async () => {
    const temp = mkdtempDisposableSync(join(tmpdir(), 'helios-tool-diff-'))
    try {
      const cwd = temp.path
      const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
      git('init', '-q')
      writeFileSync(join(cwd, 'app.txt'), 'before\n')
      git('add', 'app.txt')
      git('-c', 'user.name=Helios', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline')
      writeFileSync(join(cwd, 'app.txt'), 'after\n')
      const { currentAgent, service, execute } = toolHarness(cwd)

      const result = await execute('helios_git_diff', {}) as { head: string; status: string; diff: string; complete: boolean }
      expect(result.head).toBe(git('rev-parse', 'HEAD'))
      expect(result.status).toContain('M app.txt')
      expect(result.diff).toContain('+after')
      expect(result.complete).toBe(true)
      expect(service.reviewRange).toHaveBeenCalledWith(currentAgent)
      expect(git('status', '--porcelain')).toBe('M app.txt')
    } finally {
      temp.remove()
    }
  })
})
