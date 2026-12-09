import { mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { RepositoryTarget } from '../src/domain.js'
import { captureRevision } from '../src/revision.js'
import { runGit } from '../src/git.js'

/** Reproduce the detached worktree and metadata persisted by pre-checkpoint runs. */
export async function createLegacyTarget(sourcePath: string, id: string, index: number, _isolated: true): Promise<RepositoryTarget> {
  const dir = join(process.env.DSH_HOME!, 'helios-worktrees', id)
  const path = join(dir, `${index + 1}-${basename(sourcePath)}`)
  const baseHead = (await runGit(sourcePath, ['rev-parse', 'HEAD'])).stdout.trim()
  const baseRevision = await captureRevision(sourcePath)
  await mkdir(dir, { recursive: true })
  await runGit(sourcePath, ['worktree', 'add', '--detach', path, baseHead])
  return { isolated: true, sourcePath, path, baseHead, baseRevision }
}
