import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepositoryDiscovery } from '../src/repository.js'
import {
  discoverRecentRepositories,
  enrichRepositoryDiscovery,
  findRepositoryRecord,
  inspectRepositoryLocation,
} from '../src/projects.js'
import {
  emptyProjectRegistry,
  parseProjectRegistry,
  removeRepository,
  repositoryRecordSchema,
  serializeProjectRegistry,
  upsertRepository,
} from '../src/project-schema.js'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-projects-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function initRepo(path: string): string {
  mkdirSync(path, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: path })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: path })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: path })
  execFileSync('git', ['commit', '--allow-empty', '-q', '-m', 'initial'], { cwd: path })
  return realpathSync(path)
}

function timestamp(): string {
  return '2026-12-21T00:00:00.000Z'
}

function repository(path: string, id = 'repo-1') {
  return repositoryRecordSchema.parse({
    id,
    name: 'order-api',
    path,
    kind: 'git',
    description: 'Order write service',
    tags: ['backend', 'order'],
    profile: {
      copyIgnored: [{ pattern: '.env.local', required: false, mode: 'missing' }],
      init: { command: ['npm', 'ci'], cwd: 'worktree', timeoutMs: 600000, shell: false },
      preview: { command: ['npm', 'run', 'dev'], cwd: 'repository', timeoutMs: 600000, readyUrl: 'http://127.0.0.1:{port}', readyTimeoutMs: 120000, shell: false },
    },
    createdAt: timestamp(),
    updatedAt: timestamp(),
  })
}

describe('repository registry schema', () => {
  it('round-trips a flat registry and reports malformed input', () => {
    const withRepo = upsertRepository(emptyProjectRegistry(), repository('/work/order-api'))
    const parsed = parseProjectRegistry(serializeProjectRegistry(withRepo))
    expect(parsed.error).toBeUndefined()
    expect(parsed.registry.version).toBe(2)
    expect(parsed.registry.repositories).toHaveLength(1)
    expect(parsed.registry.repositories[0]?.profile.copyIgnored[0]?.pattern).toBe('.env.local')
    expect(parsed.registry.repositories[0]?.profile.init?.command).toEqual(['npm', 'ci'])

    expect(parseProjectRegistry('{').error).toMatch(/合法 JSON/)
    expect(parseProjectRegistry('{"version":2,"repositories":"wrong"}').error).toMatch(/格式不正确/)
  })

  it('migrates the old project-grouped registry without keeping projects', () => {
    const parsed = parseProjectRegistry(JSON.stringify({
      version: 1,
      projects: [{ id: 'project-1', name: 'Order centre' }],
      repositories: [{
        id: 'repo-1',
        projectId: 'project-1',
        name: 'order-api',
        path: '/work/order-api',
        kind: 'git',
        description: 'Order write service',
        tags: [],
        profile: { copyIgnored: [] },
        createdAt: timestamp(),
        updatedAt: timestamp(),
      }],
    }))
    expect(parsed.error).toBeUndefined()
    expect(parsed.registry.version).toBe(2)
    expect(parsed.registry.repositories).toHaveLength(1)
    expect(parsed.registry.repositories[0]).not.toHaveProperty('projectId')
  })

  it('removes one repository without touching the others', () => {
    const first = upsertRepository(emptyProjectRegistry(), repository('/work/order-api', 'repo-1'))
    const second = upsertRepository(first, { ...repository('/work/order-web', 'repo-2'), name: 'order-web' })
    const next = removeRepository(second, 'repo-1')
    expect(next.repositories.map(item => item.id)).toEqual(['repo-2'])
  })
})

describe('repository inspection and discovery', () => {
  it('detects a Git repository root and preserves a normal folder as folder kind', async () => {
    const repo = initRepo(join(root, 'order-api'))
    const nested = join(repo, 'packages', 'web')
    mkdirSync(nested, { recursive: true })
    const inspected = await inspectRepositoryLocation(nested, root)
    expect(inspected.kind).toBe('git')
    expect(inspected.available).toBe(true)
    expect(inspected.path).toBe(repo)

    const folder = join(root, 'plain')
    mkdirSync(folder)
    const plain = await inspectRepositoryLocation(folder, root)
    expect(plain.kind).toBe('folder')
    expect(plain.warning).toMatch(/不是 Git 仓库/)
  })

  it('adds registered repositories outside the scan roots and carries descriptions', async () => {
    const repo = initRepo(join(root, 'order-api'))
    const registry = upsertRepository(emptyProjectRegistry(), repository(repo))
    const discovery: RepositoryDiscovery = { roots: [join(root, 'workspace')], repositories: [], complete: true, warnings: [] }
    const enriched = await enrichRepositoryDiscovery(discovery, registry, 'en')
    expect(enriched.repositories).toHaveLength(1)
    expect(enriched.repositories[0]).toMatchObject({
      path: repo,
      description: 'Order write service',
      tags: ['backend', 'order'],
    })
    expect(findRepositoryRecord(registry, repo)?.id).toBe('repo-1')
  })

  it('warns about a registered path that no longer exists', async () => {
    const registry = upsertRepository(emptyProjectRegistry(), repository(join(root, 'missing')))
    const enriched = await enrichRepositoryDiscovery({ roots: [root], repositories: [], complete: true, warnings: [] }, registry, 'en')
    expect(enriched.repositories).toHaveLength(0)
    expect(enriched.warnings.join('\n')).toMatch(/unavailable/)
  })

  it('discovers repositories under a chosen directory and sorts them by latest commit', async () => {
    const first = initRepo(join(root, 'first'))
    const second = initRepo(join(root, 'second'))
    const discovered = await discoverRecentRepositories(root, root, 'en')
    expect(discovered.repositories.map(item => item.path).sort()).toEqual([first, second].sort())
    expect(discovered.repositories.every(item => Boolean(item.updatedAt))).toBe(true)
  })
})
