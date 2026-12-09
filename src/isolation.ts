import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, existsSync, mkdirSync } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readlink, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { RepositoryTarget } from './domain.js'
import { parseNameStatusZ, runGit, runGitResult } from './git.js'
import { captureRevision, captureWorkspaceBaseline, isHeliosInternalFile, isSensitivePath } from './revision.js'

async function git(cwd: string, args: string[], maxBuffer = 16 * 1024 * 1024, timeoutMs?: number) {
  return runGit(cwd, args, { maxBuffer, ...(timeoutMs ? { timeoutMs } : {}) })
}

/** Run git without throwing so callers can report raw output for conflicts. */
async function gitResult(cwd: string, args: string[], maxBuffer = 16 * 1024 * 1024, timeoutMs?: number) {
  return runGitResult(cwd, args, { maxBuffer, ...(timeoutMs ? { timeoutMs } : {}) })
}

function combinedOutput(...parts: Array<string | undefined>): string {
  return parts.filter(part => part && part.trim()).join('\n').trim()
}

/** A real empty directory works on every platform; `/dev/null` is not portable. */
let noHooksPath: string | undefined
function hooksPathConfig(): string {
  if (!noHooksPath) {
    const directory = join(tmpdir(), 'helios-no-hooks')
    try {
      mkdirSync(directory, { recursive: true })
    } catch {
      // A nonexistent hooks directory also disables hooks; keep the path stable.
    }
    noHooksPath = directory.replaceAll('\\', '/')
  }
  return `core.hooksPath=${noHooksPath}`
}

function worktreeRoot(runId: string): string {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'helios-worktrees', runId)
}

function safeRelativePath(path: string): boolean {
  return path.length > 0 && !isAbsolute(path) && path !== '..' && !path.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !path.includes('\0')
}

async function untrackedFiles(cwd: string): Promise<string[]> {
  const { stdout } = await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])
  return stdout.split('\0').filter(safeRelativePath)
}

