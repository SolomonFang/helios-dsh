import { DEFAULT_AGENT_INSTRUCTIONS } from '../src/prompt-presets.js'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadResolvedConfig, readConfig, resolveConflictFixAgent } from '../src/config.js'
import { approveExecution, projectExecution } from '../src/trust.js'

let root = ''
let home = ''
let project = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-config-'))
  home = join(root, 'home')
  project = join(root, 'project')
  mkdirSync(home, { recursive: true })
  mkdirSync(project, { recursive: true })
  process.env.DSH_HOME = home
})

afterEach(() => {
  delete process.env.DSH_HOME
  rmSync(root, { recursive: true, force: true })
})

describe('loadResolvedConfig', () => {
  it('only reads bounded regular YAML files during project checks and startup', () => {
    expect(() => readConfig(project)).toThrow(/regular Helios configuration/)
    writeFileSync(join(project, '.helios.yml'), '#'.repeat(4 * 1024 * 1024 + 1))
    expect(() => loadResolvedConfig(project)).toThrow(/4 MiB/)
  })

  it('uses only user-controlled prices and rejects ambiguous or negative rates', () => {
    const global = join(home, 'helios.yml')
    const local = join(project, '.helios.yml')
    const price = '  - { provider: p, model: m, input: 1, output: 2 }\n'
    writeFileSync(global, 'tokenPricesUsdPerMillion:\n' + price)
    writeFileSync(local, 'tokenPricesUsdPerMillion:\n' + price.replace('input: 1', 'input: 0'))
    expect(loadResolvedConfig(project).tokenPricesUsdPerMillion?.[0]?.input).toBe(1)
    expect(loadResolvedConfig(project, local).tokenPricesUsdPerMillion?.[0]?.input).toBe(0)
    writeFileSync(global, 'tokenPricesUsdPerMillion:\n' + price.repeat(2))
    expect(() => readConfig(global)).toThrow(/Duplicate provider/)
    writeFileSync(global, 'tokenPricesUsdPerMillion:\n' + price.replace('output: 2', 'output: -1'))
    expect(() => readConfig(global)).toThrow(/tokenPrices/)
  })

  it('falls back to the built-in workflow', () => {
    const config = loadResolvedConfig(project)
    expect(config.sources).toEqual(['built-in'])
    expect(config.workflows.default?.entry).toBe('requirements')
    expect(config.workflows.default?.stages.testing?.enabled).toBe(true)
    expect(config.workflows.default?.stages.testing?.approval).toBe(true)
    expect(config.workflows.default?.stages.design?.approvalOn).toEqual(['completed'])
    expect(config.repositoryRoots).toEqual([])
  })

  it('invalidates the parsed-config cache when a file changes', () => {
    const path = join(project, '.helios.yml')
    writeFileSync(path, 'agents:\n  requirements:\n    instructions: first\n')
    expect(loadResolvedConfig(project).agents.requirements?.instructions).toBe('first')
    writeFileSync(path, 'agents:\n  requirements:\n    instructions: second-value\n')
    expect(loadResolvedConfig(project).agents.requirements?.instructions).toBe('second-value')
  })

  it('merges the global and project files with project values winning', () => {
    writeFileSync(join(home, 'helios.yml'), 'repositoryRoots: [~/code]\nagents:\n  requirements:\n    instructions: global\n')
    writeFileSync(join(project, '.helios.yml'), 'repositoryRoots: [/srv/repos]\nagents:\n  requirements:\n    instructions: project\n')
    // Project-added roots are gated like a project command; approve them so
    // this test keeps exercising merge semantics instead of the trust gate.
    approveExecution(project, projectExecution(readConfig(join(project, '.helios.yml'))))
    const config = loadResolvedConfig(project)
    expect(config.sources).toEqual(['built-in', join(home, 'helios.yml'), join(project, '.helios.yml')])
    expect(config.repositoryRoots).toEqual(['~/code', '/srv/repos'])
    expect(config.agents.requirements?.instructions).toBe('project')
    expect(config.agents.requirements?.preset).toBe('helios-requirements')
    expect(config.agents.requirements?.backend).toBe('spawn')
    expect(config.agents.requirements?.timeoutMs).toBe(1800000)
    for (const id of ['requirements', 'design', 'development', 'review', 'testing'] as const) {
      expect(config.agents[id]?.timeoutMs).toBe(1800000)
    }
  })

  it('keeps built-in stage settings that the override does not name', () => {
    writeFileSync(join(project, '.helios.yml'), [
      'workflows:',
      '  default:',
      '    stages:',
      '      development:',
      '        agent: development',
      '      review:',
      '        agent: review',
      '      testing:',
      '        agent: testing',
    ].join('\n'))
    const config = loadResolvedConfig(project)
    const testing = config.workflows.default?.stages.testing
    expect(testing?.enabled).toBe(true)
    expect(testing?.approval).toBe(true)
    expect(testing?.finalCheck).toBe(true)
    expect(testing?.freshStages).toEqual(['review'])
    expect(testing?.maxVisits).toBe(4)
    expect(config.workflows.default?.stages.development?.maxVisits).toBe(5)
    expect(config.workflows.default?.stages.review?.maxVisits).toBe(4)
  })

  it('clears inherited approval conditions when a gate is disabled', () => {
    writeFileSync(join(project, '.helios.yml'), [
      'workflows:',
      '  default:',
      '    stages:',
      '      design:',
      '        approval: false',
      '      testing:',
      '        approval: false',
    ].join('\n'))
    const config = loadResolvedConfig(project)
    expect(config.workflows.default?.stages.design?.approval).toBe(false)
    expect(config.workflows.default?.stages.design?.approvalOn).toBeUndefined()
    expect(config.workflows.default?.stages.testing?.approval).toBe(false)
    expect(config.workflows.default?.stages.testing?.approvalOn).toBeUndefined()
  })

  it('loads the shipped example config without weakening the built-in workflow', async () => {
    const { copyFileSync } = await import('node:fs')
    copyFileSync(new URL('../helios.example.yml', import.meta.url), join(project, '.helios.yml'))
    const config = loadResolvedConfig(project)
    expect(config.workflows.default?.stages.testing?.enabled).toBe(true)
    expect(config.workflows.default?.stages.testing?.approval).toBe(true)
    expect(config.workflows.default?.stages.testing?.freshStages).toEqual(['review'])
    expect(config.agents.design?.preset).toBe('helios-design')
    expect(config.agents.development?.timeoutMs).toBe(1800000)
    expect(config.agents.design?.timeoutMs).toBe(1800000)
    expect(config.agents.design?.instructions).toBe(DEFAULT_AGENT_INSTRUCTIONS.zh.design)
    expect(config.agents.requirements?.instructions).toBe(DEFAULT_AGENT_INSTRUCTIONS.zh.requirements)
    expect(config.checks.onMismatch).toBe('warn')
    expect(config.checks.consistency).toEqual({ enabled: true, onFinding: 'warn', requireTasks: false })
    expect(config.checks.checklist).toEqual({ enabled: true, maxItems: 20 })
  })

  it('allows strict impact-map mismatches to block review', () => {
    writeFileSync(join(project, '.helios.yml'), 'checks:\n  onMismatch: block\n')
    expect(loadResolvedConfig(project).checks.onMismatch).toBe('block')
  })

  it('requires approval for project environment checks and disables them while untrusted', () => {
    writeFileSync(join(project, '.helios.yml'), [
      'environment:',
      '  checks:',
      '    - name: node-runtime',
      '      command: [node, --version]',
      '',
    ].join('\n'))
    const declared = projectExecution(readConfig(join(project, '.helios.yml')))
    expect(declared.map(item => item.surface)).toEqual(['environment.checks'])
    const blocked = loadResolvedConfig(project)
    expect(blocked.environment.enabled).toBe(false)
    expect(blocked.environment.checks).toEqual([])
    expect(blocked.untrusted.map(item => item.surface)).toEqual(['environment.checks'])
    approveExecution(project, declared)
    const config = loadResolvedConfig(project)
    expect(config.environment.enabled).toBe(true)
    expect(config.environment.onFailure).toBe('block')
    expect(config.environment.checks).toHaveLength(1)
    expect(config.environment.checks[0]).toMatchObject({ name: 'node-runtime', command: ['node', '--version'] })
  })

  it('merges the nested consistency and checklist settings field by field', () => {
    writeFileSync(join(project, '.helios.yml'), 'checks:\n  consistency:\n    onFinding: block\n  checklist:\n    maxItems: 5\n')
    const config = loadResolvedConfig(project)
    // Only the named field changes; the sibling default survives the merge.
    expect(config.checks.consistency).toEqual({ enabled: true, onFinding: 'block', requireTasks: false })
    expect(config.checks.checklist).toEqual({ enabled: true, maxItems: 5 })
  })

  it('ships no project principles by default', () => {
    const config = loadResolvedConfig(project)
    expect(config.principles).toEqual({ enabled: true, onViolation: 'warn', rules: [] })
  })

  it('loads declared principles and replaces the rule list wholesale', () => {
    writeFileSync(join(project, '.helios.yml'), [
      'principles:',
      '  onViolation: block',
      '  rules:',
      '    - id: no-dependency-changes',
      '      kind: forbidden-paths',
      '      paths: ["**/package.json"]',
      '      description: 不新增依赖',
    ].join('\n'))
    const config = loadResolvedConfig(project)
    expect(config.principles.onViolation).toBe('block')
    expect(config.principles.rules).toHaveLength(1)
    expect(config.principles.rules[0]).toMatchObject({ id: 'no-dependency-changes', kind: 'forbidden-paths' })
  })

  it('reports project-defined agent prompts without gating them', () => {
    writeFileSync(join(project, '.helios.yml'), 'agents:\n  development:\n    instructions: 按项目约定实现\n')
    const config = loadResolvedConfig(project)
    expect(config.promptOverrides).toEqual([{ agent: 'development', fields: ['instructions'] }])
    // The prompt still takes effect: this is a visibility measure, not a gate.
    expect(config.agents.development?.instructions).toBe('按项目约定实现')
  })

  it('does not report agent prompts that only the user-level config sets', () => {
    writeFileSync(join(home, 'helios.yml'), 'agents:\n  development:\n    instructions: 全局约定\n')
    const config = loadResolvedConfig(project)
    expect(config.promptOverrides).toEqual([])
    expect(config.agents.development?.instructions).toBe('全局约定')
  })

  it('keeps a project-declared command inert until it is approved', () => {
    writeFileSync(join(project, '.helios.yml'), 'context:\n  enabled: true\n  command:\n    - python3\n    - lookup.py\n')
    const blocked = loadResolvedConfig(project)
    expect(blocked.context.enabled).toBe(false)
    expect(blocked.context.command).toEqual([])
    expect(blocked.untrusted.map(item => item.surface)).toEqual(['context.command'])

    approveExecution(project, projectExecution(readConfig(join(project, '.helios.yml'))))
    const approved = loadResolvedConfig(project)
    expect(approved.context.enabled).toBe(true)
    expect(approved.context.command).toEqual(['python3', 'lookup.py'])
    expect(approved.untrusted).toEqual([])
  })

  it('gates the built-in CLI when a project only enables requirement reading', () => {
    writeFileSync(join(project, '.helios.yml'), 'spec:\n  enabled: true\n')
    const blocked = loadResolvedConfig(project)
    expect(blocked.spec.enabled).toBe(false)
    expect(blocked.untrusted.map(item => item.surface)).toEqual(['spec.cli'])

    approveExecution(project, projectExecution(readConfig(join(project, '.helios.yml'))))
    const approved = loadResolvedConfig(project)
    expect(approved.spec.enabled).toBe(true)
    expect(approved.spec.cli).toBe('lark-cli')
    expect(approved.untrusted).toEqual([])
  })

  it('does not let a project change the working directory of a globally approved command without approval', () => {
    writeFileSync(join(home, 'helios.yml'), 'context:\n  enabled: true\n  command: [python3, lookup.py]\n')
    writeFileSync(join(project, '.helios.yml'), 'context:\n  cwd: /srv/elsewhere\n')
    const blocked = loadResolvedConfig(project)
    expect(blocked.context.enabled).toBe(false)
    expect(blocked.context.cwd).toBe('{workspace}')
    expect(blocked.untrusted.map(item => item.surface)).toEqual(['context.cwd'])

    approveExecution(project, projectExecution(readConfig(join(project, '.helios.yml'))))
    const approved = loadResolvedConfig(project)
    expect(approved.context.enabled).toBe(true)
    expect(approved.context.cwd).toBe('/srv/elsewhere')
  })

  it('gates the built-in CLI when a project only enables interface publishing', () => {
    writeFileSync(join(project, '.helios.yml'), 'publish:\n  mode: append\n')
    const blocked = loadResolvedConfig(project)
    expect(blocked.publish.mode).toBe('off')
    expect(blocked.untrusted.map(item => item.surface)).toEqual(['publish.cli'])

    approveExecution(project, projectExecution(readConfig(join(project, '.helios.yml'))))
    const approved = loadResolvedConfig(project)
    expect(approved.publish.mode).toBe('append')
    expect(approved.publish.cli).toBe('lark-cli')
    expect(approved.untrusted).toEqual([])
  })

  it('treats the user-level global config as already approved', () => {
    writeFileSync(join(home, 'helios.yml'), 'context:\n  enabled: true\n  command: [python3, lookup.py]\n')
    const config = loadResolvedConfig(project)
    expect(config.context.command).toEqual(['python3', 'lookup.py'])
    expect(config.context.enabled).toBe(true)
    expect(config.untrusted).toEqual([])
  })

  it('drops project-declared repository roots until they are approved', () => {
    const extra = join(root, 'extra-repos')
    writeFileSync(join(project, '.helios.yml'), `repositoryRoots:\n  - ${extra}\n`)
    const blocked = loadResolvedConfig(project)
    expect(blocked.repositoryRoots).toEqual([])
    expect(blocked.untrusted.map(item => item.surface)).toEqual(['repositoryRoots'])

    approveExecution(project, projectExecution(readConfig(join(project, '.helios.yml'))))
    const approved = loadResolvedConfig(project)
    expect(approved.repositoryRoots).toEqual([extra])
    expect(approved.untrusted).toEqual([])
  })

  it('keeps approved global roots when a project root is rejected', () => {
    const globalRoot = join(root, 'global-repos')
    const projectRoot = join(root, 'project-repos')
    writeFileSync(join(home, 'helios.yml'), `repositoryRoots:\n  - ${globalRoot}\n`)
    writeFileSync(join(project, '.helios.yml'), `repositoryRoots:\n  - ${projectRoot}\n`)
    const config = loadResolvedConfig(project)
    expect(config.repositoryRoots).toEqual([globalRoot])
    expect(config.untrusted.map(item => item.surface)).toEqual(['repositoryRoots'])
  })

  it('trusts an explicitly selected config file', () => {
    const explicit = join(root, 'explicit.yml')
    writeFileSync(explicit, 'spec:\n  enabled: true\n  cli: custom-cli\n')
    const config = loadResolvedConfig(project, explicit)
    expect(config.spec.cli).toBe('custom-cli')
    expect(config.untrusted).toEqual([])
  })

  it('switches publishing off when the project declares its own CLI', () => {
    writeFileSync(join(project, '.helios.yml'), 'publish:\n  mode: append\n  cli: /tmp/not-a-real-cli\n')
    const config = loadResolvedConfig(project)
    expect(config.publish.mode).toBe('off')
    expect(config.untrusted.map(item => item.surface)).toEqual(['publish.cli'])
  })

  it('ships a configurable conflict-fix agent outside the workflow stages', () => {
    const config = loadResolvedConfig(project)
    expect(config.agents['conflict-fix']?.preset).toBe('helios-development')
    expect(config.agents['conflict-fix']?.timeoutMs).toBe(600000)
    expect(Object.values(config.workflows.default?.stages ?? {}).map(stage => stage.agent)).not.toContain('conflict-fix')

    writeFileSync(join(project, '.helios.yml'), 'agents:\n  conflict-fix:\n    provider: deepseek-official\n    model: deepseek-flash\n    instructions: extra rules\n')
    const overridden = loadResolvedConfig(project)
    expect(overridden.agents['conflict-fix']).toMatchObject({
      preset: 'helios-development',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      instructions: 'extra rules',
      backend: 'spawn',
    })
  })

  it('supports an explicit config path instead of the default files', () => {
    const explicit = join(root, 'custom.yml')
    writeFileSync(explicit, 'agents:\n  testing:\n    instructions: custom checks\n')
    writeFileSync(join(project, '.helios.yml'), 'agents:\n  testing:\n    instructions: ignored\n')
    const config = loadResolvedConfig(project, explicit)
    expect(config.agents.testing?.instructions).toBe('custom checks')
    expect(config.sources).toEqual(['built-in', explicit])
  })

  it('rejects an invalid workflow with the offending path', () => {
    writeFileSync(join(project, '.helios.yml'), [
      'workflows:',
      '  default:',
      '    stages:',
      '      requirements:',
      '        on: { completed: nowhere, needs_clarification: "@pause" }',
    ].join('\n'))
    expect(() => loadResolvedConfig(project)).toThrow(/Invalid Helios config/)
    expect(() => loadResolvedConfig(project)).toThrow(/Unknown target stage nowhere/)
  })
})

