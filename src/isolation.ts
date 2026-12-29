import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, constants, createReadStream, existsSync, mkdtempSync, realpathSync } from 'node:fs'
import { copyFile, lstat, mkdir, readlink, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type { DeliveryProtocol, RepositoryTarget } from './domain.js'
import { deliveryBranchName } from './delivery.js'
import { parseNameStatusZ, resolveGitIdentity, runGit, runGitResult } from './git.js'
import { captureRevision, captureWorkspaceBaseline, isHeliosInternalFile, isSensitivePath } from './revision.js'
import { captureUnmergedFiles, conflictLimitError, MAX_CONFLICT_FILES, scanConflictMarkers } from './conflicts.js'
import { safeRelativePath } from './paths.js'
export { captureConflictFingerprints, captureUnmergedFiles, conflictLimitError, hasConflictMarkers, MAX_CONFLICT_FILES, scanConflictMarkers, verifyConflictResolution, type ConflictVerification } from './conflicts.js'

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
    let directory: string
    try {
      // A shared, predictable directory under /tmp could be pre-created by
      // another local user with executable hooks. Use a private 0700 directory
      // so the path cannot be prepared before Helios runs.
      directory = mkdtempSync(join(tmpdir(), 'helios-no-hooks-'))
      chmodSync(directory, 0o700)
    } catch {
      // A unique nonexistent path also disables hooks without trusting a
      // predictable directory another user may have created.
      directory = join(tmpdir(), `helios-no-hooks-${process.pid}-${Math.random().toString(36).slice(2)}`)
    }
    noHooksPath = directory.replaceAll('\\', '/')
  }
  return `core.hooksPath=${noHooksPath}`
}

function worktreesBase(): string {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'helios-worktrees')
}

function worktreeRoot(runId: string): string {
  return join(worktreesBase(), runId)
}

/** Canonical local branch name supplied by the operator, or undefined when invalid. */
export function normalizeBaseBranch(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  let name = value.trim()
  if (name.startsWith('refs/heads/')) name = name.slice('refs/heads/'.length)
  if (!name || name === '@' || name.startsWith('-') || name.endsWith('/') || name.endsWith('.')
    || name.includes('..') || name.includes('@{') || name.includes('//') || /[\s\0~^:?*[\]\\]/.test(name)
    || name.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) return undefined
  return name
}

