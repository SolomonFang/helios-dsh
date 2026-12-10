import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { captureFileDiffPreview, MAX_HISTORICAL_FILE_DIFF_BYTES } from './changes.js'
import { runGit } from './git.js'
import { isHeliosInternalFile, isSensitivePath } from './revision.js'
import type { RunSnapshot } from './domain.js'

export interface FileDiffQuery {
  runId: string
  sourcePath: string
  path: string
}

/** Legacy runs have file statistics but no patch. Only reconstruct a listed file. */
export async function historicalFileDiff(run: RunSnapshot, query: FileDiffQuery): Promise<string> {
  const target = run.repositoryTargets.find(item => item.sourcePath === query.sourcePath)
  const set = run.changes?.sets.find(item => item.sourcePath === query.sourcePath)
  const file = set?.files.find(item => item.path === query.path)
  if (!target || !set || !file || run.id !== query.runId || run.deliveryState === 'discarded') throw new Error('File unavailable for this run.')
  const cwd = target.isolated && !set.head && run.deliveryState !== 'applied' ? target.path : target.sourcePath
  const paths = file.fromPath ? [file.fromPath, file.path] : [file.path]
  if (paths.some(path => isAbsolute(path) || path.split(/[/\\]/).some(part => part === '..' || part === '.git') || isSensitivePath(path) || isHeliosInternalFile(cwd, path))) throw new Error('File preview is restricted.')
  if (!/^(HEAD|[0-9a-f]{40}|[0-9a-f]{64})$/.test(set.base)) throw new Error('Diff baseline unavailable.')
  const { stdout: top } = await runGit(cwd, ['rev-parse', '--show-toplevel'])
  if (await realpath(cwd) !== await realpath(top.trimEnd()) || !(await lstat(cwd)).isDirectory()) throw new Error('Repository location changed.')
  const untracked = !set.head && file.changeType === 'added' && (await runGit(cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--', `:(literal)${file.path}`])).stdout === `${file.path}\0`
  const preview = await captureFileDiffPreview(cwd, set.base, file, untracked, set.head, MAX_HISTORICAL_FILE_DIFF_BYTES)
  if (!preview.text) throw new Error('No readable diff available for this file.')
  return preview.text + (preview.truncated ? '\n…' : '')
}