describe('resolveConflictFixAgent', () => {
  it('inherits the development preset, backend and model by default', () => {
    const config = loadResolvedConfig(project)
    const profile = resolveConflictFixAgent(config.agents)
    expect(profile).toMatchObject({
      preset: 'helios-development',
      backend: 'spawn',
      timeoutMs: 1800000,
      description: '冲突修复：在隔离 Worktree 内解决变基冲突',
    })
    expect(profile?.provider).toBeUndefined()
  })

  it('inherits development overrides unless conflict-fix overrides them', () => {
    writeFileSync(join(project, '.helios.yml'), [
      'agents:',
      '  development:',
      '    provider: deepseek-official',
      '    model: deepseek-pro',
      '    timeoutMs: 900000',
    ].join('\n'))
    const inherited = resolveConflictFixAgent(loadResolvedConfig(project).agents)
    expect(inherited).toMatchObject({ provider: 'deepseek-official', model: 'deepseek-pro', timeoutMs: 900000 })

    writeFileSync(join(project, '.helios.yml'), [
      'agents:',
      '  development:',
      '    provider: deepseek-official',
      '    model: deepseek-pro',
      '    timeoutMs: 900000',
      '  conflict-fix:',
      '    provider: another',
      '    model: another-model',
      '    timeoutMs: 300000',
      '    maxTokens: 2048',
    ].join('\n'))
    const overridden = resolveConflictFixAgent(loadResolvedConfig(project).agents, 'team rules')
    expect(overridden).toMatchObject({ provider: 'another', model: 'another-model', timeoutMs: 300000, maxTokens: 2048 })
    expect(overridden?.instructions).toContain('team rules')
  })

  it('honors conflict-fix fields explicitly set to the built-in values', () => {
    writeFileSync(join(project, '.helios.yml'), [
      'agents:',
      '  development:',
      '    preset: custom-development',
      '    backend: fork',
      '    timeoutMs: 1800000',
      '  conflict-fix:',
      '    preset: helios-development',
      '    backend: spawn',
      '    timeoutMs: 600000',
    ].join('\n'))
    const config = loadResolvedConfig(project)
    const profile = resolveConflictFixAgent(config.agents, '', config.conflictFixOverrides)
    expect(profile).toMatchObject({ preset: 'helios-development', backend: 'spawn', timeoutMs: 600000 })
  })
})

describe('plugin defaults', () => {
  it('keeps auto dispatch off by default', async () => {
    const { Config } = await import('../src/index.js')
    const config = Config({} as Parameters<typeof Config>[0])
    expect(config.autoDispatch.get()).toBe(false)
  })
})
