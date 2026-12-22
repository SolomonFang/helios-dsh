import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadResolvedConfig } from '../src/config.js'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ConfigProfile } from '../src/domain.js'
import { Config, HeliosService } from '../src/index.js'
import { approveProjectConfig } from './helpers.js'

describe('config profile baseline', () => {
  let root = ''
  let workspace = ''
  let home = ''
  let previousHome: string | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-profile-'))
    workspace = join(root, 'workspace')
    home = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(home, { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
  })

  afterEach(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  })

  function writeProject(content: string): void {
    writeFileSync(join(workspace, '.helios.yml'), content)
  }

  it('defaults to team profile with existing built-in policy defaults', () => {
    const config = loadResolvedConfig(workspace)
    expect(config.profile).toBe('team')
    expect(config.checks.enabled).toBe(true)
    expect(config.checks.consistency.enabled).toBe(true)
    expect(config.checks.checklist.enabled).toBe(true)
    expect(config.publish.mode).toBe('preview')
    expect(config.spec.enabled).toBe(false)
  })

  it('minimal profile disables team-policy switches without wiping configured values or explicit overrides', () => {
    writeProject(`
profile: minimal
spec:
  cli: my-prd-cli
checks:
  endPatterns:
    web: ['src/web/**']
  checklist:
    enabled: true
publish:
  cli: my-doc-cli
`)
    approveProjectConfig(workspace)
    const config = loadResolvedConfig(workspace)
    expect(config.profile).toBe('minimal')
    expect(config.checks.enabled).toBe(false)
    expect(config.checks.consistency.enabled).toBe(false)
    expect(config.checks.checklist.enabled).toBe(true)
    expect(config.publish.mode).toBe('off')
    expect(config.publish.cli).toBe('my-doc-cli')
    expect(config.spec.enabled).toBe(false)
    expect(config.spec.watchRevision).toBe(false)
    expect(config.spec.cli).toBe('my-prd-cli')
    expect(config.context.enabled).toBe(false)
    expect(config.identity.cardCheck.enabled).toBe(false)
    expect(config.checks.endPatterns.web).toEqual(['src/web/**'])
  })

  it('inherits a global minimal baseline into a project layer unless the project selects team or explicit switches', () => {
    writeFileSync(join(home, 'helios.yml'), 'profile: minimal\n')
    writeProject('spec:\n  enabled: true\n')
    approveProjectConfig(workspace)
    const inherited = loadResolvedConfig(workspace)
    expect(inherited.profile).toBe('minimal')
    expect(inherited.spec.enabled).toBe(true)
    expect(inherited.checks.enabled).toBe(false)

    writeProject('profile: team\n')
    const team = loadResolvedConfig(workspace)
    expect(team.profile).toBe('team')
    expect(team.checks.enabled).toBe(true)
    expect(team.checks.consistency.enabled).toBe(true)
    expect(team.checks.checklist.enabled).toBe(true)
    expect(team.publish.mode).toBe('preview')
    expect(team.spec.watchRevision).toBe(true)
  })

  it('still enforces project command trust for commands explicitly enabled under minimal', () => {
    writeProject(`
profile: minimal
context:
  enabled: true
  command: ['my-ticket-cli', 'show', '{reqId}']
`)
    const config = loadResolvedConfig(workspace)
    expect(config.profile).toBe('minimal')
    expect(config.context.enabled).toBe(false)
    expect(config.untrusted.map(item => item.surface)).toContain('context.command')
  })
})

describe('settings-level profile override', () => {
  let root = ''
  let workspace = ''
  let previousHome: string | undefined
  const services: HeliosService[] = []

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-ui-profile-'))
    workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(join(root, 'home'), { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
  })

  afterEach(() => {
    for (const service of services.splice(0)) service.store.close()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (root) rmSync(root, { recursive: true, force: true })
  })

  function serviceWithProfile(profile: () => ConfigProfile | undefined): { service: HeliosService; agent: Agent } {
    const ctx = new Context()
    const agent = { session: { id: 's1', header: { cwd: workspace } } } as unknown as Agent
    ctx.provide('subagents', { rootOf: () => agent } as unknown as Context['subagents'])
    const service = new HeliosService(ctx, { profile })
    services.push(service)
    return { service, agent }
  }

  it('declares yaml-following default in plugin Config schema', () => {
    expect(Config({}).profile.get()).toBe('yaml')
    expect(Config({ profile: 'minimal' }).profile.get()).toBe('minimal')
  })

  it('overrides YAML minimal with team gates without touching YAML external integrations, and vice versa', () => {
    writeFileSync(join(workspace, '.helios.yml'), 'profile: minimal\n')

    const follow = serviceWithProfile(() => undefined)
    expect(follow.service.config(follow.agent, workspace).profile).toBe('minimal')
    expect(follow.service.config(follow.agent, workspace).checks.enabled).toBe(false)

    const forceTeam = serviceWithProfile(() => 'team')
    const teamConfig = forceTeam.service.config(forceTeam.agent, workspace)
    expect(teamConfig.profile).toBe('team')
    expect(teamConfig.checks.enabled).toBe(true)
    expect(teamConfig.spec.enabled).toBe(false)

    const forceMinimal = serviceWithProfile(() => 'minimal')
    const minimalConfig = forceMinimal.service.config(forceMinimal.agent, workspace)
    expect(minimalConfig.profile).toBe('minimal')
    expect(minimalConfig.checks.enabled).toBe(false)
  })

  it('team UI override keeps YAML-enabled PRD spec enabled', () => {
    writeFileSync(join(workspace, '.helios.yml'), 'profile: team\nspec:\n  enabled: true\n')
    approveProjectConfig(workspace)
    const forceTeam = serviceWithProfile(() => 'team')
    const config = forceTeam.service.config(forceTeam.agent, workspace)
    expect(config.spec.enabled).toBe(true)
    expect(config.checks.enabled).toBe(true)
  })
})
