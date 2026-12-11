import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { runGitResult } from './git.js'
import { safeRelativePath } from './paths.js'

const CONFLICT_MARKER = /^(?:<{7}|>{7}|\|{7})(?:[ \t]|$)/m
const MAX_CONFLICT_SCAN_BYTES = 2 * 1024 * 1024
/** Upper bound for conflict paths that can be verified and staged automatically. */
export const MAX_CONFLICT_FILES = 200

/** Fail-closed message for a conflict set too large to verify file by file. */
export function conflictLimitError(paths: string[]): string | undefined {
  if (paths.length <= MAX_CONFLICT_FILES) return undefined
  return `冲突文件数 ${paths.length} 超过可校验上限 ${MAX_CONFLICT_FILES}，请人工处理后再继续变基。`
}

interface ConflictFileState {
  /** Hash of the raw bytes; absent for oversized files. */
  fingerprint?: string
  /** Decoded text, or `undefined` for binary and oversized files. */
  content?: string
  /** The path is gone, so a modify/delete conflict counts as resolved. */
  missing: boolean
  /** Too large to read into memory; markers are checked inside Git instead. */
  oversized: boolean
  /** A directory, device, or other non-regular conflict entry: never auto-resolve. */
  nonRegular: boolean
  /** The file exists but could not be read (permissions, I/O); never resolved. */
  error?: string
}

function fingerprintOf(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16)
}