/** Commit tip of a local branch, or undefined when the branch does not exist. */
export async function localBranchHead(cwd: string, branch: string): Promise<string | undefined> {
  const ref = `refs/heads/${branch}`
  const format = await gitResult(cwd, ['check-ref-format', ref])
  if (!format.ok) return undefined
  const tip = await gitResult(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  return tip.ok ? tip.stdout.trim() || undefined : undefined
}

/** A target whose delivery lands in a branch ref while the source checkout stays elsewhere. */
function isRefOnlyDelivery(target: RepositoryTarget): boolean {
  return Boolean(target.checkedOutBranch && target.sourceBranch && target.checkedOutBranch !== target.sourceBranch)
}

/** Refuse to move a branch that is checked out in another worktree. */
async function assertRefBranchAvailable(target: RepositoryTarget): Promise<void> {
  if (!target.sourceBranch?.startsWith('refs/heads/')) throw new Error(`Invalid delivery target branch: ${target.sourceBranch ?? '(missing)'}`)
  const result = await gitResult(target.sourcePath, ['worktree', 'list', '--porcelain'])
  if (!result.ok) throw new Error(`Unable to list worktrees of ${target.sourcePath}: ${combinedOutput(result.stderr, result.stdout)}`)
  for (const line of result.stdout.split('\n')) {
    if (line.trim() === `branch ${target.sourceBranch}`) {
      throw new Error(`The base branch is checked out in another worktree; free it before applying: ${target.sourceBranch.replace(/^refs\/heads\//, '')} (${target.sourcePath})`)
    }
  }
}

/**
 * Helios-owned staging branch for one repository target branch. It is never
 * checked out by the operator's main Worktree and is removed after publication.
 */
type QueueRefTarget = Pick<RepositoryTarget, 'sourcePath' | 'sourceBranch'>

export function queuedDeliveryRef(target: QueueRefTarget): string {
  if (!target.sourceBranch?.startsWith('refs/heads/')) throw new Error(`Invalid queued delivery target: ${target.sourceBranch ?? '(missing)'}`)
  const digest = createHash('sha256').update(`${target.sourcePath}\0${target.sourceBranch}`).digest('hex').slice(0, 12)
  return `refs/heads/helios/queue/${digest}`
}

export type QueuedPublishReadiness =
  | { ready: true; mode: 'checkout' | 'ref' }
  | { ready: false; reason: 'missing' | 'stale' | 'dirty' | 'checked-out-elsewhere' }

/** Pure read-only check used before deciding to apply or hold a candidate. */
export async function queuedPublishReadiness(target: RepositoryTarget): Promise<QueuedPublishReadiness> {
  if (!target.sourceBranch?.startsWith('refs/heads/') || !target.deliveryBase || !target.deliveryHead) {
    return { ready: false, reason: 'missing' }
  }
  const liveHead = await localBranchHead(target.sourcePath, target.sourceBranch.slice('refs/heads/'.length))
  if (!liveHead || liveHead !== target.deliveryBase) return { ready: false, reason: 'stale' }
  const checkout = await captureSourceBranch(target.sourcePath)
  if (checkout === target.sourceBranch) {
    if ((await captureSourceStatus(target.sourcePath)).length) return { ready: false, reason: 'dirty' }
    if (await captureGitHead(target.sourcePath) !== target.deliveryBase) return { ready: false, reason: 'stale' }
    return { ready: true, mode: 'checkout' }
  }
  try {
    await assertRefBranchAvailable(target)
  } catch {
    return { ready: false, reason: 'checked-out-elsewhere' }
  }
  return { ready: true, mode: 'ref' }
}

/** Pin an integrated candidate without touching TargetRef or the operator checkout. */
export async function storeQueuedCandidate(target: QueueRefTarget, head: string): Promise<string> {
  const ref = queuedDeliveryRef(target)
  const existing = await gitResult(target.sourcePath, ['rev-parse', '--verify', '--quiet', ref])
  if (existing.ok && existing.stdout.trim() === head) return ref
  const updated = existing.ok
    ? await gitResult(target.sourcePath, ['update-ref', ref, head, existing.stdout.trim()])
    : await gitResult(target.sourcePath, ['update-ref', ref, head])
  if (!updated.ok) {
    throw new Error(`Unable to store the Helios queue candidate ${ref}: ${combinedOutput(updated.stderr, updated.stdout)}`)
  }
  return ref
}

/** Remove only the candidate this run still owns; never delete a newer queue tip. */
export async function removeQueuedCandidate(target: QueueRefTarget, head?: string): Promise<void> {
  const ref = queuedDeliveryRef(target)
  const existing = await gitResult(target.sourcePath, ['rev-parse', '--verify', '--quiet', ref])
  const current = existing.ok ? existing.stdout.trim() : ''
  if (!current) return
  if (head && current !== head) return
  const removed = await gitResult(target.sourcePath, ['update-ref', '-d', ref, current])
  if (!removed.ok) {
    // A concurrent queue update is not ours to remove. The caller still checks
    // the actual target ref; a lingering candidate branch is only stale data.
    return
  }
}

async function untrackedFiles(cwd: string): Promise<string[]> {
  const { stdout } = await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])
  return stdout.split('\0').filter(safeRelativePath)
}

export async function availableDeliveryBranch(sourcePath: string, runId: string, requirementId?: string): Promise<string> {
  const base = deliveryBranchName(runId, requirementId)
  for (let suffix = 0; ; suffix += 1) {
    const branch = suffix ? `${base}-${suffix + 1}` : base
    const existing = await gitResult(sourcePath, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])
    if (!existing.ok) return branch
  }
}

export class BaselineChangedError extends Error {}

