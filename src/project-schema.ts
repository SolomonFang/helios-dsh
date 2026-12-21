import { z } from 'zod'

/**
 * User-owned project catalogue.
 *
 * This module is intentionally free of Node-only imports: the Host uses it to
 * validate the persisted registry, and the Client uses the same schema to edit
 * it. Paths and command execution live in `projects.ts`.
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

export const projectRecordSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(''),
  baseBranch: z.string().max(200).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const repositoryRecordSchema = z.object({
  id: z.string().min(1).max(100),
  projectId: z.string().min(1).max(100).optional(),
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

export const projectRegistrySchema = z.object({
  version: z.literal(1),
  projects: z.array(projectRecordSchema).max(200).default([]),
  repositories: z.array(repositoryRecordSchema).max(500).default([]),
})

export type RepositoryCommand = z.infer<typeof repositoryCommandSchema>
export type RepositoryPreview = z.infer<typeof repositoryPreviewSchema>
export type RepositoryCopyRule = z.infer<typeof repositoryCopyRuleSchema>
export type RepositoryProfile = z.infer<typeof repositoryProfileSchema>
export type ProjectRecord = z.infer<typeof projectRecordSchema>
export type RepositoryRecord = z.infer<typeof repositoryRecordSchema>
export type ProjectRegistry = z.infer<typeof projectRegistrySchema>

export function emptyProjectRegistry(): ProjectRegistry {
  return { version: 1, projects: [], repositories: [] }
}

function formatIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>): string {
  return issues.slice(0, 6).map(issue => {
    const path = issue.path.map(String).join('.')
    return path ? `${path}: ${issue.message}` : issue.message
  }).join('; ')
}

/** Parse the persisted JSON, returning an empty registry plus an actionable error on bad input. */
export function parseProjectRegistry(raw: string | undefined): { registry: ProjectRegistry; error?: string } {
  if (!raw || !raw.trim()) return { registry: emptyProjectRegistry() }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (error) {
    return { registry: emptyProjectRegistry(), error: `项目注册表不是合法 JSON：${error instanceof Error ? error.message : String(error)}` }
  }
  const parsed = projectRegistrySchema.safeParse(value)
  if (!parsed.success) {
    return { registry: emptyProjectRegistry(), error: `项目注册表格式不正确：${formatIssues(parsed.error.issues)}` }
  }
  return { registry: parsed.data }
}

export function serializeProjectRegistry(registry: ProjectRegistry): string {
  return JSON.stringify(projectRegistrySchema.parse(registry), null, 2)
}

export function upsertProject(registry: ProjectRegistry, project: ProjectRecord): ProjectRegistry {
  const projects = registry.projects.filter(item => item.id !== project.id)
  projects.push(project)
  return { ...registry, projects: projects.sort((left, right) => left.name.localeCompare(right.name)) }
}

export function removeProject(registry: ProjectRegistry, id: string): ProjectRegistry {
  return {
    ...registry,
    projects: registry.projects.filter(project => project.id !== id),
    repositories: registry.repositories.map(repository => {
      if (repository.projectId !== id) return repository
      const { projectId: _removed, ...rest } = repository
      return { ...rest, updatedAt: new Date().toISOString() }
    }),
  }
}

export function upsertRepository(registry: ProjectRegistry, repository: RepositoryRecord): ProjectRegistry {
  const repositories = registry.repositories.filter(item => item.id !== repository.id)
  repositories.push(repository)
  return { ...registry, repositories: repositories.sort((left, right) => left.name.localeCompare(right.name)) }
}

export function removeRepository(registry: ProjectRegistry, id: string): ProjectRegistry {
  return { ...registry, repositories: registry.repositories.filter(repository => repository.id !== id) }
}

export function repositoriesOfProject(registry: ProjectRegistry, projectId: string): RepositoryRecord[] {
  return registry.repositories.filter(repository => repository.projectId === projectId)
}

export function unassignedRepositories(registry: ProjectRegistry): RepositoryRecord[] {
  return registry.repositories.filter(repository => !repository.projectId || !registry.projects.some(project => project.id === repository.projectId))
}
