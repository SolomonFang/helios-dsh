import { execFile } from 'node:child_process'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ChangeFile, ChangeList, ChangeType, RepositoryChangeSet, RepositoryTarget } from './domain.js'
import { isHeliosInternalFile, openRegularFile, readPrefix } from './revision.js'

const execute = promisify(execFile)

/** Upper bound for a single repository listing; keeps session records and SQLite rows small. */
export const MAX_FILES_PER_REPOSITORY = 200
/** Upper bound across every repository of one run. */
export const MAX_FILES_TOTAL = 400
const MAX_UNTRACKED_FILES = 200
const MAX_UNTRACKED_BYTES = 20000

async function git(cwd: string, args: string[], maxBuffer = 8 * 1024 * 1024) {
  return execute('git', args, { cwd, maxBuffer, windowsHide: true })
}

async function mapLimit<T, R>(items: T[], limit: number, operation: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const worker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++
      results[index] = await operation(items[index] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

export interface NameStatusEntry {
  /** Raw git status letter (`A`, `M`, `D`, `R`, …). */
  status: string
  path: string
  fromPath?: string
}

export interface NumstatEntry {
  path: string
  fromPath?: string
  additions?: number
  deletions?: number
  binary?: boolean
}

export interface UntrackedEntry {
  path: string
  additions?: number
  binary?: boolean
}

/**
 * Parse `git diff --name-status -z -M` output.
 *
 * Records are NUL separated: `STATUS\0path\0` for regular changes and
 * `R<score>\0fromPath\0path\0` for renames/copies.
 */
export function parseNameStatusZ(stdout: string): NameStatusEntry[] {
  const parts = stdout.split('\0')
  const entries: NameStatusEntry[] = []
  for (let index = 0; index < parts.length;) {
    const status = parts[index]
    if (!status) {
      index += 1
      continue
    }
    const code = status[0] ?? ''
    if (code === 'R' || code === 'C') {
      const fromPath = parts[index + 1] ?? ''
      const path = parts[index + 2] ?? ''
      index += 3
      if (path) entries.push(fromPath ? { status: code, path, fromPath } : { status: code, path })
      continue
    }
    const path = parts[index + 1] ?? ''
    index += 2
    if (path) entries.push({ status: code, path })
  }
  return entries
}

/**
 * Parse `git diff --numstat -z -M` output.
 *
 * Regular records are `add\tdel\tpath\0` (binary files use `-\t-`), while
 * renames are `add\tdel\t\0fromPath\0path\0`.
 */
export function parseNumstatZ(stdout: string): NumstatEntry[] {
  const parts = stdout.split('\0')
  const entries: NumstatEntry[] = []
  const numeric = (value: string | undefined): number | undefined => {
    if (!value || value === '-') return undefined
    const parsed = Number.parseInt(value, 10)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  for (let index = 0; index < parts.length;) {
    const record = parts[index]
    if (!record) {
      index += 1
      continue
    }
    const fields = record.split('\t')
    if (fields.length < 3) {
      index += 1
      continue
    }
    const [additions, deletions, path] = fields as [string, string, string]
    const added = numeric(additions)
    const removed = numeric(deletions)
    const binary = additions === '-' || deletions === '-'
    if (!path) {
      const fromPath = parts[index + 1] ?? ''
      const newPath = parts[index + 2] ?? ''
      index += 3
      if (newPath) {
        entries.push({
          path: newPath,
          ...(fromPath ? { fromPath } : {}),
          ...(added !== undefined ? { additions: added } : {}),
          ...(removed !== undefined ? { deletions: removed } : {}),
          ...(binary ? { binary: true } : {}),
        })
      }
      continue
    }
    index += 1
    entries.push({
      path,
      ...(added !== undefined ? { additions: added } : {}),
      ...(removed !== undefined ? { deletions: removed } : {}),
      ...(binary ? { binary: true } : {}),
    })
  }
  return entries
}

function changeTypeOf(status: string): ChangeType {
  switch (status[0]) {
    case 'A': return 'added'
    case 'D': return 'deleted'
    case 'R': return 'renamed'
    case 'C': return 'added'
    default: return 'modified'
  }
}

export interface BuildChangeOptions {
  perRepository?: number
}

export interface BuiltChanges {
  files: ChangeFile[]
  /** Real number of changed files, before the display truncation. */
  fileCount: number
  additions: number
  deletions: number
  binaryFiles: number
  truncated: boolean
  warnings: string[]
}

/** Merge name-status, numstat and untracked files into display-ready entries. */
export function buildChangeFiles(
  nameStatus: NameStatusEntry[],
  numstat: NumstatEntry[],
  untracked: UntrackedEntry[],
  options: BuildChangeOptions = {},
): BuiltChanges {
  const perRepository = Math.max(1, options.perRepository ?? MAX_FILES_PER_REPOSITORY)
  const statsByPath = new Map<string, NumstatEntry>()
  for (const entry of numstat) statsByPath.set(entry.path, entry)
  const files: ChangeFile[] = []
  for (const entry of nameStatus) {
    const stats = statsByPath.get(entry.path)
    files.push({
      path: entry.path,
      ...(entry.fromPath ? { fromPath: entry.fromPath } : {}),
      changeType: changeTypeOf(entry.status),
      ...(stats?.additions !== undefined ? { additions: stats.additions } : {}),
      ...(stats?.deletions !== undefined ? { deletions: stats.deletions } : {}),
      ...(stats?.binary ? { binary: true } : {}),
    })
  }
  for (const entry of untracked) {
    files.push({
      path: entry.path,
      changeType: 'added',
      ...(entry.additions !== undefined ? { additions: entry.additions } : {}),
      ...(entry.binary ? { binary: true } : {}),
    })
  }
  files.sort((left, right) => left.path.localeCompare(right.path))
  const additions = files.reduce((total, file) => total + (file.additions ?? 0), 0)
  const deletions = files.reduce((total, file) => total + (file.deletions ?? 0), 0)
  const binaryFiles = files.filter(file => file.binary).length
  const warnings: string[] = []
  // Keep every persisted record schema-valid: overlong paths cannot be shown and
  // would otherwise make `store.save` reject the whole snapshot.
  const displayable = files.filter(file => file.path.length <= 1000 && (file.fromPath?.length ?? 0) <= 1000)
  if (displayable.length !== files.length) warnings.push(`${files.length - displayable.length} file(s) with overlong paths were omitted.`)
  const truncated = displayable.length > perRepository
  if (truncated) warnings.push(`Only the first ${perRepository} of ${displayable.length} changed files are listed.`)
  if (binaryFiles) warnings.push(`${binaryFiles} binary file(s) have no line statistics.`)
  // Keep the count and the +/- totals describing the real change set; `files`
  // alone is capped for display, so a truncated list must not claim fewer files.
  return { files: displayable.slice(0, perRepository), fileCount: displayable.length, additions, deletions, binaryFiles, truncated, warnings }
}

async function countUntrackedLines(fullPath: string): Promise<{ additions?: number; binary?: boolean }> {
  const info = await lstat(fullPath)
  if (info.isSymbolicLink()) return { binary: true }
  if (!info.isFile()) return { binary: true }
  if (info.size > MAX_UNTRACKED_BYTES) return { binary: true }
  const file = await openRegularFile(fullPath)
  if (!file) return { binary: true }
  try {
    const content = await readPrefix(file.handle, MAX_UNTRACKED_BYTES + 1)
    if (content.includes(0) || content.length > MAX_UNTRACKED_BYTES) return { binary: true }
    if (!content.length) return { additions: 0 }
    let lines = 0
    for (const byte of content) if (byte === 0x0a) lines += 1
    if (content[content.length - 1] !== 0x0a) lines += 1
    return { additions: lines }
  } finally {
    await file.handle.close()
  }
}

export interface CollectChangesOptions {
  preview?: boolean
}

/**
 * True when `base` can be diffed against the worktree HEAD without producing a
 * reversed patch. An unreadable baseline keeps the previous behaviour: the diff
 * itself reports the error instead of silently switching baselines.
 */
async function baselineIsUsable(cwd: string, base: string): Promise<boolean> {
  try {
    await git(cwd, ['merge-base', '--is-ancestor', base, 'HEAD'])
    return true
  } catch {
    try {
      await git(cwd, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])
      await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
      return false
    } catch {
      return true
    }
  }
}

/**
 * Read the real Git state of one repository target.
 *
 * Isolated targets diff the worktree against the recorded delivery baseline;
 * non-isolated targets diff the original workspace against `HEAD`. Nothing here
 * mutates a repository, so it is safe to run for the read-only card.
 */
export async function collectRepositoryChanges(target: RepositoryTarget, _options: CollectChangesOptions = {}): Promise<RepositoryChangeSet> {
  const cwd = target.isolated ? target.path : target.sourcePath
  let base = target.isolated ? (target.deliveryBase ?? target.baseHead) : 'HEAD'
  const baseWarnings: string[] = []
  if (target.isolated && !target.deliveryBase && target.deliveryHead && target.deliveryHead !== target.baseHead) {
    // The HEAD carries commits but no usable patch baseline is recorded: listing
    // the run baseline would show someone else's history as this delivery.
    baseWarnings.push('The worktree HEAD moved without a recorded delivery baseline; only uncommitted changes are listed.')
    base = 'HEAD'
  } else if (target.isolated && base && !(await baselineIsUsable(cwd, base))) {
    // A baseline that is not an ancestor of the worktree HEAD (stale record after
    // an interrupted rebase) would list the source commits as reversed changes.
    baseWarnings.push(`The recorded baseline ${base.slice(0, 12)} is not an ancestor of the worktree HEAD; only uncommitted changes are listed.`)
    base = 'HEAD'
  }
  const baseValue = base ?? 'HEAD'
  try {
    if (target.isolated && !base) throw new Error('The isolated worktree has no recorded delivery baseline.')
    const [{ stdout: nameStatusOut }, { stdout: numstatOut }, { stdout: untrackedOut }] = await Promise.all([
      git(cwd, ['diff', '--name-status', '-z', '-M', baseValue, '--']),
      git(cwd, ['diff', '--numstat', '-z', '-M', baseValue, '--']),
      git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']),
    ])
    const nameStatus = parseNameStatusZ(nameStatusOut).filter(entry =>
      !isHeliosInternalFile(cwd, entry.path) && (!entry.fromPath || !isHeliosInternalFile(cwd, entry.fromPath)),
    )
    const numstat = parseNumstatZ(numstatOut)
    const untrackedPaths = untrackedOut.split('\0')
      .filter(path => path && !isHeliosInternalFile(cwd, path))
      .slice(0, MAX_UNTRACKED_FILES)
    const untracked = await mapLimit(untrackedPaths, 8, async path => ({ path, ...(await countUntrackedLines(join(cwd, path))) }))
    const built = buildChangeFiles(nameStatus, numstat, untracked)
    const warnings = [...baseWarnings, ...built.warnings]
    if (untrackedPaths.length >= MAX_UNTRACKED_FILES) warnings.push(`Untracked file discovery stopped at ${MAX_UNTRACKED_FILES} files.`)
    return {
      sourcePath: target.sourcePath,
      path: cwd,
      isolated: target.isolated,
      base: baseValue,
      files: built.files,
      fileCount: built.fileCount,
      additions: built.additions,
      deletions: built.deletions,
      binaryFiles: built.binaryFiles,
      truncated: built.truncated,
      warnings,
    }
  } catch (error) {
    return {
      sourcePath: target.sourcePath,
      path: cwd,
      isolated: target.isolated,
      base: baseValue,
      files: [],
      fileCount: 0,
      additions: 0,
      deletions: 0,
      binaryFiles: 0,
      truncated: false,
      warnings: [],
      error: (error instanceof Error ? error.message : String(error)).slice(0, 4000),
    }
  }
}

/** Collect the change list of every repository target of a run. */
export async function collectRunChanges(targets: RepositoryTarget[], options: CollectChangesOptions = {}): Promise<ChangeList> {
  const allCollected = await mapLimit(targets, 4, target => collectRepositoryChanges(target, options))
  const collected = allCollected.slice(0, 20)
  let remaining = MAX_FILES_TOTAL
  let truncated = allCollected.length > collected.length
  const sets: RepositoryChangeSet[] = []
  for (const set of collected) {
    if (remaining <= 0) {
      truncated = true
      sets.push({ ...set, files: [], truncated: true })
      continue
    }
    if (set.files.length > remaining) {
      truncated = true
      sets.push({ ...set, files: set.files.slice(0, remaining), truncated: true })
      remaining = 0
      continue
    }
    remaining -= set.files.length
    sets.push(set)
  }
  const warnings: string[] = []
  if (allCollected.length > collected.length) warnings.push(`Only the first ${collected.length} of ${allCollected.length} repositories are listed.`)
  if (truncated) warnings.push(`The change list was truncated at ${MAX_FILES_TOTAL} files.`)
  for (const set of sets) {
    if (set.error) warnings.push(`${set.sourcePath}: ${set.error}`)
    warnings.push(...set.warnings.map(warning => `${set.sourcePath}: ${warning}`))
  }
  const limitedWarnings = [...new Set(warnings)].slice(0, 20).map(warning => warning.slice(0, 2000))
  return {
    capturedAt: new Date().toISOString(),
    preview: options.preview ?? false,
    truncated: truncated || sets.some(set => set.truncated),
    sets,
    totalFiles: sets.reduce((total, set) => total + set.fileCount, 0),
    totalAdditions: sets.reduce((total, set) => total + set.additions, 0),
    totalDeletions: sets.reduce((total, set) => total + set.deletions, 0),
    warnings: limitedWarnings,
  }
}
