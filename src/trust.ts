import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { UserConfig } from './domain.js'

/**
 * Settings that make the plugin run an external program.
 *
 * A project's `.helios.yml` may *declare* what it wants, but it must never be
 * able to authorize execution by itself: cloning a repository and running
 * Helios would otherwise execute that repository's own script. Only a decision
 * recorded in the user's trust store counts, and it is pinned to the exact
 * value so a later change needs a new decision.
 */
export const executionSurfaces = [
  'context.command',
  'context.cwd',
  'context.project',
  'environment.checks',
  'identity.cardCheck.command',
  'identity.cardCheck.project',
  'spec.cli',
  'publish.cli',
] as const
export type ExecutionSurface = typeof executionSurfaces[number]

/**
 * Settings that widen what a run may scan rather than what it executes.
 *
 * A project may add discovery roots, but the roots decide which other local
 * repositories enter the requirements prompt and can become worktree targets.
 * They therefore need the same explicit, value-pinned approval as an external
 * command even though they do not spawn a process themselves.
 */
export const discoverySurfaces = ['repositoryRoots'] as const
export type DiscoverySurface = typeof discoverySurfaces[number]
export type ProjectSurface = ExecutionSurface | DiscoverySurface

export interface ProjectExecution {
  surface: ProjectSurface
  value: string | string[]
  hash: string
}

export interface TrustStore {
  version: 1
  /** Project root (absolute) → surface → approved value hash. */
  projects: Record<string, Record<string, string>>
}

export function trustStorePath(home = process.env.DSH_HOME ?? join(homedir(), '.dsh')): string {
  return join(home, 'helios-trust.json')
}

/** Pin an approval to this exact value; any edit produces a different hash. */
export function hashExecution(surface: ProjectSurface, value: string | string[]): string {
  return createHash('sha256').update(`${surface}\u0000${JSON.stringify(value)}`).digest('hex')
}

export function readTrustStore(home?: string): TrustStore {
  const path = trustStorePath(home)
  if (!existsSync(path)) return { version: 1, projects: {} }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<TrustStore>
    if (parsed.version !== 1 || !parsed.projects || typeof parsed.projects !== 'object') return { version: 1, projects: {} }
    return { version: 1, projects: parsed.projects }
  } catch {
    // An unreadable store grants nothing; a corrupt file must not widen access.
    return { version: 1, projects: {} }
  }
}

function writeTrustStore(store: TrustStore, home?: string): void {
  const path = trustStorePath(home)
  const directory = dirname(path)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  // A private, unpredictable staging file avoids following a pre-planted
  // symlink with the fixed `<path>.<pid>.tmp` name.
  const staging = mkdtempSync(join(directory, '.helios-trust-'))
  const temporary = join(staging, 'store.json')
  try {
    writeFileSync(temporary, JSON.stringify(store, null, 2), { mode: 0o600 })
    renameSync(temporary, path)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** Execution and discovery settings a project config declares, with their hashes. */
export function projectExecution(project: UserConfig): ProjectExecution[] {
  const settings: ProjectExecution[] = []
  const add = (surface: ProjectSurface, value: string | string[] | undefined) => {
    if (value === undefined || (Array.isArray(value) && !value.length)) return
    settings.push({ surface, value, hash: hashExecution(surface, value) })
  }
  add('context.command', project.context?.command)
  add('context.cwd', project.context?.cwd)
  add('context.project', project.context?.project)
  if (project.environment?.checks?.length) {
    const value = project.environment.checks.map(check =>
      `${check.name}\u0000${JSON.stringify(check.command)}\u0000${JSON.stringify(check.env ?? {})}\u0000${check.timeoutMs ?? 60000}`)
    settings.push({ surface: 'environment.checks', value, hash: hashExecution('environment.checks', value) })
  }
  add('identity.cardCheck.command', project.identity?.cardCheck?.command)
  add('identity.cardCheck.project', project.identity?.cardCheck?.project)
  // Enabling a feature that runs a built-in default CLI is itself a project
  // decision to execute it. Without this, `spec: {enabled: true}` would run
  // `lark-cli` while declaring nothing the trust store can see.
  if (project.spec?.cli !== undefined) add('spec.cli', project.spec.cli)
  else if (project.spec?.enabled === true) add('spec.cli', 'lark-cli')
  if (project.publish?.cli !== undefined) add('publish.cli', project.publish.cli)
  else if (project.publish?.mode === 'append' || project.publish?.mode === 'update') add('publish.cli', 'lark-cli')
  add('repositoryRoots', project.repositoryRoots)
  return settings
}

export interface AgentOverride {
  agent: string
  /** Which agent fields the project config replaced. */
  fields: string[]
}

/**
 * Agent definition fields a project config replaces.
 *
 * These are not executable, so they are not gated by the trust store, but they
 * still reach a child agent with shell access: a rewritten `instructions` is a
 * prompt-injection surface and a changed `preset` changes which tools the child
 * holds. The host surfaces them instead of letting them pass as ordinary config.
 */
export function projectAgentOverrides(project: UserConfig): AgentOverride[] {
  const overrides: AgentOverride[] = []
  for (const [agent, definition] of Object.entries(project.agents ?? {})) {
    if (!definition || typeof definition !== 'object') continue
    const fields = ['instructions', 'preset'].filter(field => (definition as Record<string, unknown>)[field] !== undefined)
    if (fields.length) overrides.push({ agent, fields })
  }
  return overrides
}

/** Declared settings whose exact value has no recorded approval for this project. */
export function untrustedExecution(projectRoot: string, settings: ReadonlyArray<ProjectExecution>, store = readTrustStore()): ProjectExecution[] {
  const approved = store.projects[resolve(projectRoot)] ?? {}
  return settings.filter(setting => approved[setting.surface] !== setting.hash)
}

/** Record approval for the given settings, replacing any previous decision. */
export function approveExecution(projectRoot: string, settings: ReadonlyArray<ProjectExecution>, home?: string): TrustStore {
  const store = readTrustStore(home)
  const root = resolve(projectRoot)
  const project = { ...(store.projects[root] ?? {}) }
  for (const setting of settings) project[setting.surface] = setting.hash
  store.projects[root] = project
  writeTrustStore(store, home)
  return store
}

/** Drop every recorded approval for a project. */
export function revokeExecution(projectRoot: string, home?: string): TrustStore {
  const store = readTrustStore(home)
  delete store.projects[resolve(projectRoot)]
  writeTrustStore(store, home)
  return store
}

/** Human-readable rendering of one declared setting, for listings and warnings. */
export function describeExecution(setting: ProjectExecution): string {
  const value = setting.surface === 'repositoryRoots' && Array.isArray(setting.value)
    ? setting.value.join(', ')
    : Array.isArray(setting.value) ? setting.value.join(' ') : setting.value
  return `${setting.surface}: ${value}`
}
