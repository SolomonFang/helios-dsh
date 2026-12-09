import { constants } from 'node:fs'
import { lstat, open, readlink } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { gitOutputBytes, parseNameStatusZ, runGit } from './git.js'

const noFollow = constants.O_NOFOLLOW ?? 0

export function isHeliosInternalFile(cwd: string, path: string): boolean {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const cwdRelative = relative(home, resolve(cwd))
  // When the scanned directory is itself a Helios worktree, every file under it
  // would match the worktree prefix; those files belong to the delivery.
  if (cwdRelative === 'helios-worktrees' || cwdRelative.startsWith(`helios-worktrees${sep}`)) return false
  const internal = relative(home, resolve(cwd, path))
  return ['helios.sqlite', 'helios.sqlite-shm', 'helios.sqlite-wal', 'helios.sqlite-journal'].includes(internal)
    || internal === 'helios-worktrees' || internal.startsWith(`helios-worktrees${sep}`)
}

async function git(cwd: string, args: string[], maxBuffer = 16 * 1024 * 1024) {
  return runGit(cwd, args, { maxBuffer })
}

export async function openRegularFile(path: string) {
  const before = await lstat(path)
  if (!before.isFile()) return undefined
  const handle = await open(path, constants.O_RDONLY | noFollow)
  try {
    const after = await handle.stat()
    if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino) {
      await handle.close()
      return undefined
    }
    return { handle, size: after.size }
  } catch (error) {
    await handle.close()
    throw error
  }
}

export async function readPrefix(handle: Awaited<ReturnType<typeof open>>, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let remaining = limit
  let position = 0
  while (remaining > 0) {
    const buffer = Buffer.alloc(Math.min(64 * 1024, remaining))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
    if (!bytesRead) break
    chunks.push(buffer.subarray(0, bytesRead))
    position += bytesRead
    remaining -= bytesRead
  }
  return Buffer.concat(chunks)
}

async function hashFile(handle: Awaited<ReturnType<typeof open>>, hash: ReturnType<typeof createHash>): Promise<void> {
  let position = 0
  while (true) {
    const buffer = Buffer.alloc(64 * 1024)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
    if (!bytesRead) break
    hash.update(buffer.subarray(0, bytesRead))
    position += bytesRead
  }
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

export interface WorkspaceBaseline {
  dirty: boolean
  revision?: string
}

export interface WorkspaceDiff {
  head: string
  status: string
  diff: string
  complete: boolean
  warnings: string[]
}

// Use the same names for Git's tracked-file exclusions and untracked files.
const sensitiveNames = ['.env', '.env.*', '.npmrc', '.netrc', '.pypirc', '.git-credentials', '.envrc',
  ...['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519'].flatMap(name => [name, `${name}.*`]),
  ...['pem', 'key', 'p12', 'pfx', 'jks', 'keystore', 'kdbx', 'secret', 'secrets', 'crt', 'gpg', 'asc'].map(ext => `*.${ext}`),
  'secrets', 'credentials', 'secrets.json', 'secrets.yaml', 'secrets.yml', 'credentials.json', 'credentials.yaml', 'credentials.yml']
const sensitiveBasename = new RegExp(`^(?:${sensitiveNames.map(name => name.replaceAll('.', '\\.').replaceAll('*', '.*')).join('|')})$`, 'is')
// Templates are meant to be committed and contain no secret values.
const envTemplate = /^\.env\.(?:example|sample|template|dist)$/i

export function isSensitivePath(path: string): boolean {
  const parts = path.replaceAll('\\', '/').toLowerCase().split('/')
  const basename = parts.at(-1) ?? ''
  if (envTemplate.test(basename)) return false
  // Directory rules stay at the repository root (or the conventional config
  // directory) so source code such as `src/credentials/provider.ts` remains
  // reviewable instead of blocking the whole delivery.
  const sensitiveDirectory = parts[0] === 'secrets' || parts[0] === 'credentials'
    || (parts[0] === 'config' && (parts[1] === 'secrets' || parts[1] === 'credentials'))
    || parts.some(part => part === '.secrets' || part === '.credentials')
  return sensitiveDirectory || sensitiveBasename.test(basename)
}

export async function captureWorkspaceBaseline(cwd: string): Promise<WorkspaceBaseline | undefined> {
  try {
    const [{ stdout: status }, revision] = await Promise.all([
      git(cwd, ['status', '--short', '--untracked-files=all']),
      captureRevision(cwd),
    ])
    return {
      dirty: status.trim().length > 0,
      ...(revision ? { revision } : {}),
    }
  } catch {
    return undefined
  }
}

export async function captureRevision(cwd: string): Promise<string | undefined> {
  try {
    const [{ stdout: head }, diff, { stdout: untracked }] = await Promise.all([
      git(cwd, ['rev-parse', 'HEAD']),
      gitOutputBytes(cwd, ['diff', '--no-ext-diff', '--binary', 'HEAD', '--']),
      git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']),
    ])
    const hash = createHash('sha256').update('head\0').update(head).update('diff\0').update(diff)
    const files = untracked.split('\0').filter(path => path && !isHeliosInternalFile(cwd, path)).sort()
    const fileHashes = await mapLimit(files, 16, async (path) => {
      const fileHash = createHash('sha256')
      const fullPath = join(cwd, path)
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        fileHash.update('symlink\0').update(await readlink(fullPath))
        return fileHash.digest('hex')
      }
      const file = await openRegularFile(fullPath)
      if (!file) return ''
      try {
        fileHash.update('content\0').update(String(file.size)).update('\0')
        await hashFile(file.handle, fileHash)
      } finally {
        await file.handle.close()
      }
      return fileHash.digest('hex')
    })
    for (const [index, path] of files.entries()) {
      hash.update('file\0').update(path).update('hash\0').update(fileHashes[index] ?? '')
    }
    return hash.digest('hex')
  } catch {
    return undefined
  }
}