export async function createRepositoryTarget(sourcePath: string, runId: string, index: number, isolationEnabled: boolean, baselineCheck = captureWorkspaceBaseline(sourcePath), requirementId?: string, requestedBranch?: string, confirmedHead?: string): Promise<RepositoryTarget> {
  const baseline = await baselineCheck
  const baseBranch = requestedBranch === undefined ? undefined : normalizeBaseBranch(requestedBranch)
  if (requestedBranch !== undefined && !baseBranch) throw new Error(`Invalid base branch name: ${requestedBranch}`)
  const currentCheckout = await captureSourceBranch(sourcePath)
  const onBaseBranch = !baseBranch || currentCheckout === `refs/heads/${baseBranch}`
  // Never read a different tip between checking consent and cutting the worktree.
  if (confirmedHead && (!baseline?.revision || !baseBranch || await localBranchHead(sourcePath, baseBranch) !== confirmedHead)) {
    throw new BaselineChangedError(`Confirmed branch tip changed: ${sourcePath}`)
  }
  if (!baseline?.revision) {
    return { sourcePath, path: sourcePath, isolated: false, warning: '无法获得 Git 基线，已回退到原工作区，且不能执行版本一致性检查。' }
  }
  if (!isolationEnabled) {
    if (!onBaseBranch) throw new Error(`Worktree isolation is disabled, so the run cannot be based on branch ${baseBranch}; the source checkout is ${currentCheckout || 'detached'}: ${sourcePath}. Enable isolation or check out that branch first.`)
    return { sourcePath, path: sourcePath, isolated: false, baseRevision: baseline.revision, ...(baseBranch ? { baseBranch } : {}) }
  }
  if (baseline.dirty) {
    if (!onBaseBranch) throw new Error(`The source repository is dirty, so a clean worktree cannot be cut from branch ${baseBranch}; the source checkout is ${currentCheckout || 'detached'}: ${sourcePath}. Commit or stash pending changes first.`)
    return {
      sourcePath,
      path: sourcePath,
      isolated: false,
      baseRevision: baseline.revision,
      ...(baseBranch ? { baseBranch } : {}),
      warning: '仓库存在未提交修改，为避免遗漏或覆盖用户改动，本次不创建 Worktree，仍在原工作区执行。',
    }
  }
  const root = worktreeRoot(runId)
  const path = join(root, `${index + 1}-${basename(sourcePath).replace(/[^a-zA-Z0-9._-]/g, '-')}`)
  let baseHead: string
  let targetBranchRef: string | undefined
  if (baseBranch) {
    const ref = `refs/heads/${baseBranch}`
    const tip = confirmedHead ?? await localBranchHead(sourcePath, baseBranch)
    if (!tip) throw new Error(`Base branch does not exist or has no commit: ${baseBranch} (${sourcePath})`)
    baseHead = tip
    targetBranchRef = ref
  } else {
    const { stdout: head } = await git(sourcePath, ['rev-parse', 'HEAD'])
    baseHead = head.trim()
    targetBranchRef = currentCheckout || undefined
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  try {
    chmodSync(root, 0o700)
  } catch {
    // Windows and restricted filesystems may not expose POSIX modes.
  }
  const deliveryBranch = await availableDeliveryBranch(sourcePath, runId, requirementId)
  const sourceBranch = targetBranchRef ?? ''
  const checkedOutBranch = baseBranch && currentCheckout !== targetBranchRef
    ? (currentCheckout || 'detached')
    : undefined
  try {
    await git(sourcePath, ['-c', hooksPathConfig(), 'worktree', 'add', '-b', deliveryBranch, path, baseHead])
    let sourceBranches: string[] | undefined
    try { sourceBranches = await listSourceBranches(sourcePath) } catch { /* The selector stays empty until refresh. */ }
    return { sourcePath, path, isolated: true, checkpointed: true, baseRevision: baseline.revision, baseHead,
      deliveryBase: baseHead, deliveryHead: baseHead, deliveryBranch,
      ...(baseBranch ? { baseBranch } : {}),
      ...(checkedOutBranch ? { checkedOutBranch } : {}),
      ...(sourceBranches?.length ? { sourceBranches } : {}),
      ...(sourceBranch ? { sourceBranch } : {}) }
  } catch (error) {
    throw new Error(`Unable to create isolated worktree for ${sourcePath}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function currentBranch(cwd: string): Promise<string> {
  return (await gitResult(cwd, ['symbolic-ref', '-q', 'HEAD'])).stdout.trim()
}

async function assertDeliveryIdentity(target: RepositoryTarget): Promise<string> {
  const { path, sourcePath, deliveryHead, deliveryBranch, deliveryBase } = target
  if (!target.isolated || !target.checkpointed || !deliveryHead || !deliveryBranch || !/^helios[-/]/.test(deliveryBranch) || !deliveryBase || deliveryBase !== target.baseHead) {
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
  const changes = await captureSourceStatus(target.path)
  if (changes.length) throw new Error(`Delivery has uncommitted changes: ${target.path}\n${changes.slice(0, 20).join('\n').slice(0, 4000)}`)
}

/**
 * Host-owned delivery commit rebuilt directly on the target baseline.
 *
 * The delivery branch always has at most one commit above `deliveryBase`.
 * Rebuilding instead of stacking keeps the target branch history to a single
 * operator-authored commit after merge, while the worktree still checkpoints
 * every batch and retry. If the working tree no longer differs from the
 * baseline, the delivery commit is removed.
 */
export async function checkpointDelivery(target: RepositoryTarget, message: string, persistIntent?: () => void): Promise<string> {
  // The host may have stopped after the ref transaction but before saving its
  // acknowledgement. Only adopt the exact object recorded before that write.
  const pending = target.pendingDeliveryHead
  if (pending && await captureGitHead(target.path) === pending) {
    await assertDeliveryIdentity({ ...target, deliveryHead: pending })
    if (pending === target.deliveryBase) {
      // A crash after removing a fully reverted delivery.
      target.deliveryHead = pending
    } else {
      if (!target.deliveryBase || await parentCommit(target.path, pending) !== target.deliveryBase) throw new Error('Invalid delivery checkpoint recovery parent')
      target.deliveryHead = pending
    }
  }
  delete target.pendingDeliveryHead
  const previous = await assertDeliveryIdentity(target)
  const base = target.deliveryBase!
  const localGit = (args: string[]) => git(target.path, ['-c', hooksPathConfig(), ...args])
  const rejectSensitive = (paths: string[]) => {
    if (paths.some(isSensitivePath)) throw new Error('交付含有敏感文件，请移除敏感更改后再重试。')
  }
  const status = await localGit(['status', '--porcelain=v1', '--no-renames', '-uall', '-z'])
  rejectSensitive(status.stdout.split('\0').map(entry => entry.slice(3)).filter(Boolean))
  await localGit(['add', '-A'])
  const tree = (await git(target.path, ['write-tree'])).stdout.trim()
  rejectSensitive((await localGit(['diff', '--no-renames', '--name-only', '-z', base, tree, '--'])).stdout.split('\0'))
  const baseTree = (await git(target.path, ['rev-parse', `${base}^{tree}`])).stdout.trim()
  const previousTree = (await git(target.path, ['rev-parse', `${previous}^{tree}`])).stdout.trim()
  if (tree === baseTree) {
    // The delivery was fully reverted (or was empty): no commit is the honest
    // representation. Record the intent so a crash during the ref move can be
    // distinguished from an operator resetting the checkout.
    if (previous !== base) {
      target.pendingDeliveryHead = base
      persistIntent?.()
      await localGit(['update-ref', `refs/heads/${target.deliveryBranch}`, base, previous])
      target.deliveryHead = base
      delete target.pendingDeliveryHead
    }
    await assertDeliveryCheckpoint(target)
    return target.deliveryHead!
  }
  if (tree === previousTree) {
    await assertDeliveryCheckpoint(target)
    return previous
  }
  const identity = await resolveGitIdentity(target.path)
  const commit = (await git(target.path, [
    ...identity.configArgs,
    '-c', 'commit.gpgsign=false',
    'commit-tree', tree, '-p', base, '-m', message,
  ])).stdout.trim()
  target.pendingDeliveryHead = commit
  persistIntent?.()
  await localGit(['update-ref', `refs/heads/${target.deliveryBranch}`, commit, previous])
  target.deliveryHead = commit
  delete target.pendingDeliveryHead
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

/** Current source branch ref, or `undefined` for a detached HEAD. */
export async function captureSourceBranch(cwd: string): Promise<string | undefined> {
  const result = await gitResult(cwd, ['symbolic-ref', '-q', 'HEAD'])
  return result.stdout.trim() || undefined
}

/**
 * Local branches that the source checkout can safely switch to.
 *
 * A branch checked out in another worktree is omitted: Git refuses to check it
 * out twice. The source repository's own branch stays available, while each
 * Helios delivery branch (checked out in its run worktree) disappears from the
 * list automatically.
 */
export async function listSourceBranches(cwd: string): Promise<string[]> {
  const [branches, worktrees] = await Promise.all([
    gitResult(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']),
    gitResult(cwd, ['worktree', 'list', '--porcelain']),
  ])
  if (!branches.ok) throw new Error(`Unable to list branches in ${cwd}: ${combinedOutput(branches.stderr, branches.stdout)}`)
  const used = new Set<string>()
  if (worktrees.ok) {
    // `git worktree list` reports resolved paths (/private/... on macOS), while
    // the configured repository root may keep its symlinked form. Compare the
    // real paths so the main checkout keeps its own branch in the selector.
    const canonical = (path: string): string => {
      let value = path
      try { value = realpathSync(path) } catch { value = resolve(path) }
      return process.platform === 'win32' ? value.toLowerCase() : value
    }
    const own = canonical(cwd)
    let worktree = ''
    for (const line of worktrees.stdout.split('\n')) {
      if (line.startsWith('worktree ')) {
        worktree = line.slice('worktree '.length).trim()
        continue
      }
      if (!line.startsWith('branch ')) continue
      if (worktree && canonical(worktree) !== own) used.add(line.slice('branch '.length).replace(/^refs\/heads\//, ''))
    }
  }
  return [...new Set(branches.stdout.split('\n').map(branch => branch.trim()).filter(Boolean))]
    .filter(branch => !used.has(branch) && !branch.startsWith('helios/queue/'))
    .sort((left, right) => left.localeCompare(right))
    .slice(0, 200)
}

/** Refresh the branch choices shown on the run card. */
export async function refreshSourceBranches(target: RepositoryTarget): Promise<void> {
  if (!target.isolated) return
  target.sourceBranches = await listSourceBranches(target.sourcePath)
}

/**
 * Switch the main checkout to another branch before rebasing a delivery onto it.
 * The branch must exist, not be checked out elsewhere, and the source checkout
 * must be clean so no user change is carried across by accident.
 */
export async function switchSourceBranch(target: RepositoryTarget, branch: string): Promise<string> {
  if (!branch || branch.startsWith('-') || /[\s\0]/.test(branch)) throw new Error(`Invalid branch name: ${branch}`)
  const ref = `refs/heads/${branch}`
  const format = await gitResult(target.sourcePath, ['check-ref-format', ref])
  if (!format.ok) throw new Error(`Invalid branch name: ${branch}`)
  const exists = await gitResult(target.sourcePath, ['rev-parse', '--verify', '--quiet', ref])
  if (!exists.ok) throw new Error(`Branch does not exist: ${branch} (${target.sourcePath})`)
  const current = (await gitResult(target.sourcePath, ['symbolic-ref', '-q', 'HEAD'])).stdout.trim()
  if (current !== ref) {
    if ((await captureSourceStatus(target.sourcePath)).length) {
      throw new Error(`The source repository has uncommitted changes, so switching branches was blocked: ${target.sourcePath}. Commit or stash them first.`)
    }
    if (await rebaseInProgress(target.sourcePath) || await mergeInProgress(target.sourcePath)) {
      throw new Error(`A Git operation is already in progress in the source repository: ${target.sourcePath}`)
    }
    const available = await listSourceBranches(target.sourcePath)
    if (!available.includes(branch)) {
      throw new Error(`Branch is not available for checkout (missing or checked out in another worktree): ${branch} (${target.sourcePath})`)
    }
    const switched = await gitResult(target.sourcePath, ['-c', hooksPathConfig(), 'switch', branch])
    if (!switched.ok) {
      throw new Error(`Unable to switch ${target.sourcePath} to ${branch}: ${combinedOutput(switched.stderr, switched.stdout)}`)
    }
  }
  target.sourceBranch = ref
  target.baseBranch = branch
  delete target.checkedOutBranch
  try { target.sourceBranches = await listSourceBranches(target.sourcePath) } catch { /* Keep the previous selector list. */ }
  return (await captureGitHead(target.sourcePath)) ?? ''
}

/**
 * Compare the patch introduced by two delivery commits.
 *
 * Hunk headers and blob ids are normalised away so a clean replay with shifted
 * line numbers still counts as the same delivery. Any added/removed line or
 * binary payload difference keeps the two patches different.
 */
export async function sameDeliveryPatch(
  cwd: string,
  before: { base?: string; head?: string },
  after: { base?: string; head?: string },
): Promise<boolean> {
  const signature = async (range: { base?: string; head?: string }): Promise<string> => {
    // An empty delivery has no commit to compare: its patch is empty on both sides.
    if (!range.base || !range.head || range.base === range.head) return ''
    const result = await gitResult(cwd, [
      'diff', '-U0', '--no-ext-diff', '--no-textconv', '--no-color', '--binary', '--find-renames',
      range.base, range.head, '--',
    ], 16 * 1024 * 1024)
    if (!result.ok) throw new Error(`Unable to compare delivery patches in ${cwd}: ${combinedOutput(result.stderr, result.stdout)}`)
    return result.stdout.replace(/^@@[^\n]*$/gm, '').replace(/^index [^\n]*$/gm, '')
  }
  return await signature(before) === await signature(after)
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

/** Replay the single approved delivery commit of a checkpointed worktree. */
async function rebaseCheckpointedDelivery(target: RepositoryTarget, options: RebaseOptions): Promise<RebaseResult> {
  const branch = target.deliveryBranch
  try {
    // The worktree must still carry exactly the recorded delivery commit. This
    // also rejects uncommitted edits and a rebase that is already in progress.
    await assertDeliveryCheckpoint(target)
  } catch (error) {
    return {
      status: 'failed',
      ...(branch ? { branch } : {}),
      committed: false,
      conflicts: [],
      output: '',
      message: error instanceof Error ? error.message : String(error),
    }
  }
  const identity = await resolveGitIdentity(target.path)
  const rebase = await gitResult(target.path, [
    '-c', hooksPathConfig(), ...identity.configArgs, '-c', 'commit.gpgsign=false',
    'rebase', options.targetHead,
  ], 16 * 1024 * 1024, 600_000)
  const output = combinedOutput(rebase.stdout, rebase.stderr)
  if (rebase.ok) {
    const head = await captureGitHead(target.path)
    return {
      status: 'succeeded',
      ...(branch ? { branch } : {}),
      committed: false,
      ...(head ? { deliveryHead: head } : {}),
      deliveryBase: options.targetHead,
      conflicts: [],
      output,
    }
  }
  if (await rebaseInProgress(target.path)) {
    return {
      status: 'conflict',
      ...(branch ? { branch } : {}),
      committed: false,
      conflicts: await captureUnmergedFiles(target.path),
      output,
      message: `Rebase stopped on a conflict in ${target.path}.`,
    }
  }
  return {
    status: 'failed',
    ...(branch ? { branch } : {}),
    committed: false,
    conflicts: await captureUnmergedFiles(target.path),
    output,
    message: `git rebase failed in ${target.path}.`,
  }
}

/**
 * Move the delivery changes of an isolated worktree onto `targetHead`.
 *
 * The worktree runs detached at the run baseline, so the changes are committed
 * on a temporary branch before `git rebase`; the source repository is never
 * touched. On a conflict the delivery commit stays reachable through the branch
 * and the rebase left in progress so the caller can fix or abort it.
 *
 * A checkpointed worktree already has its approved delivery commit on a
 * dedicated branch, so it is replayed directly instead of creating a new one.
 */
export async function rebaseRepositoryTarget(target: RepositoryTarget, options: RebaseOptions): Promise<RebaseResult> {
  if (target.checkpointed) return rebaseCheckpointedDelivery(target, options)
  const branch = options.branch
  const identity = await resolveGitIdentity(target.path)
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
      ...identity.configArgs,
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
    '-c', hooksPathConfig(), ...identity.configArgs, '-c', 'commit.gpgsign=false',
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

/**
 * True when a successful rebase produced a usable delivery history.
 *
 * The current model keeps one delivery commit directly above the rebase
 * target. Older runs may still carry a chain of checkpoints, so accept any
 * history above the target while requiring the original baseline to remain an
 * ancestor of that target; otherwise Git also replayed source commits and the
 * diff would include more than the delivery.
 */
export async function isRebasedDeliveryHead(cwd: string, targetHead: string, head: string | undefined, previousBase?: string | undefined): Promise<boolean> {
  if (!head) return false
  if (head === targetHead) return true
  if (!(await isAncestorCommit(cwd, targetHead, head))) return false
  return !previousBase || await isAncestorCommit(cwd, previousBase, targetHead)
}

export interface ContinueRebaseOptions {
  /** Rebase target recorded before the rebase; the delivery commit must sit on it. */
  expectedBase?: string
  /** Conflict-fix only: stage these paths instead of every worktree change. */
  paths?: readonly string[]
}

/**
 * Stage whatever the conflict fix produced and continue the pending rebase.
 *
 * The unresolved check runs before `git add` on purpose: staging clears the
 * unmerged index entries, so checking afterwards can never fail.
 */
export async function continueRepositoryRebase(target: RepositoryTarget, options: ContinueRebaseOptions = {}): Promise<RebaseResult> {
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
      if (!(await isRebasedDeliveryHead(target.path, options.expectedBase, head, target.deliveryBase ?? target.baseHead))) {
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
  // The child agent edits files but does not stage them; a conflict fix may
  // stage only its declared conflict paths, never unrelated worktree changes.
  if (options.paths && !options.paths.length) {
    return { status: 'failed', conflicts: [], output: '', message: 'No conflict paths were supplied for the conflict fix; nothing was continued.' }
  }
  const staged = options.paths
    ? await gitResult(target.path, ['add', '--', ...options.paths])
    : await gitResult(target.path, ['add', '-A'])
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
  const identity = await resolveGitIdentity(target.path)
  const continued = await gitResult(target.path, [
    '-c', hooksPathConfig(), ...identity.configArgs,
    '-c', 'core.editor=true', '-c', 'commit.gpgsign=false', 'rebase', '--continue',
  ], 16 * 1024 * 1024, 600_000)
  const output = combinedOutput(continued.stdout, continued.stderr)
  if (continued.ok) {
    const head = await captureGitHead(target.path)
    if (options.expectedBase && head) {
      const parent = (await gitResult(target.path, ['rev-parse', `${head}^`])).stdout.trim() || undefined
      if (!(await isRebasedDeliveryHead(target.path, options.expectedBase, head, target.deliveryBase ?? target.baseHead))) {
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
  /** Explicit so old snapshots and legacy tests keep the source-fingerprint guard. */
  protocol?: DeliveryProtocol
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
export async function recoverCopiedFiles(
  target: RepositoryTarget,
  intents: CopyIntent[],
  legacyPaths: string[] = [],
  options: { force?: boolean } = {},
): Promise<string[]> {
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
      if (actual !== expected) {
        if (!options.force) throw new Error(`Copied file changed; kept ${entry.path}`)
        // A failed copy leaves a partial file created by this same operation.
        // Inline rollback knows it owns the destination, so remove it instead
        // of leaving a truncated file in the source repository.
        await unlink(entry.path)
        continue
      }
      await unlink(entry.path)
    } catch (error) {
      errors.push(String(error))
    }
  }
  return errors
}

async function checkSource(target: RepositoryTarget, expected: string): Promise<void> {
  const cwd = target.sourcePath
  if (isRefOnlyDelivery(target)) {
    const actual = await captureSourceBranch(cwd)
    const expectedCheckout = target.checkedOutBranch === 'detached' ? undefined : target.checkedOutBranch
    const tip = await gitResult(cwd, ['rev-parse', '--verify', '--quiet', `${target.sourceBranch}^{commit}`])
    const tipMatches = tip.ok && tip.stdout.trim() === expected
    if (actual !== expectedCheckout || !tipMatches || (await captureSourceStatus(cwd)).length
      || await rebaseInProgress(cwd) || await mergeInProgress(cwd)) {
      throw new Error(`Source repository changed; restore the clean original checkout and baseline branch, or start a new run: ${cwd}`)
    }
    return
  }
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
  if (isRefOnlyDelivery(target)) {
    const tip = await gitResult(target.sourcePath, ['rev-parse', '--verify', '--quiet', `${branch}^{commit}`])
    const current = tip.ok ? tip.stdout.trim() : ''
    if (current === base) return
    if (current !== head) throw new Error(`Base branch moved; cannot roll back the delivery safely: ${target.sourceBranch} (${target.sourcePath})`)
    const restored = await gitResult(target.sourcePath, ['update-ref', branch!, base, head])
    if (!restored.ok) throw new Error(`Unable to restore base branch ${branch}: ${combinedOutput(restored.stderr, restored.stdout)}`)
    return
  }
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
export async function prepareRepositoryApply(target: RepositoryTarget, protocol: DeliveryProtocol = 'legacy-in-place'): Promise<ApplyPlan> {
  const queued = protocol === 'queue-v1' && target.checkpointed === true
  const expected = expectedRevision(target)
  if (!queued && expected) {
    const current = await captureRevision(target.sourcePath)
    if (!current || current !== expected) {
      throw new Error(`Source repository changed after the run started; apply was blocked: ${target.sourcePath} (expected ${expected.slice(0, 12)}, found ${current ? current.slice(0, 12) : 'none'})`)
    }
  }
  if (target.checkpointed) {
    await assertDeliveryCheckpoint(target)
    if (!queued) {
      if (isRefOnlyDelivery(target)) await assertRefBranchAvailable(target)
      await checkSource(target, target.deliveryBase!)
    }
    return { target, protocol, patchPath: '', untracked: [], copied: [], copyIntents: [], patchApplied: false }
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
  if (target.checkpointed && plan.protocol === 'queue-v1') {
    await assertDeliveryCheckpoint(target)
    if (target.deliveryHead === target.deliveryBase) return
    if (!target.sourceBranch?.startsWith('refs/heads/') || !target.deliveryBase || !target.deliveryHead) {
      throw new Error(`Queued delivery is missing a target branch or delivery checkpoint: ${target.sourcePath}`)
    }
    const targetBranch = target.sourceBranch.slice('refs/heads/'.length)
    const liveHead = await localBranchHead(target.sourcePath, targetBranch)
    // The candidate was built on this exact ref. A concurrent writer moved it,
    // so the caller must prepare a new candidate instead of forcing an old one.
    if (!liveHead || liveHead !== target.deliveryBase) {
      throw new Error(`The target branch moved while preparing the delivery; prepare the candidate again: ${target.sourceBranch} (${target.sourcePath})`)
    }
    const checkout = await captureSourceBranch(target.sourcePath)
    if (checkout === target.sourceBranch) {
      const status = await captureSourceStatus(target.sourcePath)
      if (status.length) {
        throw new Error(`The target branch has uncommitted changes; keep the candidate and publish it after the checkout is clean: ${target.sourceBranch} (${target.sourcePath})`)
      }
      if (await captureGitHead(target.sourcePath) !== target.deliveryBase) {
        throw new Error(`The target branch checkout moved while preparing the delivery; prepare the candidate again: ${target.sourcePath}`)
      }
      delete target.checkedOutBranch
      journal?.('started')
      plan.fastForwardStarted = true
      await git(target.sourcePath, ['-c', hooksPathConfig(), 'merge', '--ff-only', '--no-squash', '--no-autostash', '--no-overwrite-ignore', target.deliveryHead])
    } else {
      // The source checkout may be dirty or on another branch. Updating a target
      // ref that no worktree has checked out is safe and does not touch it.
      target.checkedOutBranch = checkout || 'detached'
      await assertRefBranchAvailable(target)
      journal?.('started')
      plan.fastForwardStarted = true
      const updated = await gitResult(target.sourcePath, ['update-ref', target.sourceBranch, target.deliveryHead, target.deliveryBase])
      if (!updated.ok) {
        throw new Error(`Unable to advance the target branch ${target.sourceBranch} in ${target.sourcePath}: ${combinedOutput(updated.stderr, updated.stdout)}`)
      }
    }
    plan.patchApplied = true
    journal?.('applied')
    return
  }
  if (target.checkpointed) {
    await assertDeliveryCheckpoint(target)
    if (target.deliveryHead === target.deliveryBase) {
      await checkSource(target, target.deliveryBase!)
      return
    }
    journal?.('started')
    await checkSource(target, target.deliveryBase!)
    plan.fastForwardStarted = true
    if (isRefOnlyDelivery(target)) {
      await assertRefBranchAvailable(target)
      const updated = await gitResult(target.sourcePath, ['update-ref', target.sourceBranch!, target.deliveryHead!, target.deliveryBase!])
      if (!updated.ok) throw new Error(`Unable to fast-forward base branch ${target.sourceBranch} in ${target.sourcePath}: ${combinedOutput(updated.stderr, updated.stdout)}`)
    } else {
      await git(target.sourcePath, ['-c', hooksPathConfig(), 'merge', '--ff-only', '--no-squash', '--no-autostash', '--no-overwrite-ignore', target.deliveryHead!])
    }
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
  if (plan.copyIntents.length) errors.push(...await recoverCopiedFiles(plan.target, plan.copyIntents, [], { force: true }))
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
  const base = worktreesBase()
  for (const target of targets.filter(item => item.isolated)) {
    const absolute = resolve(target.path)
    if (absolute !== base && !absolute.startsWith(`${base}${sep}`)) {
      errors.push(`Refusing to remove a path outside Helios worktrees: ${target.path}`)
      continue
    }
    if (target.checkpointed) {
      // Git verifies registration. Never recursively remove a recorded path on failure.
      try {
        const registered = await worktreeRegistered(target)
        if (registered === false) {
          await git(target.sourcePath, ['worktree', 'prune']).catch(() => {})
          continue
        }
        if (options.applied) await assertDeliveryCheckpoint(target)
        await git(target.sourcePath, ['worktree', 'remove', ...(options.applied ? [] : ['--force']), target.path])
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!/is not a working tree|not a valid directory|No such file or directory/i.test(message)) errors.push(String(error))
        await git(target.sourcePath, ['worktree', 'prune']).catch(() => {})
      }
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

/** Canonical comparison path for a worktree recorded by Git. */
async function canonicalPath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

/**
 * Whether Git still lists this worktree.
 *
 * `undefined` means the listing itself failed; the caller then attempts removal
 * and treats a "not a working tree" error as success. A false result makes
 * `removeRepositoryTargets` idempotent after a partial discard: retrying must
 * not fail on worktrees an earlier attempt already removed.
 */
async function worktreeRegistered(target: RepositoryTarget): Promise<boolean | undefined> {
  const listed = await gitResult(target.sourcePath, ['worktree', 'list', '--porcelain'])
  if (!listed.ok) return undefined
  const expected = await canonicalPath(target.path)
  for (const line of listed.stdout.split('\n')) {
    if (!line.startsWith('worktree ')) continue
    if (await canonicalPath(line.slice('worktree '.length).trim()) === expected) return true
  }
  return false
}
