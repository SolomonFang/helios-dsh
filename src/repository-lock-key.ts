import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { runGitResult } from './git.js'

/** One lock identity for a checkout and all of its worktrees. */
export async function repositoryLockKey(sourcePath: string): Promise<string> {
  const result = await runGitResult(sourcePath, ['rev-parse', '--git-common-dir'])
  const common = result.ok && result.stdout.trim() ? result.stdout.trim() : sourcePath
  const key = resolve(sourcePath, common)
  try { return realpathSync(key) } catch { return key }
}