export async function captureWorkspaceDiff(cwd: string, range?: { base: string; head: string }): Promise<WorkspaceDiff> {
  const revisions = range ? [range.base, range.head] : ['HEAD']
  if (range && !revisions.every(value => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value))) throw new Error('Invalid delivery revision.')
  const options = { maxBuffer: 8 * 1024 * 1024 }
  const [{ stdout: head }, { stdout: status }, { stdout: untracked }, { stdout: nameStatus }] = await Promise.all([
    runGit(cwd, ['rev-parse', 'HEAD'], options),
    runGit(cwd, ['status', '--short', '--untracked-files=all'], options),
    range ? { stdout: '' } : runGit(cwd, ['ls-files', '--others', '--exclude-standard', '-z'], options),
    // Detect renames and copies first: a pathspec that only excludes the
    // sensitive name would render `git mv .env plain.txt` as an added file and
    // print the secret. Both ends of such a pair must be excluded together.
    runGit(cwd, ['diff', '--name-status', '-M', '-C', '--find-copies-harder', '-z', '--no-ext-diff', ...revisions, '--'], options),
  ])
  const sensitivePaths: string[] = []
  for (const entry of parseNameStatusZ(nameStatus)) {
    const paths = [entry.fromPath, entry.path].filter((path): path is string => Boolean(path))
    // Excluding only the sensitive half of a rename would make Git render the
    // other half as a plain new file and print the moved secret.
    if (paths.some(isSensitivePath)) sensitivePaths.push(...paths)
  }
  const excluded = sensitivePaths.map(path => `:(top,exclude,literal)${path}`)
  const { stdout: diff } = await runGit(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', ...revisions, '--', ...excluded], options)
  const files = untracked.split('\0').filter(path => path && !isHeliosInternalFile(cwd, path))
  const warnings: string[] = []
  let additions = ''
  let omitted = 0
  let sensitive = new Set(sensitivePaths.filter(isSensitivePath)).size
  for (const [index, path] of files.entries()) {
    if (index >= 200 || additions.length >= 50000) {
      omitted = files.length - index
      break
    }
    if (isSensitivePath(path)) {
      sensitive += 1
      continue
    }
    try {
      const fullPath = join(cwd, path)
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        additions += `\n--- symbolic link: ${path} -> ${await readlink(fullPath)}\n`
        continue
      }
      const file = await openRegularFile(fullPath)
      if (!file || file.size > 20000) {
        omitted += 1
        await file?.handle.close()
        continue
      }
      let content: Buffer
      try {
        content = await readPrefix(file.handle, 20001)
      } finally {
        await file.handle.close()
      }
      if (content.includes(0) || content.length > 20000) {
        omitted += 1
        continue
      }
      const entry = `\n--- new file: ${path}\n${content.toString('utf8')}\n`
      if (additions.length + entry.length > 50000) {
        omitted += 1
        continue
      }
      additions += entry
    } catch {
      omitted += 1
    }
  }
  if (omitted) warnings.push(`${omitted} untracked file(s) were omitted because of count, size, type, or read limits.`)
  if (sensitive) warnings.push(`${sensitive} sensitive file(s) (environment, credential, key, or secret files) were omitted from the diff.`)
  const combined = `${diff}${additions}`
  const truncated = combined.length > 200000
  if (truncated) warnings.push('The textual diff was truncated at 200,000 characters.')
  return {
    head: range?.head ?? head.trim(),
    status,
    diff: truncated ? `${combined.slice(0, 200000)}\n...[diff truncated]` : combined,
    complete: !omitted && !sensitive && !truncated,
    warnings,
  }
}
