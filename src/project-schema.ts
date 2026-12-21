import { z } from 'zod'

/**
 * User-owned repository catalogue.
 *
 * A repository is the unit of registration: there is no project wrapper. This
 * module is intentionally free of Node-only imports so the Host can validate
 * the persisted registry and the Client can edit the same shape.
 */
export const repositoryCommandSchema = z.object({
  command: z.array(z.string().min(1).max(500)).min(1).max(50),
  cwd: z.enum(['worktree', 'repository']).default('worktree'),
  timeoutMs: z.number().int().min(1000).max(1_800_000).default(600_000),
  env: z.record(z.string().max(200), z.string().max(2000)).optional(),
  shell: z.boolean().default(false),
})

export const repositoryPreviewSchema = repositoryCommandSchema.extend({
  readyUrl: z.string().max(1000).optional(),
  readyTimeoutMs: z.number().int().min(1000).max(600_000).default(120_000),
})

export const repositoryCopyRuleSchema = z.object({
  pattern: z.string().min(1).max(500),
  required: z.boolean().default(false),
  mode: z.enum(['missing', 'overwrite']).default('missing'),
})

export const repositoryProfileSchema = z.object({
  copyIgnored: z.array(repositoryCopyRuleSchema).max(100).default([]),
  init: repositoryCommandSchema.optional(),
  preview: repositoryPreviewSchema.optional(),
})

export const repositoryRecordSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  path: z.string().min(1).max(4096),
  remote: z.string().max(1000).optional(),
  kind: z.enum(['git', 'folder']).default('git'),
  description: z.string().max(2000).default(''),
  tags: z.array(z.string().min(1).max(50)).max(20).default([]),
  profile: repositoryProfileSchema.default(() => repositoryProfileSchema.parse({})),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const repositoryRegistrySchema = z.object({
  version: z.literal(2),
  repositories: z.array(repositoryRecordSchema).max(500).default([]),
})

export const recentRepositorySchema = z.object({
  name: z.string().min(1).max(200),
  path: z.string().min(1).max(4096),
  primary: z.boolean(),
  updatedAt: z.string().datetime().optional(),
})

export type RepositoryCommand = z.infer<typeof repositoryCommandSchema>
export type RepositoryPreview = z.infer<typeof repositoryPreviewSchema>
export type RepositoryCopyRule = z.infer<typeof repositoryCopyRuleSchema>
export type RepositoryProfile = z.infer<typeof repositoryProfileSchema>
export type RepositoryRecord = z.infer<typeof repositoryRecordSchema>
export type RepositoryRegistry = z.infer<typeof repositoryRegistrySchema>
export type RecentRepository = z.infer<typeof recentRepositorySchema>

/** Backward-compatible name used by the run and remote layers. */
export type ProjectRegistry = RepositoryRegistry

export function emptyProjectRegistry(): RepositoryRegistry {
  return { version: 2, repositories: [] }
}

function formatIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string {
  return issues.slice(0, 6).map(issue => {
    const path = issue.path.map(String).join('.')
    return path ? `${path}: ${issue.message}` : issue.message
  }).join('; ')
}

/**
 * Parse the persisted JSON, migrating the old project-grouped shape.
 *
 * Version 1 wrapped repositories in projects and carried `projectId`. The
 * new model deliberately drops that wrapper, so migration keeps the
 * repositories and ignores the project metadata.
 */
export function parseProjectRegistry(raw: string | undefined): { registry: RepositoryRegistry; error?: string } {
  if (!raw || !raw.trim()) return { registry: emptyProjectRegistry() }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (error) {
    return { registry: emptyProjectRegistry(), error: `仓库注册表不是合法 JSON：${error instanceof Error ? error.message : String(error)}` }
  }
  const candidate = value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : value
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    const record = candidate as Record<string, unknown>
    if (record.version === 1) {
      const repositories = Array.isArray(record.repositories) ? record.repositories : []
      return parseRepositoryRegistry({ version: 2, repositories })
    }
  }
  return parseRepositoryRegistry(candidate)
}

function parseRepositoryRegistry(value: unknown): { registry: RepositoryRegistry; error?: string } {
  const parsed = repositoryRegistrySchema.safeParse(value)
  if (!parsed.success) {
    return { registry: emptyProjectRegistry(), error: `仓库注册表格式不正确：${formatIssues(parsed.error.issues)}` }
  }
  return { registry: parsed.data }
}

export function serializeProjectRegistry(registry: RepositoryRegistry): string {
  return JSON.stringify(repositoryRegistrySchema.parse(registry), null, 2)
}

export function upsertRepository(registry: RepositoryRegistry, repository: RepositoryRecord): RepositoryRegistry {
  const repositories = registry.repositories.filter(item => item.id !== repository.id)
  repositories.push(repository)
  return { ...registry, repositories: repositories.sort((left, right) => left.name.localeCompare(right.name)) }
}

export function removeRepository(registry: RepositoryRegistry, id: string): RepositoryRegistry {
  return { ...registry, repositories: registry.repositories.filter(repository => repository.id !== id) }
}
