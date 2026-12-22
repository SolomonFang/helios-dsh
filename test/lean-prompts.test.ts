import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadResolvedConfig } from '../src/config.js'
import type { RepositoryTarget, RunSnapshot } from '../src/domain.js'
import { LEAN_AGENT_INSTRUCTIONS, DEFAULT_AGENT_INSTRUCTIONS } from '../src/prompt-presets.js'
import { buildStagePrompt } from '../src/prompt.js'
import { HeliosService } from '../src/runner.js'
import { makeRun, startTestRun } from './helpers.js'

const ids = ['requirements', 'design', 'development', 'review', 'testing'] as const
const target: RepositoryTarget = { sourcePath: '/repo', path: '/repo', isolated: false }

describe('lean built-in instructions for minimal profile', () => {
  let root = ''
  let workspace = ''
  let home = ''
  let previousHome: string | undefined
  const services: HeliosService[] = []

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-lean-'))
    workspace = join(root, 'workspace')
    home = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(home, { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
  })

  afterEach(() => {
    for (const service of services.splice(0)) service.store.close()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  })

  it('swaps only built-in default instructions and restores them on team, preserving custom prompts', () => {
    writeFileSync(join(workspace, '.helios.yml'), `profile: minimal\nagents:\n  review:\n    instructions: 自定义评审提示词\n`)
    const minimal = loadResolvedConfig(workspace)
    for (const id of ids) {
      const expected = id === 'review' ? '自定义评审提示词' : LEAN_AGENT_INSTRUCTIONS.zh[id]
      expect(minimal.agents[id]?.instructions).toBe(expected)
    }
    expect(minimal.agents.requirements?.instructions).not.toContain('contract 必须符合')

    writeFileSync(join(workspace, '.helios.yml'), 'profile: team\n')
    const team = loadResolvedConfig(workspace)
    expect(team.agents.requirements?.instructions).toBe(DEFAULT_AGENT_INSTRUCTIONS.zh.requirements)

    writeFileSync(join(workspace, '.helios.yml'), 'profile: minimal\n')
    const enMinimal = loadResolvedConfig(workspace, undefined, 'en')
    expect(enMinimal.agents.design?.instructions).toBe(LEAN_AGENT_INSTRUCTIONS.en.design)
  })

  it('keeps custom instructions across global minimal inheritance', () => {
    writeFileSync(join(home, 'helios.yml'), 'profile: minimal\n')
    writeFileSync(join(workspace, '.helios.yml'), 'agents:\n  development:\n    instructions: keep my dev rules\n')
    const config = loadResolvedConfig(workspace)
    expect(config.agents.development?.instructions).toBe('keep my dev rules')
    expect(config.agents.design?.instructions).toBe(LEAN_AGENT_INSTRUCTIONS.zh.design)
  })

  it('omits role scope guidance in minimal prompts while keeping it in team prompts', () => {
    const profile = makeRun().agents.requirements!
    const teamPrompt = buildStagePrompt(makeRun({ role: 'frontend' }), 'requirements', profile, target, 'zh')
    const leanPrompt = buildStagePrompt(makeRun({ role: 'frontend', policyProfile: 'minimal' }), 'requirements', { ...profile, instructions: LEAN_AGENT_INSTRUCTIONS.zh.requirements }, target, 'zh')
    expect(teamPrompt).toContain('当前用户角色：前端')
    expect(leanPrompt).not.toContain('当前用户角色：前端')
    expect(leanPrompt).toContain(LEAN_AGENT_INSTRUCTIONS.zh.requirements)
  })

  async function runOneMiniWorkflow(yaml: string): Promise<{ prompts: string[]; final: RunSnapshot }> {
    writeFileSync(join(workspace, '.helios.yml'), yaml)
    const ctx = new Context()
    const agent = {
      session: { id: `s-${Math.random()}`, header: { cwd: workspace, agentPreset: 'standard' }, snapshotEvents: () => [] },
    } as unknown as Agent
    const prompts: string[] = []
    const labels: string[] = []
    ctx.provide('subagents', {
      rootOf: () => agent,
      startActivation: async (options: { label: string; prompt: Array<{ text?: string }> }) => {
        labels.push(options.label)
        prompts.push(options.prompt.map(item => item.text ?? '').join('\n'))
        const structured = options.label.startsWith('intake')
          ? { outcome: 'completed', summary: 'req', artifact: '# req', acceptanceCriteria: [{ id: 'AC-1', text: 'works', status: 'pending', evidence: [] }], repositoryPaths: [] }
          : { outcome: 'completed', summary: 'dev', artifact: '# dev', acceptanceCriteria: [{ id: 'AC-1', text: 'works', status: 'pending', evidence: [] }] }
        return {
          childId: `child-${labels.length}`,
          result: Promise.resolve({ stopReason: 'completed', output: [], structured }),
          dispose: async () => {},
        }
      },
    } as unknown as Context['subagents'])
    const service = new HeliosService(ctx, { isolationEnabled: () => false, maxConcurrentRuns: () => 1 })
    services.push(service)
    const started = await startTestRun(service, agent, 'er-1002【260100】【APP】示例功能显示优化', 'lean-flow')
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const current = await service.get(agent, started.id)
      if (['completed', 'paused', 'failed'].includes(current.status)) return { prompts, final: current }
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error('run did not settle')
  }

  const flowYaml = `workflows:
  lean-flow:
    entry: intake
    stages:
      intake:
        agent: requirements
        kind: requirements
        outcomes: [completed]
        on: { completed: dev }
      dev:
        agent: development
        kind: development
        outcomes: [completed]
        on: { completed: '@complete' }
`

  it('runs minimal runs with lean prompts, frozen profile and no role guidance or auto identity requirement', async () => {
    const { prompts, final } = await runOneMiniWorkflow(`profile: minimal\n${flowYaml}`)
    expect(final.status, final.error).toBe('completed')
    expect(final.policyProfile).toBe('minimal')
    expect(prompts).toHaveLength(2)
    expect(prompts[0]).toContain(LEAN_AGENT_INSTRUCTIONS.zh.requirements)
    expect(prompts[1]).toContain(LEAN_AGENT_INSTRUCTIONS.zh.development)
    expect(prompts[0]).not.toContain('当前用户角色')
  })

  it('keeps team instructions and team run snapshots unchanged by default', async () => {
    const { prompts, final } = await runOneMiniWorkflow(flowYaml)
    expect(final.status, final.error).toBe('completed')
    expect(final.policyProfile).toBeUndefined()
    expect(prompts[0]).toContain(DEFAULT_AGENT_INSTRUCTIONS.zh.requirements)
    expect(prompts[0]).toContain('当前用户角色')
  })
})
