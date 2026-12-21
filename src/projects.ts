import { lstat, realpath } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import { runGitResult } from './git.js'
import type { HeliosLanguage } from './language.js'
import { pick } from './language.js'
import type { DiscoveredRepository, RepositoryDiscovery } from './repository.js'
import type { ProjectRegistry, RepositoryRecord } from './project-schema.js'

export interface RepositoryInspection {
  path: string
  name: string
  kind: 'git' | 'folder'
  available: boolean
  topLevel?: string
  remote?: string
  branch?: string
  warning?: string
}

function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return resolve(homedir(), path.slice(2))
  return path
}

function absolutePath(path: string, cwd: string): string {
  const expanded = expandHome(path.trim())
  return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded)
}

/** Inspect a directory the operator selected, without trusting its contents. */
export async function inspectRepositoryLocation(input: string, cwd: string): Promise<RepositoryInspection> {
  const requested = absolutePath(input, cwd)
  let canonical = requested
  try {
    const info = await lstat(requested)
    if (!info.isDirectory()) throw new Error('not a directory')
    canonical = await realpath(requested)
  } catch (error) {
    return {
      path: requested,
      name: basename(requested),
      kind: 'folder',
      available: false,
      warning: `目录不存在或不可访问：${requested}（${error instanceof Error ? error.message : String(error)}）`,
    }
  }

  const top = await runGitResult(canonical, ['rev-parse', '--show-toplevel'])
  if (!top.ok || !top.stdout.trim()) {
    return {
      path: canonical,
      name: basename(canonical),
      kind: 'folder',
      available: true,
      warning: '该目录不是 Git 仓库；可以注册，但无法使用 Worktree 隔离和补丁应用。',
    }
  }

  const topLevel = await realpath(top.stdout.trim()).catch(() => top.stdout.trim())
  const [remote, branch] = await Promise.all([
    runGitResult(topLevel, ['config', '--get', 'remote.origin.url']),
    runGitResult(topLevel, ['symbolic-ref', '--short', 'HEAD']),
  ])
  return {
    path: topLevel,
    name: basename(topLevel),
    kind: 'git',
    available: true,
    topLevel,
    ...(remote.ok && remote.stdout.trim() ? { remote: remote.stdout.trim() } : {}),
    ...(branch.ok && branch.stdout.trim() ? { branch: branch.stdout.trim() } : {}),
    ...(topLevel !== canonical ? { warning: '所选目录是仓库子目录，已提升为仓库根目录。' } : {}),
  }
}

function projectName(registry: ProjectRegistry, projectId: string | undefined): string | undefined {
  if (!projectId) return undefined
  return registry.projects.find(project => project.id === projectId)?.name
}

function registryRepository(repository: RepositoryRecord, project: string | undefined): DiscoveredRepository {
  return {
    name: repository.name,
    path: repository.path,
    primary: false,
    ...(repository.description ? { description: repository.description } : {}),
    ...(repository.tags.length ? { tags: repository.tags } : {}),
    ...(project ? { projectName: project } : {}),
  }
}

/**
 * Merge registered repositories into automatic discovery.
 *
 * Registration is an overlay: unregistered repositories discovered under the
 * workspace or authorized roots still appear, while a registered path is
 * available even when it sits outside those roots. Missing paths become
 * warnings instead of silently disappearing.
 */
export async function enrichRepositoryDiscovery(
  discovery: RepositoryDiscovery,
  registry: ProjectRegistry,
  language: HeliosLanguage = 'zh',
): Promise<RepositoryDiscovery> {
  const repositories = new Map(discovery.repositories.map(repository => [repository.path, repository]))
  const warnings = [...discovery.warnings]
  const seenRegistryPaths = new Map<string, string>()

  for (const repository of registry.repositories) {
    const inspected = await inspectRepositoryLocation(repository.path, process.cwd())
    if (!inspected.available) {
      warnings.push(pick(language,
        `已注册仓库不可用：${repository.name}（${repository.path}）`,
        `Registered repository is unavailable: ${repository.name} (${repository.path})`))
      continue
    }
    const previous = seenRegistryPaths.get(inspected.path)
    if (previous) {
      warnings.push(pick(language,
        `项目注册表里有重复路径：${inspected.path}（${previous} 与 ${repository.name}）`,
        `The project registry contains a duplicate path: ${inspected.path} (${previous} and ${repository.name})`))
      continue
    }
    seenRegistryPaths.set(inspected.path, repository.name)

    const existing = repositories.get(inspected.path)
    if (existing) {
      const project = projectName(registry, repository.projectId)
      repositories.set(inspected.path, {
        ...existing,
        ...(repository.description || existing.description ? { description: repository.description || existing.description } : {}),
        ...(repository.tags.length ? { tags: repository.tags } : {}),
        ...(project ? { projectName: project } : {}),
      })
      continue
    }
    if (inspected.kind === 'folder' && repository.kind === 'git') {
      warnings.push(pick(language,
        `已注册仓库不再是 Git 仓库：${repository.name}（${inspected.path}）`,
        `Registered repository is no longer a Git repository: ${repository.name} (${inspected.path})`))
    }
    repositories.set(inspected.path, registryRepository({ ...repository, path: inspected.path }, projectName(registry, repository.projectId)))
  }

  return {
    ...discovery,
    repositories: [...repositories.values()].sort((left, right) => Number(right.primary) - Number(left.primary) || left.path.localeCompare(right.path)),
    warnings: [...new Set(warnings)],
  }
}

/** Match a selected repository path to its registry record. */
export function findRepositoryRecord(registry: ProjectRegistry, path: string): RepositoryRecord | undefined {
  const canonical = (value: string): string => {
    const expanded = expandHome(value)
    try { return realpathSync(expanded) } catch { return resolve(expanded) }
  }
  const normalized = canonical(path)
  return registry.repositories.find(repository => canonical(repository.path) === normalized)
    ?? registry.repositories
      .filter(repository => {
        const root = canonical(repository.path)
        return normalized === root || normalized.startsWith(`${root}${process.platform === 'win32' ? '\\' : '/'}`)
      })
      .sort((left, right) => right.path.length - left.path.length)[0]
}
