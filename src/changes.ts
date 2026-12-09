import { isUtf8 } from 'node:buffer'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join, win32 } from 'node:path'
import { MAX_FILE_DIFF_BYTES } from './domain.js'
import type { ChangeFile, ChangeList, ChangeType, RepositoryChangeSet, RepositoryTarget } from './domain.js'
import { runGit } from './git.js'
import { isHeliosInternalFile, isSensitivePath, openRegularFile, readPrefix } from './revision.js'

/** Upper bound for a single repository listing; keeps session records and SQLite rows small. */
export const MAX_FILES_PER_REPOSITORY = 200
/** Upper bound across every repository of one run. */
export const MAX_FILES_TOTAL = 400
const MAX_UNTRACKED_FILES = 200
const MAX_UNTRACKED_BYTES = 20000

async function git(cwd: string, args: string[], maxBuffer = 8 * 1024 * 1024) {
  return runGit(cwd, args, { maxBuffer })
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
    const [additions, deletions] = fields
    const path = fields.slice(2).join('\t')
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

export const MAX_RUN_DIFF_BYTES = 128 * 1024
const safeBaseline = /^(HEAD|[0-9a-f]{4,64})$/i
const safeDiff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short']
type DiffPreview = NonNullable<ChangeFile['diffPreview']>

function safeRelativePath(path: string): boolean {
  return !win32.isAbsolute(path) && !path.includes('\\') && !path.includes('\0') &&
    path.split('/').every(part => !!part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
}

function boundedPreview(text: string, limit: number): DiffPreview {
  const bytes = Buffer.from(text)
  if (bytes.length <= limit) return { text }
  // Streaming decode omits an incomplete UTF-8 character at the boundary.
  return { text: new TextDecoder().decode(bytes.subarray(0, limit), { stream: true }), truncated: true, reason: 'limit' }
}

/** Capture exactly one file. Treat saved paths and Git pathspec metacharacters as data. */
export async function captureFileDiffPreview(cwd: string, base: string, file: ChangeFile, untracked: boolean, head?: string): Promise<DiffPreview> {
  const paths = file.fromPath === undefined ? [file.path] : [file.fromPath, file.path]
  if (paths.some(path => !safeRelativePath(path) || isHeliosInternalFile(cwd, path))) return { reason: 'unavailable' }
  if (paths.some(isSensitivePath)) return { reason: 'sensitive' }
  if (file.binary) return { reason: 'binary' }
  if (!safeBaseline.test(base) || (head !== undefined && (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) || untracked))) return { reason: 'unavailable' }
  try {
    const root = await realpath(cwd)
    for (const path of head ? [] : paths) {
      const full = join(root, path)
      const info = await lstat(full).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return undefined
      })
      if (info && (!info.isFile() || await realpath(full) !== full)) return { reason: 'unavailable' }
    }
    if (untracked) {
      if (file.changeType !== 'added' || file.fromPath) return { reason: 'unavailable' }
      const { stdout } = await git(root, ['--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', file.path])
      if (stdout !== `${file.path}\0`) return { reason: 'unavailable' }
      const path = join(root, file.path)
      if (await realpath(dirname(path)) !== dirname(path)) return { reason: 'unavailable' }
      const opened = await openRegularFile(path)
      if (!opened) return { reason: 'unavailable' }
      try {
        if (opened.size > MAX_UNTRACKED_BYTES) return { reason: 'limit' }
        const content = await readPrefix(opened.handle, MAX_UNTRACKED_BYTES + 1)
        const current = await lstat(path)
        const held = await opened.handle.stat()
        if (current.ino !== held.ino || current.dev !== held.dev || await realpath(path) !== path) return { reason: 'unavailable' }
        if (content.length > MAX_UNTRACKED_BYTES) return { reason: 'limit' }
        if (content.includes(0) || !isUtf8(content)) return { reason: 'binary' }
        const lines = content.toString('utf8').split('\n')
        const newline = lines.at(-1) === ''
        if (newline) lines.pop()
        const header = `--- /dev/null\n+++ b/${file.path}\n`
        const hunk = lines.length ? `@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}\n` : ''
        return boundedPreview(header + hunk + (newline ? '' : '\\ No newline at end of file\n'), MAX_FILE_DIFF_BYTES)
      } finally {
        await opened.handle.close()
      }
    }
    const { stdout } = await git(root, ['--literal-pathspecs', ...safeDiff, '--raw', '-z', '--patch', '-M', base, ...(head ? [head] : []), '--', ...paths], 4 * MAX_FILE_DIFF_BYTES)
    // A literal pathspec can still select a directory. Validate the modes and
    // exact paths from the SAME diff before returning any of its patch bytes.
    const split = stdout.indexOf('\0\0')
    if (split < 0) return { reason: 'unavailable' }
    const [record, ...actual] = stdout.slice(0, split).split('\0')
    if (!/^:(?:000000|100644|100755) (?:000000|100644|100755) /.test(record ?? '') ||
        actual.length !== paths.length || paths.some((path, i) => path !== actual[i])) return { reason: 'unavailable' }
    const patch = stdout.slice(split + 2)
    if (patch.includes('\0') || /^Binary files .* differ$/m.test(patch)) return { reason: 'binary' }
    return boundedPreview(patch, MAX_FILE_DIFF_BYTES)
  } catch (error) {
    return { reason: (error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'limit' : 'unavailable' }
  }
}

