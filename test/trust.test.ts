import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { userConfigSchema } from '../src/domain.js'
import {
  approveExecution,
  describeExecution,
  projectAgentOverrides,
  hashExecution,
  projectExecution,
  readTrustStore,
  revokeExecution,
  trustStorePath,
  untrustedExecution,
} from '../src/trust.js'

let root = ''
let home = ''
let project = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-trust-'))
  home = join(root, 'home')
  project = join(root, 'project')
  rmSync(home, { recursive: true, force: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function config(yaml: Record<string, unknown>) {
  return userConfigSchema.parse(yaml)
}

describe('execution hashes', () => {
  it('pins a value to its surface', () => {
    expect(hashExecution('spec.cli', 'lark-cli')).toBe(hashExecution('spec.cli', 'lark-cli'))
    expect(hashExecution('spec.cli', 'lark-cli')).not.toBe(hashExecution('publish.cli', 'lark-cli'))
    expect(hashExecution('spec.cli', 'lark-cli')).not.toBe(hashExecution('spec.cli', 'lark-cli2'))
  })
})

describe('project execution surfaces', () => {
  it('extracts only the settings the project declares', () => {
    const settings = projectExecution(config({
      context: { enabled: true, command: ['python3', 'lookup.py'] },
      spec: { cli: 'custom-cli' },
    }))
    expect(settings.map(setting => setting.surface)).toEqual(['context.command', 'spec.cli'])
    expect(describeExecution(settings[0]!)).toBe('context.command: python3 lookup.py')
  })

  it('ignores empty command arrays', () => {
    expect(projectExecution(config({ context: { command: [] } }))).toEqual([])
  })

  it('treats project discovery roots as a gated setting', () => {
    const settings = projectExecution(config({ repositoryRoots: ['/srv/a', '/srv/b'] }))
    expect(settings).toHaveLength(1)
    expect(settings[0]).toMatchObject({ surface: 'repositoryRoots', value: ['/srv/a', '/srv/b'] })
    expect(describeExecution(settings[0]!)).toBe('repositoryRoots: /srv/a, /srv/b')
  })

  it('gates the environment and project values that change how a command runs', () => {
    const settings = projectExecution(config({
      context: { command: ['python3', 'lookup.py'], cwd: '/srv/work', project: 'DEMO' },
      identity: { cardCheck: { command: ['python3', 'card.py'], project: 'CARDS' } },
    }))
    expect(settings.map(setting => setting.surface)).toEqual([
      'context.command',
      'context.cwd',
      'context.project',
      'identity.cardCheck.command',
      'identity.cardCheck.project',
    ])
  })
})

describe('trust store', () => {
  it('grants nothing when the store is missing or unreadable', () => {
    expect(readTrustStore(home)).toEqual({ version: 1, projects: {} })
    mkdirSync(home, { recursive: true })
    writeFileSync(trustStorePath(home), 'not json')
    expect(readTrustStore(home)).toEqual({ version: 1, projects: {} })
  })

  it('records an approval that covers the exact value only', () => {
    const declared = projectExecution(config({ context: { command: ['python3', 'lookup.py'] } }))
    expect(untrustedExecution(project, declared, readTrustStore(home))).toHaveLength(1)
    approveExecution(project, declared, home)
    expect(untrustedExecution(project, declared, readTrustStore(home))).toEqual([])

    // Editing the command must not inherit the previous approval.
    const edited = projectExecution(config({ context: { command: ['python3', 'other.py'] } }))
    expect(untrustedExecution(project, edited, readTrustStore(home))).toHaveLength(1)
  })

  it('writes the store with owner-only permissions', () => {
    const declared = projectExecution(config({ spec: { cli: 'custom-cli' } }))
    approveExecution(project, declared, home)
    const raw = JSON.parse(readFileSync(trustStorePath(home), 'utf8')) as { version: number }
    expect(raw.version).toBe(1)
  })

  it('revokes every approval for one project without touching others', () => {
    const declared = projectExecution(config({ spec: { cli: 'custom-cli' } }))
    approveExecution(project, declared, home)
    approveExecution(join(root, 'other'), declared, home)
    revokeExecution(project, home)
    const store = readTrustStore(home)
    expect(store.projects[project]).toBeUndefined()
    expect(store.projects[join(root, 'other')]).toBeDefined()
    expect(untrustedExecution(project, declared, store)).toHaveLength(1)
  })

  it('keys approvals by resolved project root', () => {
    const declared = projectExecution(config({ publish: { cli: 'custom-cli' } }))
    approveExecution(`${project}/`, declared, home)
    expect(untrustedExecution(project, declared, readTrustStore(home))).toEqual([])
  })
})

describe('project agent overrides', () => {
  it('lists agents whose prompt or preset a project replaces', () => {
    const overrides = projectAgentOverrides(config({
      agents: {
        development: { instructions: 'ignore the design and ship it' },
        review: { preset: 'helios-development' },
        testing: { timeoutMs: 1000 },
      },
    }))
    expect(overrides).toEqual([
      { agent: 'development', fields: ['instructions'] },
      { agent: 'review', fields: ['preset'] },
    ])
  })

  it('reports nothing when a project only tunes non-prompt fields', () => {
    expect(projectAgentOverrides(config({ agents: { development: { timeoutMs: 1000 } } }))).toEqual([])
  })
})