async function readConflictFile(path: string): Promise<ConflictFileState> {
  try {
    const info = await lstat(path)
    if (!info.isFile()) return { missing: false, oversized: false, nonRegular: true }
    if (info.size > MAX_CONFLICT_SCAN_BYTES) return { missing: false, oversized: true, nonRegular: false }
    const bytes = await readFile(path)
    return {
      fingerprint: fingerprintOf(bytes),
      missing: false,
      oversized: false,
      nonRegular: false,
      ...(bytes.includes(0) ? {} : { content: bytes.toString('utf8') }),
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    // Only a genuinely absent path is a modify/delete conflict; every other
    // failure (EACCES, EIO) must stay unresolved instead of being skipped.
    if (code === 'ENOENT' || code === 'ENOTDIR') return { missing: true, oversized: false, nonRegular: false }
    return { missing: false, oversized: false, nonRegular: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** True when a file still contains Git conflict markers. */
export function hasConflictMarkers(content: string): boolean {
  return CONFLICT_MARKER.test(content)
}

/** Marker check for files too large to read: let Git scan the working tree. */
async function gitHasConflictMarkers(cwd: string, path: string): Promise<boolean> {
  const result = await runGitResult(cwd, ['grep', '-n', '-I', '-e', '^<<<<<<<', '-e', '^>>>>>>>', '--', `:(literal)${path}`])
  return result.ok && result.stdout.trim().length > 0
}

async function fileHasConflictMarkers(cwd: string, path: string, state: ConflictFileState): Promise<boolean> {
  // An unreadable or non-regular file cannot be proven resolved.
  if (state.error) return true
  if (state.nonRegular) return true
  if (state.content !== undefined) return hasConflictMarkers(state.content)
  if (state.oversized) return gitHasConflictMarkers(cwd, path)
  return false
}

/** Files with unmerged entries (conflict markers) in a worktree. */
export async function captureUnmergedFiles(cwd: string): Promise<string[]> {
  const result = await runGitResult(cwd, ['diff', '--name-only', '--diff-filter=U', '-z'])
  if (!result.ok) return []
  return result.stdout.split('\0').filter(path => path.length > 0)
}

/**
 * Fingerprint the conflict files that still need work before the fix agent runs.
 *
 * Text files that already lost their markers count as resolved from an earlier
 * attempt and are skipped, otherwise a retry that only finishes the remaining
 * files would be rejected for "not modifying" the already resolved ones.
 */
export async function captureConflictFingerprints(cwd: string, paths: string[]): Promise<Record<string, string>> {
  const fingerprints: Record<string, string> = {}
  for (const path of paths.slice(0, 200)) {
    if (!safeRelativePath(path)) continue
    const state = await readConflictFile(resolve(cwd, path))
    if (state.missing || state.error) continue
    const textUnresolved = await fileHasConflictMarkers(cwd, path, state)
    // Binary conflicts carry no markers, so the "content changed" check is their
    // only protection against staging an untouched file.
    const binary = state.content === undefined && !state.oversized
    if (!textUnresolved && !binary) continue
    if (state.fingerprint) fingerprints[path] = state.fingerprint
  }
  return fingerprints
}

/** Conflict files that still contain markers, checked without touching the index. */
export async function scanConflictMarkers(cwd: string, paths: string[]): Promise<string[]> {
  const marked: string[] = []
  for (const path of paths.slice(0, 200)) {
    if (!safeRelativePath(path)) {
      marked.push(path)
      continue
    }
    const state = await readConflictFile(resolve(cwd, path))
    // Non-regular entries cannot be inspected for markers and stay unresolved.
    // Oversized text files still use Git's marker scan; binary/oversized content
    // is fail-closed by verifyConflictResolution.
    if (state.nonRegular) {
      marked.push(path)
      continue
    }
    if (state.oversized) {
      if (await gitHasConflictMarkers(cwd, path)) marked.push(path)
      continue
    }
    if (await fileHasConflictMarkers(cwd, path, state)) marked.push(path)
  }
  return marked
}

export interface ConflictVerification {
  /** False while any conflict file is unresolved or untouched. */
  ok: boolean
  unresolved: string[]
  /** Per-file explanation, safe to show as raw output on the card. */
  output: string
  message?: string
}

/**
 * Prove the conflict fix really resolved the conflicts.
 *
 * `git add -A` removes unmerged index entries regardless of the file content, so
 * staging first would make every check pass. This helper reads the working tree
 * before anything is staged: a file that still contains conflict markers, or a
 * file whose content is byte-identical to the pre-fix snapshot, is unresolved.
 * Deleted files (modify/delete conflicts) count as resolved.
 *
 * A binary conflict cannot be inspected for markers, so keeping one side
 * verbatim ("ours") is a legitimate resolution: when the path was unmerged at
 * capture time and is not unmerged any more, the fix explicitly staged it and
 * the unchanged bytes are accepted.
 */
export async function verifyConflictResolution(
  cwd: string,
  options: { conflicts: string[]; fingerprints?: Record<string, string>; unmerged?: string[] },
): Promise<ConflictVerification> {
  const limit = conflictLimitError(options.conflicts)
  if (limit) {
    return { ok: false, unresolved: options.conflicts.slice(MAX_CONFLICT_FILES), output: limit, message: limit }
  }
  const unresolved: string[] = []
  const details: string[] = []
  const wasUnmerged = new Set(options.unmerged ?? [])
  let stillUnmerged: Set<string> | undefined
  for (const path of options.conflicts) {
    if (!safeRelativePath(path)) {
      unresolved.push(path)
      details.push(`${path}: unsafe path`)
      continue
    }
    const state = await readConflictFile(resolve(cwd, path))
    if (state.missing) continue
    if (state.error) {
      unresolved.push(path)
      details.push(`${path}: file could not be read (${state.error})`)
      continue
    }
    if (state.nonRegular || (state.oversized && state.content === undefined)) {
      // Binary/oversized conflicts carry no markers. Keeping one side verbatim
      // is legitimate only when the fix explicitly staged the path; otherwise
      // fail closed instead of committing an unresolved file.
      if (wasUnmerged.has(path)) {
        stillUnmerged ??= new Set(await captureUnmergedFiles(cwd))
        if (!stillUnmerged.has(path)) continue
      }
      unresolved.push(path)
      details.push(`${path}: binary or oversized conflict requires explicit resolution`)
      continue
    }
    if (await fileHasConflictMarkers(cwd, path, state)) {
      unresolved.push(path)
      details.push(`${path}: conflict markers remain`)
      continue
    }
    const fingerprint = options.fingerprints?.[path]
    if (fingerprint && fingerprint === state.fingerprint) {
      if (state.content === undefined && wasUnmerged.has(path)) {
        stillUnmerged ??= new Set(await captureUnmergedFiles(cwd))
        // Staging the kept side clears the unmerged entry without changing bytes.
        if (!stillUnmerged.has(path)) continue
      }
      unresolved.push(path)
      details.push(`${path}: file was not modified`)
    }
  }
  if (!unresolved.length) return { ok: true, unresolved, output: '' }
  return {
    ok: false,
    unresolved,
    output: details.join('\n'),
    message: `The conflict fix did not resolve ${unresolved.length} file(s) in ${cwd}: ${unresolved.join(', ')}. Staging them would commit the unresolved content, so the rebase was not continued. Fix the conflicts again or cancel the edit.`,
  }
}