export async function createRepositoryTarget(sourcePath: string, runId: string, index: number, isolationEnabled: boolean, baselineCheck = captureWorkspaceBaseline(sourcePath)): Promise<RepositoryTarget> {
  const baseline = await baselineCheck
  if (!baseline?.revision) {
    return { sourcePath, path: sourcePath, isolated: false, warning: '无法获得 Git 基线，已回退到原工作区，且不能执行版本一致性检查。' }
  }
  if (!isolationEnabled) return { sourcePath, path: sourcePath, isolated: false, baseRevision: baseline.revision }
  if (baseline.dirty) {
    return {
      sourcePath,
      path: sourcePath,
      isolated: false,
      baseRevision: baseline.revision,
      warning: '仓库存在未提交修改，为避免遗漏或覆盖用户改动，本次不创建 Worktree，仍在原工作区执行。',
    }
  }
  const root = worktreeRoot(runId)
  const path = join(root, `${index + 1}-${basename(sourcePath).replace(/[^a-zA-Z0-9._-]/g, '-')}`)
  const { stdout: head } = await git(sourcePath, ['rev-parse', 'HEAD'])
  await mkdir(root, { recursive: true })
  const baseHead = head.trim()
  const deliveryBranch = `helios/${randomUUID()}`
  const sourceBranch = (await gitResult(sourcePath, ['symbolic-ref', '-q', 'HEAD'])).stdout.trim()
  try {
    await git(sourcePath, ['-c', hooksPathConfig(), 'worktree', 'add', '-b', deliveryBranch, path, baseHead])
    return { sourcePath, path, isolated: true, checkpointed: true, baseRevision: baseline.revision, baseHead,
      deliveryBase: baseHead, deliveryHead: baseHead, deliveryBranch, ...(sourceBranch ? { sourceBranch } : {}) }
  } catch (error) {
    throw new Error(`Unable to create isolated worktree for ${sourcePath}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function currentBranch(cwd: string): Promise<string> {
  return (await gitResult(cwd, ['symbolic-ref', '-q', 'HEAD'])).stdout.trim()
}

async function assertDeliveryIdentity(target: RepositoryTarget): Promise<string> {
  const { path, sourcePath, deliveryHead, deliveryBranch, deliveryBase } = target
  if (!target.isolated || !target.checkpointed || !deliveryHead || !deliveryBranch?.startsWith('helios/') || !deliveryBase || deliveryBase !== target.baseHead) {
    throw new Error(`Missing delivery checkpoint metadata: ${path}`)
  }
  const commonDir = async (cwd: string) => (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).stdout.trim()
  if (await commonDir(path) !== await commonDir(sourcePath) || await gitDirectory(path) === await gitDirectory(sourcePath)
    || await currentBranch(path) !== `refs/heads/${deliveryBranch}`) throw new Error(`Delivery worktree or branch changed: ${path}`)
  if (await captureGitHead(path) !== deliveryHead || !(await isAncestorCommit(path, deliveryBase, deliveryHead))) {
    throw new Error(`The isolated worktree contains new commits or its history changed: ${path}`)
  }
  if (await rebaseInProgress(path) || await mergeInProgress(path)) throw new Error(`Git operation in progress: ${path}`)
  return deliveryHead
}

export async function assertDeliveryCheckpoint(target: RepositoryTarget): Promise<void> {
  await assertDeliveryIdentity(target)
  if ((await captureSourceStatus(target.path)).length) throw new Error(`Delivery has uncommitted changes: ${target.path}`)
}

/** Host-owned commit, with the preceding checkpoint as its only permitted parent. */
export async function checkpointDelivery(target: RepositoryTarget, message: string, persistIntent?: () => void): Promise<string> {
  // The host may have stopped after the ref transaction but before saving its
  // acknowledgement. Only adopt the exact object recorded before that write.
  const pending = target.pendingDeliveryHead
  if (pending && await captureGitHead(target.path) === pending) {
    await assertDeliveryIdentity({ ...target, deliveryHead: pending })
    if (await parentCommit(target.path, pending) !== target.deliveryHead) throw new Error('Invalid delivery checkpoint recovery parent')
    target.deliveryHead = pending
  }
  delete target.pendingDeliveryHead
  const previous = await assertDeliveryIdentity(target)
  const localGit = (args: string[]) => git(target.path, ['-c', hooksPathConfig(), ...args])
  const rejectSensitive = (paths: string[]) => {
    if (paths.some(isSensitivePath)) throw new Error('交付含有敏感文件，请移除敏感更改后再重试。')
  }
  const status = await localGit(['status', '--porcelain=v1', '--no-renames', '-uall', '-z'])
  rejectSensitive(status.stdout.split('\0').map(entry => entry.slice(3)).filter(Boolean))
  await localGit(['add', '-A'])
  const tree = (await git(target.path, ['write-tree'])).stdout.trim()
  rejectSensitive((await localGit(['diff', '--no-renames', '--name-only', '-z', previous, tree, '--'])).stdout.split('\0'))
  if (tree !== (await git(target.path, ['rev-parse', `${previous}^{tree}`])).stdout.trim()) {
    const commit = (await git(target.path, ['-c', 'user.name=Helios', '-c', 'user.email=helios@localhost', '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', previous, '-m', message])).stdout.trim()
    target.pendingDeliveryHead = commit
    persistIntent?.()
    await localGit(['update-ref', `refs/heads/${target.deliveryBranch}`, commit, previous])
    target.deliveryHead = commit
    delete target.pendingDeliveryHead
  }
  await assertDeliveryCheckpoint(target)
  return target.deliveryHead!
}

/** Read the current HEAD commit of a worktree or repository. */
export async function captureGitHead(cwd: string): Promise<string | undefined> {
  const result = await gitResult(cwd, ['rev-parse', 'HEAD'])
  return result.ok ? result.stdout.trim() || undefined : undefined
}

async function gitDirectory(cwd: string): Promise<string | undefined> {
  const result = await gitResult(cwd, ['rev-parse', '--absolute-git-dir'])
  return result.ok ? result.stdout.trim() || undefined : undefined
}

export async function rebaseInProgress(cwd: string): Promise<boolean> {
  const directory = await gitDirectory(cwd)
  if (!directory) return false
  return existsSync(join(directory, 'rebase-merge')) || existsSync(join(directory, 'rebase-apply'))
}

export async function mergeInProgress(cwd: string): Promise<boolean> {
  const directory = await gitDirectory(cwd)
  if (!directory) return false
  return existsSync(join(directory, 'MERGE_HEAD'))
}

/** Files with unmerged entries (conflict markers) in a worktree. */
export async function captureUnmergedFiles(cwd: string): Promise<string[]> {
  const result = await gitResult(cwd, ['diff', '--name-only', '--diff-filter=U', '-z'])
  if (!result.ok) return []
  return result.stdout.split('\0').filter(path => path.length > 0)
}

function parseStatusEntries(cwd: string, stdout: string): string[] {
  const parts = stdout.split('\0')
  const entries: string[] = []
  for (let index = 0; index < parts.length;) {
    const entry = parts[index]
    if (!entry) {
      index += 1
      continue
    }
    const path = entry.slice(3)
    if (entry[0] === 'R' || entry[0] === 'C') {
      const fromPath = parts[index + 1] ?? ''
      index += 2
      if (!isHeliosInternalFile(cwd, path) && !isHeliosInternalFile(cwd, fromPath)) entries.push(entry)
      continue
    }
    index += 1
    if (!isHeliosInternalFile(cwd, path)) entries.push(entry)
  }
  return entries
}

/** Working tree status of a repository, excluding Helios' own artifacts. */
export async function captureSourceStatus(cwd: string): Promise<string[]> {
  const result = await gitResult(cwd, ['status', '--porcelain=v1', '-z'])
  if (!result.ok) throw new Error(`Unable to read the Git status of ${cwd}: ${combinedOutput(result.stderr, result.stdout)}`)
  return parseStatusEntries(cwd, result.stdout)
}

export interface RebaseResult {
  status: 'succeeded' | 'conflict' | 'failed'
  branch?: string
  deliveryHead?: string
  /** Patch baseline: the parent of the delivery commit until a rebase re-anchors it. */
  deliveryBase?: string
  /** True when this call created the delivery commit inside the worktree. */
  committed?: boolean
  conflicts: string[]
  output: string
  message?: string
}

export interface RebaseOptions {
  targetHead: string
  branch: string
  message: string
}

/**
 * Move the delivery changes of an isolated worktree onto `targetHead`.
 *
 * The worktree runs detached at the run baseline, so the changes are committed
 * on a temporary branch before `git rebase`; the source repository is never
 * touched. On a conflict the delivery commit stays reachable through the branch
 * and the rebase left in progress so the caller can fix or abort it.
 */
export async function rebaseRepositoryTarget(target: RepositoryTarget, options: RebaseOptions): Promise<RebaseResult> {
  if (target.checkpointed) throw new Error('变基会改变已批准的提交。请基于当前源 HEAD 新建运行并重新批准。')
  const branch = options.branch
  const created = await gitResult(target.path, ['-c', hooksPathConfig(), 'switch', '-c', branch])
  if (!created.ok) {
    const switched = await gitResult(target.path, ['-c', hooksPathConfig(), 'switch', branch])
    if (!switched.ok) {
      return {
        status: 'failed',
        branch,
        committed: false,
        conflicts: await captureUnmergedFiles(target.path),
        output: combinedOutput(created.stderr, switched.stderr, created.stdout, switched.stdout),
        message: `Unable to create or switch to the delivery branch ${branch} in ${target.path}.`,
      }
    }
  }
  const status = await gitResult(target.path, ['status', '--porcelain=v1', '--no-renames', '-uall', '-z'])
  if (!status.ok) {
    return {
      status: 'failed',
      branch,
      committed: false,
      conflicts: [],
      output: combinedOutput(status.stderr, status.stdout),
      message: `Unable to inspect the delivery changes in ${target.path}.`,
    }
  }
  const sensitive = status.stdout.split('\0').map(entry => entry.slice(3)).filter(Boolean).filter(isSensitivePath)
  if (sensitive.length) {
    return {
      status: 'failed',
      branch,
      committed: false,
      conflicts: [],
      output: '',
      message: `交付含有敏感文件，请移除敏感更改后再重试：${sensitive.join(', ')}`,
    }
  }
  const staged = await gitResult(target.path, ['add', '-A'])
  if (!staged.ok) {
    return {
      status: 'failed',
      branch,
      committed: false,
      conflicts: [],
      output: combinedOutput(staged.stderr, staged.stdout),
      message: `Unable to stage the delivery changes in ${target.path}.`,
    }
  }
  const clean = await gitResult(target.path, ['diff', '--cached', '--quiet'])
  const committed = !clean.ok
  if (committed) {
    const commit = await gitResult(target.path, [
      '-c', 'user.name=Helios',
      '-c', 'user.email=helios@localhost',
      '-c', 'commit.gpgsign=false',
      'commit', '--no-verify', '-m', options.message,
    ])
    if (!commit.ok) {
      return {
        status: 'failed',
        branch,
        committed: false,
        conflicts: [],
        output: combinedOutput(commit.stderr, commit.stdout),
        message: `Unable to create the delivery commit in ${target.path}.`,
      }
    }
  }
  const deliveryHead = await captureGitHead(target.path)
  // Until the rebase succeeds the patch baseline is the delivery commit's parent,
  // so a later merge (after a failure or abort) still sees the delivered changes.
  // A delivery commit may already exist: an aborted rebase leaves the worktree on
  // it and a retry has no new changes to commit. Detect that from the recorded
  // run baseline instead of only from this call, otherwise the retry would drop
  // the patch baseline and permanently block merging the delivery.
  // An empty delivery creates no commit: HEAD still sits on the run baseline, so
  // `git diff HEAD` is the correct (empty) patch and HEAD^ must never be used —
  // it is a commit *before* the delivery and would turn the source commits into a
  // reversed patch.
  const hasDeliveryCommit = committed
    || (deliveryHead !== undefined && target.baseHead !== undefined && deliveryHead !== target.baseHead)
  const deliveryBase = hasDeliveryCommit && deliveryHead
    ? (await parentCommit(target.path, deliveryHead)) ?? undefined
    : undefined
  const rebase = await gitResult(target.path, [
    '-c', hooksPathConfig(), '-c', 'user.name=Helios', '-c', 'user.email=helios@localhost', '-c', 'commit.gpgsign=false',
    'rebase', options.targetHead,
  ], 16 * 1024 * 1024, 600_000)
  const output = combinedOutput(rebase.stdout, rebase.stderr)
  if (rebase.ok) {
    const head = await captureGitHead(target.path)
    return {
      status: 'succeeded',
      branch,
      committed,
      ...(head ? { deliveryHead: head } : {}),
      ...(deliveryBase ? { deliveryBase } : {}),
      conflicts: [],
      output,
    }
  }
  if (await rebaseInProgress(target.path)) {
    return {
      status: 'conflict',
      branch,
      committed,
      ...(deliveryHead ? { deliveryHead } : {}),
      ...(deliveryBase ? { deliveryBase } : {}),
      conflicts: await captureUnmergedFiles(target.path),
      output,
      message: `Rebase stopped on a conflict in ${target.path}.`,
    }
  }
  return {
    status: 'failed',
    branch,
    committed,
    ...(deliveryHead ? { deliveryHead } : {}),
    ...(deliveryBase ? { deliveryBase } : {}),
    conflicts: await captureUnmergedFiles(target.path),
    output,
    message: `git rebase failed in ${target.path}.`,
  }
}

/** Parent commit of `sha`, or `undefined` for a root commit or an unreadable object. */
export async function parentCommit(cwd: string, sha: string): Promise<string | undefined> {
  const result = await gitResult(cwd, ['rev-parse', `${sha}^`])
  return result.ok ? result.stdout.trim() || undefined : undefined
}

/** True when `ancestor` is reachable from `descendant` (a commit equals itself). */
export async function isAncestorCommit(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  const result = await gitResult(cwd, ['merge-base', '--is-ancestor', ancestor, descendant])
  return result.ok
}

/** Git conflict markers that can only survive in a file that is still unresolved. */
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
  const result = await gitResult(cwd, ['grep', '-n', '-I', '-e', '^<<<<<<<', '-e', '^>>>>>>>', '--', `:(literal)${path}`])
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

export interface ContinueRebaseOptions {
  /** Rebase target recorded before the rebase; the delivery commit must sit on it. */
  expectedBase?: string
}

/**
 * Stage whatever the conflict fix produced and continue the pending rebase.
 *
 * The unresolved check runs before `git add -A` on purpose: staging clears the
 * unmerged index entries, so checking afterwards can never fail.
 */
export async function continueRepositoryRebase(target: RepositoryTarget, options: ContinueRebaseOptions = {}): Promise<RebaseResult> {
  if (target.checkpointed) throw new Error('变基后的交付需要重新批准。')
  const inProgress = await rebaseInProgress(target.path)
  const unmerged = await captureUnmergedFiles(target.path)
  const limit = conflictLimitError(unmerged)
  if (limit) {
    return { status: 'failed', conflicts: unmerged.slice(0, MAX_CONFLICT_FILES), output: limit, message: limit }
  }
  if (!inProgress) {
    if (unmerged.length) {
      return { status: 'conflict', conflicts: unmerged, output: `Unmerged paths:\n${unmerged.join('\n')}`, message: `Unmerged paths remain in ${target.path}.` }
    }
    const head = await captureGitHead(target.path)
    if (options.expectedBase) {
      const parent = head ? (await gitResult(target.path, ['rev-parse', `${head}^`])).stdout.trim() || undefined : undefined
      if (parent !== options.expectedBase) {
        return {
          status: 'failed',
          conflicts: [],
          output: combinedOutput(`HEAD: ${head ?? 'unknown'}`, `HEAD^: ${parent ?? 'unknown'}`, `Expected base: ${options.expectedBase}`),
          message: `The delivery commit in ${target.path} is not based on the rebase target ${options.expectedBase.slice(0, 12)} (parent ${parent ? parent.slice(0, 12) : 'unknown'}); the rebase was aborted inside the worktree. Cancel the edit and retry the rebase.`,
        }
      }
    }
    return { status: 'succeeded', committed: false, ...(head ? { deliveryHead: head } : {}), conflicts: [], output: '' }
  }
  if (unmerged.length) {
    const marked = await scanConflictMarkers(target.path, unmerged)
    if (marked.length) {
      return {
        status: 'conflict',
        conflicts: unmerged,
        output: combinedOutput(`Unresolved files:\n${marked.join('\n')}`),
        message: `Conflict markers remain in ${target.path}: ${marked.join(', ')}.`,
      }
    }
  }
  // The child agent edits files but does not stage them; mark every path resolved
  // before continuing the rebase.
  const staged = await gitResult(target.path, ['add', '-A'])
  if (!staged.ok) {
    return {
      status: 'failed',
      conflicts: [],
      output: combinedOutput(staged.stderr, staged.stdout),
      message: `Unable to stage the resolved files in ${target.path}.`,
    }
  }
  const stillUnmerged = await captureUnmergedFiles(target.path)
  if (stillUnmerged.length) {
    return {
      status: 'conflict',
      conflicts: stillUnmerged,
      output: combinedOutput(`Unmerged paths:\n${stillUnmerged.join('\n')}`),
      message: `Unmerged paths remain in ${target.path}.`,
    }
  }
  const continued = await gitResult(target.path, [
    '-c', 'user.name=Helios', '-c', 'user.email=helios@localhost',
    '-c', 'core.editor=true', '-c', 'commit.gpgsign=false', 'rebase', '--continue',
  ], 16 * 1024 * 1024, 600_000)
  const output = combinedOutput(continued.stdout, continued.stderr)
  if (continued.ok) {
    const head = await captureGitHead(target.path)
    if (options.expectedBase && head) {
      const parent = (await gitResult(target.path, ['rev-parse', `${head}^`])).stdout.trim() || undefined
      if (parent !== options.expectedBase) {
        return {
          status: 'failed',
          ...(head ? { deliveryHead: head } : {}),
          conflicts: [],
          output: combinedOutput(output, `HEAD: ${head}`, `HEAD^: ${parent ?? 'unknown'}`, `Expected base: ${options.expectedBase}`),
          message: `The continued delivery commit in ${target.path} is not based on the rebase target ${options.expectedBase.slice(0, 12)}; the source repositories were not changed. Cancel the edit and retry the rebase.`,
        }
      }
    }
    return { status: 'succeeded', committed: true, ...(head ? { deliveryHead: head } : {}), conflicts: [], output }
  }
  if (await rebaseInProgress(target.path)) {
    if (/no changes|nothing to commit/i.test(output)) {
      return {
        status: 'failed',
        conflicts: [],
        output,
        message: `The conflict fix left no changes to commit in ${target.path}, so the rebase could not continue. Resolve the conflict again or cancel the edit.`,
      }
    }
    return {
      status: 'conflict',
      conflicts: await captureUnmergedFiles(target.path),
      output,
      message: `The rebase is still conflicted in ${target.path}.`,
    }
  }
  return { status: 'failed', conflicts: [], output, message: `git rebase --continue failed in ${target.path}.` }
}

export interface AbortResult {
  aborted: boolean
  clean: boolean
  errors: string[]
  output: string
}

/** Idempotently abort a rebase or merge left behind in a worktree. */
export async function abortRepositoryRebase(target: RepositoryTarget): Promise<AbortResult> {
  const errors: string[] = []
  const outputs: string[] = []
  let aborted = false
  if (await rebaseInProgress(target.path)) {
    const result = await gitResult(target.path, ['rebase', '--abort'])
    outputs.push(result.stdout, result.stderr)
    if (result.ok) aborted = true
    else errors.push(`git rebase --abort failed in ${target.path}: ${combinedOutput(result.stderr, result.stdout)}`)
  }
  if (await mergeInProgress(target.path)) {
    const result = await gitResult(target.path, ['merge', '--abort'])
    outputs.push(result.stdout, result.stderr)
    if (result.ok) aborted = true
    else errors.push(`git merge --abort failed in ${target.path}: ${combinedOutput(result.stderr, result.stdout)}`)
  }
  const clean = !(await rebaseInProgress(target.path)) && !(await mergeInProgress(target.path))
  return { aborted, clean, errors, output: combinedOutput(...outputs) }
}

interface ApplyPlan {
  target: RepositoryTarget
  patchPath: string
  untracked: string[]
  copied: string[]
  copyIntents: CopyIntent[]
  /** True once the patch itself reached the source working tree. */
  patchApplied: boolean
  fastForwardStarted?: boolean
}

export type { ApplyPlan }

function expectedHead(target: RepositoryTarget): string | undefined {
  return target.deliveryHead ?? target.baseHead
}

function expectedRevision(target: RepositoryTarget): string | undefined {
  return target.deliveryBaseRevision ?? target.baseRevision
}

function patchBase(target: RepositoryTarget): string {
  return target.deliveryBase ?? 'HEAD'
}

interface CopyIntent {
  path: string
  fingerprint: string
}

async function ensureSourceParents(root: string, parent: string): Promise<void> {
  const rel = relative(root, parent)
  if (!rel) return
  if (!safeRelativePath(rel)) throw new Error(`Invalid destination directory: ${parent}`)
  await ensureSourceParents(root, dirname(parent))
  const info = await lstat(parent).catch(error => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (info && !info.isDirectory()) throw new Error(`Destination directory changed: ${parent}`)
}

async function copyFingerprint(path: string): Promise<string> {
  const info = await lstat(path)
  const hash = createHash('sha256')
  if (info.isSymbolicLink()) return hash.update('link\0').update(await readlink(path, { encoding: 'buffer' })).digest('hex')
  if (!info.isFile()) throw new Error(`Unsupported file type at ${path}`)
  hash.update(`file:${info.mode & 0o777}\0`)
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

/** Old snapshots only have paths. Compare those with the retained worktree. */
export async function recoverCopiedFiles(target: RepositoryTarget, intents: CopyIntent[], legacyPaths: string[] = []): Promise<string[]> {
  const errors: string[] = []
  for (const entry of [...intents, ...legacyPaths.map(path => ({ path, fingerprint: '' }))].reverse()) {
    try {
      const rel = relative(target.sourcePath, entry.path)
      if (!safeRelativePath(rel)) throw new Error(`Invalid copied path: ${entry.path}`)
      await ensureSourceParents(target.sourcePath, dirname(entry.path))
      const actual = await copyFingerprint(entry.path).catch(error => {
        if (error.code === 'ENOENT') return undefined
        throw error
      })
      if (actual === undefined) continue
      const expected = entry.fingerprint || await copyFingerprint(resolve(target.path, rel))
      if (actual !== expected) throw new Error(`Copied file changed; kept ${entry.path}`)
      await unlink(entry.path)
    } catch (error) {
      errors.push(String(error))
    }
  }
  return errors
}

async function checkSource(target: RepositoryTarget, expected: string): Promise<void> {
  const cwd = target.sourcePath
  const branch = await currentBranch(cwd)
  // A detached HEAD is a valid source: the run records no branch and the fast
  // forward moves HEAD itself. Any other branch mismatch still blocks.
  const branchMatches = target.sourceBranch
    ? branch === target.sourceBranch && target.sourceBranch.startsWith('refs/heads/')
    : branch === ''
  if (!branchMatches
    || await captureGitHead(cwd) !== expected || (await captureSourceStatus(cwd)).length
    || await rebaseInProgress(cwd) || await mergeInProgress(cwd)) {
    throw new Error(`Source repository changed; restore the clean original branch or start a new run: ${cwd}`)
  }
}

/** Reverse only our exact fast-forward, keeping later user changes for manual recovery. */
export async function rollbackDelivery(target: RepositoryTarget, base: string, head: string, branch: string | undefined): Promise<void> {
  if (base !== target.deliveryBase || head !== target.deliveryHead || branch !== target.sourceBranch) throw new Error('Invalid fast-forward recovery record')
  if (await currentBranch(target.sourcePath) === (branch ?? '') && await captureGitHead(target.sourcePath) === base) return
  await checkSource(target, head)
  // A two-tree dry run (without ignore exclusions) detects untracked/ignored
  // paths that would collide with files being restored from the original commit.
  await git(target.sourcePath, ['read-tree', '-n', '-u', '-m', head, base])
  await git(target.sourcePath, ['-c', hooksPathConfig(), 'reset', '--keep', base])
}

/**
 * Validate one isolated target and write its patch. Nothing is applied yet, so
 * any baseline problem leaves both repositories untouched.
 */
export async function prepareRepositoryApply(target: RepositoryTarget): Promise<ApplyPlan> {
  const expected = expectedRevision(target)
  if (expected) {
    const current = await captureRevision(target.sourcePath)
    if (!current || current !== expected) {
      throw new Error(`Source repository changed after the run started; apply was blocked: ${target.sourcePath} (expected ${expected.slice(0, 12)}, found ${current ? current.slice(0, 12) : 'none'})`)
    }
  }
  if (target.checkpointed) {
    await assertDeliveryCheckpoint(target)
    await checkSource(target, target.deliveryBase!)
    return { target, patchPath: '', untracked: [], copied: [], copyIntents: [], patchApplied: false }
  }
  const head = expectedHead(target)
  const currentHead = await captureGitHead(target.path)
  if (head) {
    if (!currentHead) {
      throw new Error(`Cannot read the isolated worktree HEAD; apply was blocked: ${target.path}`)
    }
    if (currentHead !== head) {
      throw new Error(`The isolated worktree contains new commits (HEAD moved from ${head.slice(0, 12)} to ${currentHead.slice(0, 12)}). Apply only covers uncommitted changes, so applying now would silently drop those commits. Reset the worktree commits or discard this run: ${target.path}`)
    }
  }
  // The patch must describe the delivery relative to something the worktree HEAD
  // already contains. A baseline that is not an ancestor of HEAD (for example a
  // stale `deliveryBase` recorded before an aborted rebase) would make
  // `git diff <base>` the *reverse* of the source commits and silently revert
  // them in the source working tree, so it is blocked instead.
  if (target.deliveryBase) {
    if (!currentHead || !(await isAncestorCommit(target.path, target.deliveryBase, currentHead))) {
      throw new Error(`The recorded delivery baseline ${target.deliveryBase.slice(0, 12)} is not an ancestor of the isolated worktree HEAD ${currentHead ? currentHead.slice(0, 12) : 'unknown'}; apply was blocked: ${target.path}. Cancel the edit and rebase again, or discard this run.`)
    }
  } else if (target.deliveryHead && currentHead && currentHead !== target.baseHead) {
    throw new Error(`The isolated worktree HEAD ${currentHead.slice(0, 12)} moved off the run baseline without a recorded delivery baseline; apply was blocked: ${target.path}. Cancel the edit and rebase again, or discard this run.`)
  }
  const base = patchBase(target)
  const untracked = await untrackedFiles(target.path)
  // Legacy deliveries were created before the checkpoint gate existed. Refuse
  // to apply one that contains a sensitive file instead of trusting the old
  // warning that claimed it had been omitted from review.
  const tracked = await gitResult(target.path, ['diff', '--name-status', '-M', '-C', '--find-copies-harder', '--no-ext-diff', '-z', base, '--'])
  if (!tracked.ok) throw new Error(`Unable to inspect the delivery changes in ${target.path}: ${tracked.stderr}`)
  const deliverable = [...parseNameStatusZ(tracked.stdout).flatMap(entry => [entry.fromPath, entry.path]), ...untracked]
    .filter((path): path is string => typeof path === 'string' && path.length > 0 && isSensitivePath(path))
  if (deliverable.length) {
    throw new Error(`交付含有敏感文件，已阻止应用；请移除敏感更改后重新运行或丢弃该交付：${[...new Set(deliverable)].join(', ')}`)
  }
  // Linked worktree metadata is private and is pruned together with the worktree.
  // A stop before the plan is journaled cannot block the next prepare operation.
  const directory = await gitDirectory(target.path)
  if (!directory) throw new Error(`Missing worktree Git directory: ${target.path}`)
  const patchPath = join(directory, `helios-${randomUUID()}.patch`)
  // Git writes the original bytes, including non-UTF-8 lines in text patches.
  await writeFile(patchPath, '', { flag: 'wx' })
  try {
    await git(target.path, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--binary', `--output=${patchPath}`, base, '--'])
  } catch (error) {
    await unlink(patchPath)
    throw error
  }
  return { target, patchPath, untracked, copied: [], copyIntents: [], patchApplied: false }
}

/** Persist the intent before each operation that can reach the source tree. */
export async function applyPreparedTarget(plan: ApplyPlan, journal?: (phase: 'started' | 'applied' | 'copy') => void): Promise<void> {
  const { target, patchPath } = plan
  if (target.checkpointed) {
    await assertDeliveryCheckpoint(target)
    if (target.deliveryHead === target.deliveryBase) {
      await checkSource(target, target.deliveryBase!)
      return
    }
    journal?.('started')
    await checkSource(target, target.deliveryBase!)
    plan.fastForwardStarted = true
    await git(target.sourcePath, ['-c', hooksPathConfig(), 'merge', '--ff-only', '--no-squash', '--no-autostash', '--no-overwrite-ignore', target.deliveryHead!])
    plan.patchApplied = true
    journal?.('applied')
    return
  }
  if ((await lstat(patchPath)).size) {
    journal?.('started')
    await git(target.sourcePath, ['apply', patchPath], 16 * 1024 * 1024, 600_000)
    plan.patchApplied = true
    journal?.('applied')
  }
  for (const relative of plan.untracked) {
    const source = resolve(target.path, relative)
    const destination = resolve(target.sourcePath, relative)
    const info = await lstat(source)
    await ensureSourceParents(target.sourcePath, dirname(destination))
    await mkdir(dirname(destination), { recursive: true })
    try {
      await lstat(destination)
      throw new Error(`Destination already exists: ${destination}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    plan.copyIntents.push({ path: destination, fingerprint: await copyFingerprint(source) })
    journal?.('copy')
    if (info.isSymbolicLink()) {
      await symlink(await readlink(source), destination)
    } else if (info.isFile()) {
      await copyFile(source, destination, constants.COPYFILE_EXCL)
    } else {
      throw new Error(`Unsupported untracked file type: ${source}`)
    }
    plan.copied.push(destination)
  }
}

/**
 * Reverse one applied plan; errors are collected instead of thrown.
 *
 * Only the parts that actually reached the source repository are undone, so a
 * plan that failed before its patch was applied does not report a bogus reversal
 * error. Calling this on a plan whose patch was applied but whose untracked copy
 * failed halfway removes exactly the copied files and reverses the patch.
 */
export async function rollbackPreparedTarget(plan: ApplyPlan, errors: string[], reversed?: () => void): Promise<void> {
  if (plan.target.checkpointed) {
    if (plan.fastForwardStarted) {
      const { deliveryBase, deliveryHead, sourceBranch } = plan.target
      try {
        await rollbackDelivery(plan.target, deliveryBase!, deliveryHead!, sourceBranch)
        reversed?.()
      } catch (error) { errors.push(String(error)) }
    }
    return
  }
  if (plan.copied.length) errors.push(...await recoverCopiedFiles(plan.target, plan.copyIntents.filter(entry => plan.copied.includes(entry.path))))
  if (plan.patchApplied) {
    await git(plan.target.sourcePath, ['apply', '-R', plan.patchPath], 16 * 1024 * 1024, 600_000).then(() => reversed?.()).catch(error => {
      errors.push(`Failed to reverse the patch in ${plan.target.sourcePath}: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
}

/** Remove the temporary patch file of a plan. */
export async function removePreparedPatch(plan: ApplyPlan): Promise<void> {
  if (plan.patchPath) await unlink(plan.patchPath).catch(() => {})
}

/**
 * Reverse one patch left on disk by an interrupted merge.
 *
 * `mergeRun` reverses a failure inline and deletes its patch, so a surviving
 * patch file means the host died mid-apply; cancel must undo it explicitly.
 */
export async function reversePatchFile(sourcePath: string, patchPath: string): Promise<{ ok: boolean; output: string }> {
  const result = await gitResult(sourcePath, ['apply', '-R', patchPath], 16 * 1024 * 1024, 600_000)
  return { ok: result.ok, output: combinedOutput(result.stderr, result.stdout) }
}

/** Delete a patch file that a recovery step no longer needs. */
export async function removePatchFile(patchPath: string): Promise<void> {
  await unlink(patchPath).catch(() => {})
}

export async function applyRepositoryTargets(targets: RepositoryTarget[]): Promise<void> {
  const isolated = targets.filter(target => target.isolated)
  if (!isolated.length) return
  const plans: ApplyPlan[] = []
  let preservePatches = false
  try {
    for (const target of isolated) plans.push(await prepareRepositoryApply(target))
    const applied: ApplyPlan[] = []
    try {
      for (const plan of plans) {
        // Record the plan before applying: a failure between the patch and the
        // untracked copies must still undo the part that reached the source.
        applied.push(plan)
        await applyPreparedTarget(plan)
      }
    } catch (error) {
      const rollbackErrors: string[] = []
      for (const plan of [...applied].reverse()) await rollbackPreparedTarget(plan, rollbackErrors)
      const message = error instanceof Error ? error.message : String(error)
      if (rollbackErrors.length) {
        // The patch file is the only way to recover the source repository; do
        // not delete it in `finally` when the rollback did not finish.
        preservePatches = true
        const failure = new Error(`${message}\nRollback was incomplete; the source repositories may contain partially applied changes:\n- ${rollbackErrors.join('\n- ')}`) as Error & {
          rollback?: { attempted: boolean; complete: boolean; errors: string[] }
        }
        failure.rollback = { attempted: true, complete: false, errors: rollbackErrors }
        throw failure
      }
      throw error
    }
  } finally {
    for (const plan of plans) {
      if (preservePatches && plan.patchApplied) continue
      await removePreparedPatch(plan)
    }
  }
}

export async function removeRepositoryTargets(targets: RepositoryTarget[], options: { applied?: boolean } = {}): Promise<void> {
  const errors: string[] = []
  for (const target of targets.filter(item => item.isolated)) {
    if (target.checkpointed) {
      // Git verifies registration. Never recursively remove a recorded path on failure.
      try {
        if (options.applied) await assertDeliveryCheckpoint(target)
        await git(target.sourcePath, ['worktree', 'remove', ...(options.applied ? [] : ['--force']), target.path])
      } catch (error) { errors.push(String(error)) }
      continue // Retain the delivery branch as a durable local ref.
    }
    await git(target.sourcePath, ['worktree', 'remove', '--force', target.path]).catch(() => {})
    try {
      await rm(target.path, { recursive: true, force: true })
      await rm(`${target.path}.patch`, { force: true })
    } catch (error) {
      errors.push(`${target.sourcePath}: ${error instanceof Error ? error.message : String(error)}`)
    }
    await git(target.sourcePath, ['worktree', 'prune']).catch(() => {})
    if (target.deliveryBranch) {
      await git(target.sourcePath, ['branch', '-D', target.deliveryBranch]).catch(() => {})
    }
  }
  if (errors.length) throw new Error(`Some worktrees could not be removed: ${errors.join('; ')}`)
}
