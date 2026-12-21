import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepositoryDiscovery } from '../src/repository.js'
import {
  enrichRepositoryDiscovery,
  findRepositoryRecord,
  inspectRepositoryLocation,
} from '../src/projects.js'
import {
  emptyProjectRegistry,
  parseProjectRegistry,
  projectRecordSchema,
  removeProject,
  repositoryRecordSchema,
  serializeProjectRegistry,
  upsertProject,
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

function project(id = 'project-1') {
  return projectRecordSchema.parse({
    id,
    name: 'Order centre',
    description: 'Owns order placement and cancellation',
    createdAt: timestamp(),
    updatedAt: timestamp(),
  })
}

function repository(path: string, id = 'repo-1', projectId = 'project-1') {
  return repositoryRecordSchema.parse({
    id,
    projectId,
    name: 'order-api',
    path,
    kind: 'git',
    description: 'Order write service',
    tags: ['backend', 'order'],
    createdAt: timestamp(),
    updatedAt: timestamp(),
  })
}

describe('project registry schema', () => {
  it('round-trips a valid registry and reports malformed input', () => {
    const empty = emptyProjectRegistry()
    const withProject = upsertProject(empty, project())
    const withRepo = upsertRepository(withProject, repository('/work/order-api'))
    const parsed = parseProjectRegistry(serializeProjectRegistry(withRepo))
    expect(parsed.error).toBeUndefined()
    expect(parsed.registry.projects).toHaveLength(1)
    expect(parsed.registry.repositories).toHaveLength(1)
    expect(parsed.registry.repositories[0]?.profile.copyIgnored).toEqual([])

    expect(parseProjectRegistry('{').error).toMatch(/合法 JSON/)
    expect(parseProjectRegistry('{"version":1,"projects":"wrong"}').error).toMatch(/格式不正确/)
  })

  it('clears a removed project from its repositories', () => {
    const registry = upsertRepository(upsertProject(emptyProjectRegistry(), project()), repository('/work/order-api'))
    const next = removeProject(registry, 'project-1')
    expect(next.projects).toHaveLength(0)
    expect(next.repositories[0]?.projectId).toBeUndefined()
  })
})

describe('repository inspection and discovery enrichment', () => {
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
    const registry = upsertRepository(upsertProject(emptyProjectRegistry(), project()), repository(repo))
    const discovery: RepositoryDiscovery = { roots: [join(root, 'workspace')], repositories: [], complete: true, warnings: [] }
    const enriched = await enrichRepositoryDiscovery(discovery, registry, 'en')
    expect(enriched.repositories).toHaveLength(1)
    expect(enriched.repositories[0]).toMatchObject({
      path: repo,
      description: 'Order write service',
      projectName: 'Order centre',
      tags: ['backend', 'order'],
    })
    expect(findRepositoryRecord(registry, repo)?.id).toBe('repo-1')
  })

  it('warns about a registered path that no longer exists', async () => {
    const registry = upsertRepository(upsertProject(emptyProjectRegistry(), project()), repository(join(root, 'missing')))
    const enriched = await enrichRepositoryDiscovery({ roots: [root], repositories: [], complete: true, warnings: [] }, registry, 'en')
    expect(enriched.repositories).toHaveLength(0)
    expect(enriched.warnings.join('\n')).toMatch(/unavailable/)
  })
})
