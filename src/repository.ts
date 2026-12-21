import { lstat, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, resolve, sep } from 'node:path'
import { runGit } from './git.js'
import { pick, type HeliosLanguage } from './language.js'

const maxDepth = 5
const maxRepositories = 200
const maxDirectories = 20000
const skippedDirectories = new Set([
  '.git', '.hg', '.svn', '.cache', '.next', '.nuxt', '.turbo', '.venv',
  'node_modules', 'dist', 'build', 'out', 'target', 'coverage', 'vendor',
])

/** Canonicalize an agent-selected path so trailing slashes and symlinks match discovery results. */
export async function normalizeRepositoryPath(path: string, cwd: string): Promise<string> {
  const absolute = resolve(cwd, path)
  try {
    return await realpath(absolute)
  } catch {
    return absolute
  }
}

/** Whether `path` is `root` itself or a directory inside it. */
export function pathCovers(root: string, path: string): boolean {
  const comparable = process.platform === 'win32' ? { root: root.toLowerCase(), path: path.toLowerCase() } : { root, path }
  return comparable.path === comparable.root || comparable.path.startsWith(`${comparable.root}${sep}`)
}

export interface DiscoveredRepository {
  name: string
  path: string
  primary: boolean
  /** Operator-authored summary from the repository registry. */
  description?: string
  /** Operator-authored tags used only for locating the repository. */
  tags?: string[]
  /** Human-readable project name from the registry. */
  projectName?: string
}

export interface RepositoryDiscovery {
  roots: string[]
  repositories: DiscoveredRepository[]
  complete: boolean
  warnings: string[]
}

async function repositoryRoot(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(cwd, ['-C', cwd, 'rev-parse', '--show-toplevel'], { maxBuffer: 1024 * 1024 })
    const path = stdout.trim()
    return path ? realpath(path) : undefined
  } catch {
    return undefined
  }
}

function expandRoot(root: string, cwd: string): string {
  const expanded = root === '~' ? homedir() : root.startsWith('~/') ? resolve(homedir(), root.slice(2)) : root
  return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded)
}

async function hasGitMarker(path: string): Promise<boolean> {
  try {
    await lstat(resolve(path, '.git'))
    return true
  } catch {
    return false
  }
}

export async function discoverRepositories(cwd: string, configuredRoots: string[], language: HeliosLanguage = 'zh'): Promise<RepositoryDiscovery> {
  const primary = await repositoryRoot(cwd)
  const roots: string[] = []
  const warnings: string[] = []
  const repositories = new Map<string, DiscoveredRepository>()
  let complete = true
  let visited = 0
  let stopped = false
  let depthLimited = false

  for (const configuredRoot of [cwd, ...configuredRoots]) {
    const expanded = expandRoot(configuredRoot.trim(), cwd)
    if (!expanded || roots.includes(expanded)) continue
    try {
      const canonical = await realpath(expanded)
      if (!roots.includes(canonical)) roots.push(canonical)
    } catch {
      complete = false
      warnings.push(pick(language, `无法访问授权目录：${expanded}`, `Cannot access authorized directory: ${expanded}`))
    }
  }

  if (primary) repositories.set(primary, { name: basename(primary), path: primary, primary: true })

  const queue = roots.map(path => ({ path, depth: 0 }))
  const queued = new Set(roots)
  for (let index = 0; index < queue.length && !stopped; index += 1) {
    const item = queue[index]
    if (!item) continue
    visited += 1
    if (visited > maxDirectories) {
      complete = false
      warnings.push(pick(language, `扫描目录超过 ${maxDirectories} 个，结果可能不完整；请缩小授权目录范围。`, `Scanned more than ${maxDirectories} directories; results may be incomplete. Narrow the authorized roots.`))
      break
    }

    if (await hasGitMarker(item.path)) {
      const root = await repositoryRoot(item.path) ?? await realpath(item.path)
      if (!repositories.has(root)) {
        if (repositories.size >= maxRepositories) {
          complete = false
          warnings.push(pick(language, `发现仓库超过 ${maxRepositories} 个，结果可能不完整；请缩小授权目录范围。`, `Found more than ${maxRepositories} repositories; results may be incomplete. Narrow the authorized roots.`))
          stopped = true
          break
        }
        repositories.set(root, { name: basename(root), path: root, primary: root === primary })
      }
    }

    let entries
    try {
      entries = await readdir(item.path, { withFileTypes: true })
    } catch {
      complete = false
      warnings.push(pick(language, `无法读取目录：${item.path}`, `Cannot read directory: ${item.path}`))
      continue
    }
    if (item.depth >= maxDepth) {
      // Only report a real truncation: a depth-5 directory with no child
      // directory is fully scanned.
      if (entries.some(entry => entry.isDirectory() && !entry.isSymbolicLink() && !skippedDirectories.has(entry.name) && !entry.name.startsWith('.'))) depthLimited = true
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || skippedDirectories.has(entry.name) || entry.name.startsWith('.')) continue
      const path = resolve(item.path, entry.name)
      if (queued.has(path)) continue
      if (queued.size >= maxDirectories) {
        complete = false
        warnings.push(pick(language, `扫描目录超过 ${maxDirectories} 个，结果可能不完整；请缩小授权目录范围。`, `Scanned more than ${maxDirectories} directories; results may be incomplete. Narrow the authorized roots.`))
        stopped = true
        break
      }
      queued.add(path)
      queue.push({ path, depth: item.depth + 1 })
    }
  }

  if (depthLimited) {
    complete = false
    warnings.push(pick(language, `扫描深度达到 ${maxDepth} 层，更深目录未扫描；结果可能不完整，请缩小授权目录范围。`, `Repository discovery stopped at the ${maxDepth}-level depth cap; deeper directories were not scanned. Narrow the authorized roots.`))
  }

  return {
    roots,
    repositories: [...repositories.values()].sort((left, right) => Number(right.primary) - Number(left.primary) || left.path.localeCompare(right.path)),
    complete,
    warnings: [...new Set(warnings)],
  }
}