async function countUntrackedLines(fullPath: string): Promise<{ additions?: number; binary?: boolean }> {
  const info = await lstat(fullPath)
  if (info.isSymbolicLink()) return {}
  if (!info.isFile()) return { binary: true }
  if (info.size > MAX_UNTRACKED_BYTES) return {}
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
  const untracked = new Set<string>()
  const result = await listRepositoryChanges(target, untracked)
  await attachPreviews(result, untracked, MAX_RUN_DIFF_BYTES)
  return result
}

async function attachPreviews(set: RepositoryChangeSet, untracked: Set<string>, budget: number): Promise<number> {
  for (const file of set.files) {
    const preview: DiffPreview = budget > 0 ? await captureFileDiffPreview(set.head ? set.sourcePath : set.path, set.base, file, untracked.has(file.path), set.head) : { reason: 'limit' }
    file.diffPreview = preview.text && Buffer.byteLength(preview.text) > budget ? boundedPreview(preview.text, budget) : preview
    budget -= Buffer.byteLength(file.diffPreview.text ?? '')
  }
  return budget
}

async function listRepositoryChanges(target: RepositoryTarget, untrackedSet: Set<string>): Promise<RepositoryChangeSet> {
  const head = target.checkpointed ? target.deliveryHead : undefined
  const cwd = target.isolated && !head ? target.path : target.sourcePath
  let base = target.isolated ? (target.deliveryBase ?? target.baseHead) : 'HEAD'
  const baseWarnings: string[] = []
  if (target.isolated && !target.deliveryBase && target.deliveryHead && target.deliveryHead !== target.baseHead) {
    // The HEAD carries commits but no usable patch baseline is recorded: listing
    // the run baseline would show someone else's history as this delivery.
    baseWarnings.push('The worktree HEAD moved without a recorded delivery baseline; only uncommitted changes are listed.')
    base = 'HEAD'
  } else if (!head && target.isolated && base && (!safeBaseline.test(base) || !(await baselineIsUsable(cwd, base)))) {
    // A baseline that is not an ancestor of the worktree HEAD (stale record after
    // an interrupted rebase) would list the source commits as reversed changes.
    baseWarnings.push(`The recorded baseline ${base.slice(0, 12)} is not an ancestor of the worktree HEAD; only uncommitted changes are listed.`)
    base = 'HEAD'
  }
  const baseValue = base ?? 'HEAD'
  try {
    if (target.isolated && !base) throw new Error('The isolated worktree has no recorded delivery baseline.')
    if (head && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) throw new Error('Invalid delivery SHA.')
    if (!safeBaseline.test(baseValue)) throw new Error('Invalid delivery baseline.')
    const range = head ? [baseValue, head] : [baseValue]
    const [{ stdout: nameStatusOut }, { stdout: numstatOut }, { stdout: untrackedOut }] = await Promise.all([
      git(cwd, [...safeDiff, '--name-status', '-z', '-M', ...range, '--']),
      git(cwd, [...safeDiff, '--numstat', '-z', '-M', ...range, '--']),
      head ? { stdout: '' } : git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']),
    ])
    const nameStatus = parseNameStatusZ(nameStatusOut).filter(entry =>
      !isHeliosInternalFile(cwd, entry.path) && (!entry.fromPath || !isHeliosInternalFile(cwd, entry.fromPath)),
    )
    const numstat = parseNumstatZ(numstatOut)
    const untrackedPaths = untrackedOut.split('\0')
      .filter(path => path && !isHeliosInternalFile(cwd, path))
      .slice(0, MAX_UNTRACKED_FILES)
    const root = await realpath(cwd)
    const untracked = await mapLimit(untrackedPaths, 8, async path => {
      untrackedSet.add(path)
      if (!safeRelativePath(path) || isSensitivePath(path)) return { path }
      try {
        const full = join(root, path)
        if (await realpath(dirname(full)) !== dirname(full)) return { path }
        return { path, ...(await countUntrackedLines(full)) }
      } catch {
        return { path }
      }
    })
    const built = buildChangeFiles(nameStatus, numstat, untracked)
    const warnings = [...baseWarnings, ...built.warnings]
    if (untrackedPaths.length >= MAX_UNTRACKED_FILES) warnings.push(`Untracked file discovery stopped at ${MAX_UNTRACKED_FILES} files.`)
    return {
      sourcePath: target.sourcePath,
      path: target.isolated ? target.path : cwd,
      ...(head ? { head } : {}),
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
      path: target.isolated ? target.path : cwd,
      ...(head ? { head } : {}),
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
  const selected = targets.slice(0, 20)
  const listings = await mapLimit(selected, 4, async target => {
    const untracked = new Set<string>()
    return { set: await listRepositoryChanges(target, untracked), untracked }
  })
  let remaining = MAX_FILES_TOTAL
  let truncated = targets.length > selected.length
  let budget = MAX_RUN_DIFF_BYTES
  const sets: RepositoryChangeSet[] = []
  for (const { set, untracked } of listings) {
    if (set.files.length > remaining) {
      truncated = true
      set.truncated = true
      set.files = set.files.slice(0, remaining)
    }
    remaining -= set.files.length
    budget = await attachPreviews(set, untracked, budget)
    sets.push(set)
  }
  const warnings: string[] = []
  if (targets.length > selected.length) warnings.push(`Only the first ${selected.length} of ${targets.length} repositories are listed.`)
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
