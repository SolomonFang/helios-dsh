import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it } from 'vitest'
import type { AggregatedStageOutput } from '../src/aggregate.js'
import { runGatePipeline, type GateContext, type PolicyGate } from '../src/core/gate-pipeline.js'
import type { AgentDefinition, RunSnapshot } from '../src/domain.js'
import { defaultDeliveryGates, HeliosService } from '../src/runner.js'
import { approveProjectConfig, makeRun, stageReply, startTestRun } from './helpers.js'

const profile: AgentDefinition = {
  description: 'custom',
  instructions: '',
  preset: 'custom-preset',
  backend: 'spawn',
  timeoutMs: 600000,
}

function gateContext(run: RunSnapshot, stageId: string): GateContext {
  const aggregated = {
    output: {
      outcome: 'completed',
      summary: 'ok',
      artifact: '# ok',
      acceptanceCriteria: [],
      repositoryPaths: [],
      findings: [],
    },
    warnings: [],
  } as unknown as AggregatedStageOutput
  return {
    agent: {} as Agent,
    run,
    stageId,
    profile,
    designLike: false,
    aggregated,
    repositoryExecutions: [],
    language: 'zh',
    config: () => { throw new Error('config not needed') },
    refreshChanges: async () => {},
  }
}

describe('gate pipeline', () => {
  it('runs sync and async gates sequentially and stops on the first failure', async () => {
    const calls: string[] = []
    const gates: PolicyGate[] = [
      { name: 'first', run: async ctx => { await Promise.resolve(); calls.push(`first:${ctx.stageId}`) } },
      { name: 'second', run: ctx => { calls.push('second') } },
      { name: 'broken', run: () => { throw new Error('policy rejected') } },
      { name: 'never', run: () => { calls.push('never') } },
    ]
    await expect(runGatePipeline(gates, gateContext(makeRun(), 'build'))).rejects.toThrow('policy rejected')
    expect(calls).toEqual(['first:build', 'second'])
  })

  it('exposes default delivery gates in deterministic order', () => {
    expect(defaultDeliveryGates().map(gate => gate.name)).toEqual([
      'design-coverage',
      'review-cross-check',
      'contract',
      'requirements-checklist',
      'design-consistency',
      'review-gaps',
      'principles',
    ])
  })
})

describe('HeliosService custom gates', () => {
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

  it('runs an injected gate pipeline on a YAML workflow using declared stage kind', async () => {
    root = mkdtempSync(join(tmpdir(), 'helios-gates-'))
    const workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
    writeFileSync(join(workspace, '.helios.yml'), `
agents:
  intake:
    description: Intake
    preset: custom-preset
  builder:
    description: Build
    preset: custom-preset
workflows:
  custom:
    entry: intake
    stages:
      intake:
        agent: intake
        kind: requirements
        outcomes: [completed]
        on:
          completed: build
      build:
        agent: builder
        kind: development
        outcomes: [completed]
        on:
          completed: '@complete'
`)
    approveProjectConfig(workspace)

    const seen: string[] = []
    const customGates: PolicyGate[] = [{
      name: 'audit-stage',
      run: context => {
        seen.push(`${context.stageId}:${context.designLike}:${context.profile.preset}`)
        if (context.stageId === 'intake') context.aggregated.output.summary = 'audited'
      },
    }]

    const ctx = new Context()
    const agent = {
      session: { id: 'session-gates', header: { cwd: workspace, agentPreset: 'standard' }, snapshotEvents: () => [] },
    } as unknown as Agent
    const labels: string[] = []
    ctx.provide('subagents', {
      rootOf: () => agent,
      startActivation: async (options: { label: string }) => {
        labels.push(options.label)
        const reply = options.label.startsWith('intake')
          ? { outcome: 'completed', summary: 'intake done', artifact: '# intake', acceptanceCriteria: [{ id: 'AC-1', text: 'works', status: 'pending', evidence: [] }], repositoryPaths: [] }
          : { outcome: 'completed', summary: 'build done', artifact: '# build', acceptanceCriteria: [{ id: 'AC-1', text: 'works', status: 'met', evidence: [{ kind: 'code', detail: 'ok', reference: 'feature.ts' }] }] }
        return {
          childId: `child-${labels.length}`,
          result: Promise.resolve({ stopReason: 'completed', output: stageReply(reply) }),
          dispose: async () => {},
        }
      },
    } as unknown as Context['subagents'])

    service = new HeliosService(ctx, {
      gates: [...defaultDeliveryGates(), ...customGates],
      isolationEnabled: () => false,
      maxConcurrentRuns: () => 1,
    })

    const started = await startTestRun(service, agent, 'do a thing', 'custom')
    let final: RunSnapshot | undefined
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const current = await service.get(agent, started.id)
      if (current.status === 'completed' || current.status === 'paused' || current.status === 'failed') {
        final = current
        break
      }
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(final?.status, final?.error).toBe('completed')
    expect(seen).toEqual(['intake:false:custom-preset', 'build:false:custom-preset'])
    expect(final?.stages.intake?.history[0]?.output?.summary).toBe('audited')
    expect(final?.stages.intake?.status).toBe('completed')
    expect(final?.currentStage).toBe('build')
  })
})
