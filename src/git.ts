import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

/** Default timeout for ordinary read-only Git commands. */
export const GIT_TIMEOUT_MS = 120_000

/**
 * Environment for every Git child process.
 *
 * A DSH host can be started from a hook, CI wrapper, or another Git command,
 * where `GIT_DIR`/`GIT_WORK_TREE` silently redirect the `cwd` to another
 * repository. Prompts and optional index locks are disabled so a hung
 * credential prompt or a concurrent `git status` cannot block the plugin
 * forever.
 */
export function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_COMMON_DIR',
    'GIT_CEILING_DIRECTORIES',
    'GIT_NAMESPACE',
    'GIT_PREFIX',
  ]) {
    delete env[key]
  }
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_OPTIONAL_LOCKS = '0'
  return env
}

export interface GitRunOptions {
  maxBuffer?: number
  timeoutMs?: number
  noLazyFetch?: boolean
  /** Quiet ref probes signal absence by exit 1 with no diagnostic. */
  allowAbsentRef?: boolean
}

export interface GitResult {
  ok: boolean
  code: number
  stdout: string
  stderr: string
}

/** Run one Git command and reject with the child-process error on failure. */
export async function runGit(cwd: string, args: string[], options: GitRunOptions = {}): Promise<{ stdout: string; stderr: string }> {
  return execute('git', args, {
    cwd,
    maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
    timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    windowsHide: true,
    env: options.noLazyFetch ? { ...gitEnv(), GIT_NO_LAZY_FETCH: '1' } : gitEnv(),
  })
}

/** Preserve byte identity for content hashes of Git patches. */
export async function gitOutputBytes(cwd: string, args: string[]): Promise<Buffer> {
  const result = await execute('git', args, {
    cwd, encoding: 'buffer', env: gitEnv(), maxBuffer: 16 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true,
  })
  return result.stdout
}

/** Run one Git command without throwing so callers can report raw output. */
export async function runGitResult(cwd: string, args: string[], options: GitRunOptions = {}): Promise<GitResult> {
  try {
    const { stdout, stderr } = await runGit(cwd, args, options)
    return { ok: true, code: 0, stdout, stderr }
  } catch (error) {
    const failure = error as { code?: number | string; stdout?: string; stderr?: string; message?: string; killed?: boolean; signal?: string }
    const timedOut = Boolean(failure.killed) || failure.signal === 'SIGKILL' || /timed?\s*out|ETIMEDOUT/i.test(failure.message ?? '')
    const timeout = options.timeoutMs ?? GIT_TIMEOUT_MS
    const stderr = typeof failure.stderr === 'string' ? failure.stderr : ''
    if (options.allowAbsentRef && failure.code === 1 && !timedOut && !stderr.trim()) {
      return { ok: false, code: 1, stdout: '', stderr: '' }
    }
    return {
      ok: false,
      code: typeof failure.code === 'number' ? failure.code : 1,
      stdout: typeof failure.stdout === 'string' ? failure.stdout : '',
      stderr: stderr.trim() || (timedOut ? `git ${args[0] ?? ''} timed out after ${timeout}ms` : (failure.message ?? 'git command failed')),
    }
  }
}

export interface GitIdentity {
  name: string
  email: string
  /** Arguments that make Git use this identity for author and committer. */
  configArgs: string[]
}

/**
 * Resolve the identity the operator already configured for this repository.
 *
 * Host-created delivery commits belong to the current user, not to Helios, so
 * history remains attributable after a merge. Git's own precedence applies:
 * repository config first, then global/included config. An environment
 * identity is accepted when no config exists. A missing identity is an error:
 * silently inventing Helios would leave unattributable commits in history.
 */
export async function resolveGitIdentity(cwd: string): Promise<GitIdentity> {
  const [nameResult, emailResult] = await Promise.all([
    runGitResult(cwd, ['config', '--get', 'user.name']),
    runGitResult(cwd, ['config', '--get', 'user.email']),
  ])
  const name = (nameResult.ok ? nameResult.stdout.trim() : '')
    || process.env.GIT_AUTHOR_NAME?.trim()
    || process.env.GIT_COMMITTER_NAME?.trim()
  const email = (emailResult.ok ? emailResult.stdout.trim() : '')
    || process.env.GIT_AUTHOR_EMAIL?.trim()
    || process.env.GIT_COMMITTER_EMAIL?.trim()
  if (!name || !email) {
    throw new Error('Git commit identity is not configured: set user.name and user.email in this repository or the global Git config, or provide GIT_AUTHOR_NAME and GIT_AUTHOR_EMAIL before retrying.')
  }
  return { name, email, configArgs: ['-c', `user.name=${name}`, '-c', `user.email=${email}`] }
}

export interface NameStatusEntry {
  /** Raw git status letter (`A`, `M`, `D`, `R`, …). */
  status: string
  path: string
  fromPath?: string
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
