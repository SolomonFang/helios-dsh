import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it } from 'vitest'
import {
  runBeforeStageHooks,
  runIntakeHooks,
  type BeforeStageHook,
  type IntakeHook,
  type IntakeHookContext,
} from '../src/intake/hooks.js'
import { defaultBeforeStageHooks } from '../src/policy/before-stage-hooks.js'
import { defaultIntakeHooks } from '../src/policy/intake-hooks.js'
import { loadResolvedConfig } from '../src/config.js'
import { HeliosService } from '../src/runner.js'
import { approveProjectConfig, stageReply, startTestRun } from './helpers.js'
import type { RunSnapshot } from '../src/domain.js'

describe('intake and before-stage hook pipelines', () => {
  it('runs hooks sequentially and stops on the first thrown error', async () => {
    const order: string[] = []
    await expect(runIntakeHooks([
      { name: 'a', run: async () => { order.push('a') } },
      { name: 'b', run: () => { order.push('b'); throw new Error('stop') } },
      { name: 'c', run: () => { order.push('c') } },
    ], {} as IntakeHookContext)).rejects.toThrow('stop')
    expect(order).toEqual(['a', 'b'])

    const stageOrder: string[] = []
    await expect(runBeforeStageHooks([
      { name: 'x', run: () => { stageOrder.push('x') } },
      { name: 'y', run: async () => { stageOrder.push('y') } },
    ], {} as never)).resolves.toBeUndefined()
    expect(stageOrder).toEqual(['x', 'y'])
  })

  it('exposes default hook names in deterministic order', () => {
    expect(defaultIntakeHooks().map(hook => hook.name)).toEqual([
      'requirement-identity',
      'requirement-package',
      'external-context',
    ])
    expect(defaultBeforeStageHooks().map(hook => hook.name)).toEqual(['environment-preflight', 'prd-revision-watch'])
  })

  it('default requirement-identity hook enforces identity.require without external commands', async () => {
    const hooks = defaultIntakeHooks()
    const config = loadResolvedConfig(mkdtempSync(join(tmpdir(), 'helios-hook-cfg-')))
    const strict = { ...config, identity: { ...config.identity, require: true } }
    const context: IntakeHookContext = {
      task: 'no card numbers here',
      baseBranch: 'main',
      workspace: '/tmp',
      config: strict,
      language: 'zh',
      intake: undefined,
    }
    await expect(hooks[0]!.run(context)).rejects.toThrow('无法从任务文本解析需求号与迭代号')
  })
})

describe('HeliosService custom intake and before-stage hooks', () => {
  let root = ''
  let service: HeliosService | undefined
  let previousHome: string | undefined

  afterEach(async () => {
    await service?.close()
    service = undefined
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (root) rmSync(root, { recursive: true, force: true })
  })

  function setupWorkspace(extraYaml: string): { workspace: string; agent: Agent; labels: string[] } {
    root = mkdtempSync(join(tmpdir(), 'helios-intake-hooks-'))
    const workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
    writeFileSync(join(workspace, '.helios.yml'), `agents:\n  dev:\n    description: Dev\n    preset: custom-preset\n${extraYaml}`)
    approveProjectConfig(workspace)
    const labels: string[] = []
    const agent = {
      session: { id: 'session-hooks', header: { cwd: workspace, agentPreset: 'standard' }, snapshotEvents: () => [] },
    } as unknown as Agent
    return { workspace, agent, labels }
  }

  function makeService(agent: Agent, options: { intakeHooks?: readonly IntakeHook[]; beforeStageHooks?: readonly BeforeStageHook[] }): { labels: string[] } {
    const ctx = new Context()
    const labels: string[] = []
    ctx.provide('subagents', {
      rootOf: () => agent,
      startActivation: async (opts: { label: string }) => {
        labels.push(opts.label)
        return {
          childId: `child-${labels.length}`,
          result: Promise.resolve({
            stopReason: 'completed',
            output: stageReply({ outcome: 'completed', summary: 'done', artifact: '# done', acceptanceCriteria: [{ id: 'AC-1', text: 'ok', status: 'met', evidence: [{ kind: 'code', detail: 'ok', reference: 'src/a.ts' }] }] }),
          }),
          dispose: async () => {},
        }
      },
    } as unknown as Context['subagents'])
    service = new HeliosService(ctx, { isolationEnabled: () => false, maxConcurrentRuns: () => 1, ...options })
    return { labels }
  }

  it('skips all built-in external lookups with intakeHooks: [] even when YAML enables them', async () => {
    const { agent } = setupWorkspace(`
spec:
  enabled: true
  cli: missing-lark-cli-that-must-never-run
  onUnreadable: block
context:
  enabled: true
  command: ['missing-context-cli-must-never-run']
  onError: block
workflows:
  bare:
    entry: build
    stages:
      build:
        agent: dev
        kind: development
        outcomes: [completed]
        on:
          completed: '@complete'
`)
    const beforeSeen: string[] = []
    const { labels } = makeService(agent, {
      intakeHooks: [],
      beforeStageHooks: [{
        name: 'record-only',
        run: ctx => { beforeSeen.push(ctx.stageId) },
      }],
    })
    const started = await startTestRun(service!, agent, 'er-123456【260100】【APP】纯任务文本', 'bare')
    let final: RunSnapshot | undefined
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const current = await service!.get(agent, started.id)
      if (['completed', 'paused', 'failed'].includes(current.status)) {
        final = current
        break
      }
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(final?.status, final?.error).toBe('completed')
    expect(final?.identity).toBeUndefined()
    expect(final?.spec).toBeUndefined()
    expect(final?.externalContext).toBeUndefined()
    expect(beforeSeen).toEqual(['build'])
    expect(labels).toHaveLength(1)
  })

  it('runs custom intake hooks and lets a before-stage hook block child spawn', async () => {
    const { agent } = setupWorkspace(`
workflows:
  bare:
    entry: build
    stages:
      build:
        agent: dev
        kind: development
        outcomes: [completed]
        on:
          completed: '@complete'
`)
    const { labels } = makeService(agent, {
      intakeHooks: [{
        name: 'synthetic-identity',
        run: ctx => {
          ctx.identity = {
            requirementId: 'ER-TEST',
            iterationId: '260100',
            title: 'Synthetic',
            baselineCandidates: [],
            baselineBranch: ctx.baseBranch,
            warnings: ['synthetic intake warning'],
          }
        },
      }],
      beforeStageHooks: [{
        name: 'always-reject',
        run: () => { throw new Error('blocked by custom before-stage hook') },
      }],
    })
    const started = await startTestRun(service!, agent, 'synthetic task', 'bare')
    expect(started.identity?.requirementId).toBe('ER-TEST')
    expect(started.preflight?.warnings[0]).toBe('synthetic intake warning')
    let final: RunSnapshot | undefined
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const current = await service!.get(agent, started.id)
      if (current.status === 'paused' || current.status === 'failed') {
        final = current
        break
      }
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(final?.status).toBe('paused')
    expect(final?.error).toContain('blocked by custom before-stage hook')
    expect(labels).toEqual([])
  })
})
