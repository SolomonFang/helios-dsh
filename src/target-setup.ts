import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import { chmod, lstat, mkdir, open, readdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { RepositoryTarget } from './domain.js'
import type { HeliosLanguage } from './language.js'
import { pick } from './language.js'
import { safeRelativePath } from './paths.js'
import type { RepositoryCommand, RepositoryCopyRule, RepositoryProfile } from './project-schema.js'
import { runGitResult } from './git.js'
import { isSensitivePath } from './revision.js'
import { redactSecrets } from './redact.js'

const execute = promisify(execFile)

const skippedDirectories = new Set([
  '.git', '.hg', '.svn', '.cache', '.next', '.nuxt', '.turbo', '.venv',
  'node_modules', 'dist', 'build', 'out', 'target', 'coverage', 'vendor',
])

const MAX_SCAN_FILES = 10_000
const MAX_COPY_FILES = 500

export interface RepositorySetupResult {
  copied: Array<{ pattern: string; path: string; bytes: number }>
  skipped: Array<{ pattern: string; path?: string; reason: string }>
  init?: {
    command: string[]
    status: 'passed' | 'failed' | 'skipped'
    output?: string
    durationMs: number
    error?: string
  }
  warnings: string[]
}

function normalizePattern(pattern: string): string {
  return pattern.replaceAll('\\', '/').replace(/^\.\//, '')
}

function hasGlob(pattern: string): boolean {
  return /[*?[\]]/.test(pattern)
}

function globToRegExp(pattern: string): RegExp {
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]!
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        source += '.*'
        index += 1
      } else {
        source += '[^/]*'
      }
      continue
    }
    if (character === '?') {
      source += '[^/]'
      continue
    }
    source += character.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')
  }
  source += '$'
  return new RegExp(source)
}

function outside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
}

/** Reject every symlink below root, including the final file itself. */
async function assertNoSymlinkSegments(root: string, path: string): Promise<void> {
  if (outside(root, path)) throw new Error(`Path escapes the repository: ${path}`)
  const rel = relative(root, path)
  if (!rel) return
  let current = root
  for (const part of rel.split(sep)) {
    current = join(current, part)
    const info = await lstat(current).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    })
    if (!info) break
    if (info.isSymbolicLink()) throw new Error(`Symbolic links are not allowed in ignored-file copy paths: ${current}`)
  }
}

async function assertRealpathInside(root: string, path: string): Promise<void> {
  const canonical = await realpath(path)
  if (outside(root, canonical)) throw new Error(`Resolved path escapes the repository: ${canonical}`)
}

/** Create missing parents one segment at a time without following symlinks. */
async function ensureSafeParents(root: string, directory: string): Promise<void> {
  if (outside(root, directory)) throw new Error(`Destination escapes the worktree: ${directory}`)
  const rel = relative(root, directory)
  let current = root
  for (const part of rel ? rel.split(sep) : []) {
    current = join(current, part)
    let info = await lstat(current).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    })
    if (!info) {
      await mkdir(current)
      info = await lstat(current)
    }
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`Symbolic link or non-directory ignored-file destination parent: ${current}`)
  }
}

/** Copy through file handles so the final path cannot be a symlink either. */
async function copyRegularFile(sourceRoot: string, source: string, destinationRoot: string, destination: string, overwrite: boolean): Promise<void> {
  const [canonicalSourceRoot, canonicalDestinationRoot] = await Promise.all([realpath(sourceRoot), realpath(destinationRoot)])
  await assertNoSymlinkSegments(sourceRoot, source)
  await assertRealpathInside(canonicalSourceRoot, source)
  await ensureSafeParents(destinationRoot, dirname(destination))
  await assertRealpathInside(canonicalDestinationRoot, dirname(destination))
  const destinationInfo = await lstat(destination).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  })
  if (destinationInfo?.isSymbolicLink()) throw new Error(`Symbolic link copy destinations are not allowed: ${destination}`)

  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    if (!(await input.stat()).isFile()) throw new Error(`Ignored-file source is not a regular file: ${source}`)
    const flags = overwrite
      ? constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW
      : constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW
    const output = await open(destination, flags)
    try {
      if (!(await output.stat()).isFile()) throw new Error(`Ignored-file destination is not a regular file: ${destination}`)
      await pipeline(createReadStream('', { fd: input.fd, autoClose: false }), createWriteStream('', { fd: output.fd, autoClose: false }))
      await output.sync()
    } finally {
      await output.close()
    }
  } finally {
    await input.close()
  }
}

async function listFiles(root: string): Promise<string[]> {
  const files: string[] = []
  const queue = ['']
  while (queue.length && files.length < MAX_SCAN_FILES) {
    const directory = queue.shift()!
    let entries
    try {
      entries = await readdir(join(root, directory), { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const path = directory ? `${directory}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!skippedDirectories.has(entry.name)) queue.push(path)
        continue
      }
      if (entry.isFile()) files.push(path)
      if (files.length >= MAX_SCAN_FILES) break
    }
  }
  return files
}

async function matchesForRule(sourcePath: string, rule: RepositoryCopyRule, allFiles: () => Promise<string[]>, language: HeliosLanguage): Promise<{ matches: string[]; warning?: string }> {
  const pattern = normalizePattern(rule.pattern.trim())
  if (!safeRelativePath(pattern) || pattern.split('/').includes('..')) {
    throw new Error(pick(language,
      `忽略文件规则必须是仓库内的相对路径：${rule.pattern}`,
      `An ignored-file rule must be a relative path inside the repository: ${rule.pattern}`))
  }
  if (!hasGlob(pattern)) {
    try {
      const info = await lstat(join(sourcePath, pattern))
      if (!info.isFile()) {
        return { matches: [], warning: pick(language,
          `忽略文件规则不是普通文件，已跳过：${pattern}`,
          `An ignored-file rule is not a regular file and was skipped: ${pattern}`) }
      }
      return { matches: [pattern] }
    } catch {
      return { matches: [] }
    }
  }
  const expression = globToRegExp(pattern)
  const matches = (await allFiles()).filter(path => expression.test(path))
  return { matches }
}

async function copyRule(
  target: RepositoryTarget,
  rule: RepositoryCopyRule,
  sourcePath: string,
  allFiles: () => Promise<string[]>,
  result: RepositorySetupResult,
  language: HeliosLanguage,
): Promise<void> {
  const matched = await matchesForRule(sourcePath, rule, allFiles, language)
  if (matched.warning) result.warnings.push(matched.warning)

  if (!matched.matches.length) {
    if (rule.required) {
      throw new Error(pick(language,
        `必需的忽略文件不存在：${rule.pattern}（${sourcePath}）`,
        `Required ignored file is missing: ${rule.pattern} (${sourcePath})`))
    }
    result.skipped.push({ pattern: rule.pattern, reason: pick(language, '没有匹配到文件', 'No files matched') })
    return
  }

  for (const path of matched.matches) {
    if (result.copied.length >= MAX_COPY_FILES) {
      result.warnings.push(pick(language,
        `拷贝忽略文件超过 ${MAX_COPY_FILES} 个，后续文件已跳过。`,
        `Copying ignored files exceeded ${MAX_COPY_FILES}; remaining files were skipped.`))
      return
    }
    if (!safeRelativePath(path) || path.split('/').includes('..')) {
      result.skipped.push({ pattern: rule.pattern, path, reason: pick(language, '路径越界，已拒绝', 'Path escapes the repository and was rejected') })
      continue
    }
    const source = join(sourcePath, path)
    const destination = join(target.path, path)
    const info = await lstat(source)
    if (info.isSymbolicLink()) {
      result.skipped.push({ pattern: rule.pattern, path, reason: pick(language, '符号链接不自动复制', 'Symbolic links are not copied automatically') })
      continue
    }
    if (!info.isFile()) continue

    const tracked = await runGitResult(target.path, ['ls-files', '--error-unmatch', '--', path])
    if (tracked.ok) {
      throw new Error(pick(language,
        `拷贝目标已被 Git 跟踪，拒绝覆盖：${path}`,
        `Copy destination is already tracked by Git and will not be overwritten: ${path}`))
    }

    let exists = false
    try {
      const destinationInfo = await lstat(destination)
      exists = true
      if (destinationInfo.isSymbolicLink()) throw new Error(`Symbolic link copy destinations are not allowed: ${destination}`)
      if (!destinationInfo.isFile()) {
        result.skipped.push({ pattern: rule.pattern, path, reason: pick(language, '目标不是普通文件', 'Destination is not a regular file') })
        continue
      }
    } catch {
      // Missing destination is the normal case.
    }
    if (exists && rule.mode !== 'overwrite') {
      result.skipped.push({ pattern: rule.pattern, path, reason: pick(language, '目标已存在，按规则跳过', 'Destination exists and the rule keeps it') })
      continue
    }

    if (isSensitivePath(path)) {
      result.warnings.push(pick(language,
        `已按显式规则拷贝敏感文件：${path}`,
        `Copied a sensitive file because the rule names it explicitly: ${path}`))
    }
    await copyRegularFile(sourcePath, source, target.path, destination, rule.mode === 'overwrite')
    if (isSensitivePath(path)) await chmod(destination, 0o600).catch(() => {})
    result.copied.push({ pattern: rule.pattern, path, bytes: info.size })
  }
}

function clip(value: string, limit = 12000): string {
  if (value.length <= limit) return value
  const suffix = `\n…（输出已截断，共 ${value.length} 字符）`
  return `${value.slice(0, Math.max(0, limit - suffix.length))}${suffix}`
}

function digestText(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

async function digestFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function hashCopiedFiles(target: RepositoryTarget, result: RepositorySetupResult): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {}
  for (const item of result.copied) {
    hashes[item.path] = await digestFile(join(target.path, item.path))
  }
  return hashes
}

async function bootstrapSnapshot(
  profile: RepositoryProfile,
  result: RepositorySetupResult,
  copiedHashes: Readonly<Record<string, string>>,
  startedAt: string,
  endedAt: string,
  status: 'passed' | 'failed',
): Promise<NonNullable<RepositoryTarget['bootstrap']>> {
  return {
    protocolVersion: 1,
    status,
    // Hash only non-secret configuration and env key names. Hashing secret
    // values would leave an offline guessing oracle in the run snapshot.
    profileDigest: digestText(JSON.stringify({
      copyIgnored: profile.copyIgnored,
      init: profile.init ? {
        command: profile.init.command,
        cwd: profile.init.cwd,
        timeoutMs: profile.init.timeoutMs,
        shell: profile.init.shell,
        envKeys: Object.keys(profile.init.env ?? {}).sort(),
      } : null,
    })),
    plannedAt: startedAt,
    copyRules: profile.copyIgnored.map(rule => ({
      pattern: rule.pattern,
      required: rule.required,
      mode: rule.mode,
    })),
    ...(profile.init ? {
      initPlan: {
        ...(profile.init.command.length <= 50 ? { command: [...profile.init.command] } : {}),
        commandDigest: digestText(JSON.stringify(profile.init.command)),
        envKeys: Object.keys(profile.init.env ?? {}).sort(),
        cwd: 'worktree' as const,
        timeoutMs: profile.init.timeoutMs,
        shell: profile.init.shell,
      },
    } : {}),
    copiedFiles: result.copied.map(item => {
      const sha256 = copiedHashes[item.path]
      if (!sha256) throw new Error(`Missing copied-file hash for bootstrap audit: ${item.path}`)
      return { ...item, sha256 }
    }),
    skipped: result.skipped,
    ...(result.init ? { initResult: result.init } : {}),
    warnings: result.warnings,
    startedAt,
    endedAt,
  }
}

function commandFor(spec: RepositoryCommand): { file: string; args: string[] } {
  const [file, ...args] = spec.command
  if (!file) throw new Error('初始化命令不能为空。')
  if (spec.cwd === 'repository') {
    throw new Error('初始化命令必须在隔离 Worktree 内执行，不能指向源仓库。')
  }
  if (!spec.shell) return { file, args }
  if (process.platform === 'win32') {
    return { file: 'cmd.exe', args: ['/d', '/s', '/c', spec.command.join(' ')] }
  }
  return { file: '/bin/sh', args: ['-c', spec.command.join(' ')] }
}

async function runInitialization(
  target: RepositoryTarget,
  spec: RepositoryCommand,
  result: RepositorySetupResult,
  language: HeliosLanguage,
): Promise<void> {
  const startedAt = Date.now()
  const { file, args } = commandFor(spec)
  try {
    const output = await execute(file, args, {
      cwd: target.path,
      timeout: spec.timeoutMs,
      maxBuffer: 12 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env, ...(spec.env ?? {}) },
    })
    const text = redactSecrets(clip([output.stdout, output.stderr].filter(Boolean).join('\n')), spec.env)
    result.init = {
      command: [...spec.command],
      status: 'passed',
      durationMs: Date.now() - startedAt,
      ...(text ? { output: text } : {}),
    }
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string; killed?: boolean }
    const text = redactSecrets(clip([failure.stdout ?? '', failure.stderr ?? '', failure.message ?? ''].filter(Boolean).join('\n')), spec.env)
    result.init = {
      command: [...spec.command],
      status: 'failed',
      durationMs: Date.now() - startedAt,
      ...(text ? { output: text } : {}),
      error: pick(language, '初始化命令执行失败', 'Initialization command failed'),
    }
    throw new Error(pick(language,
      `初始化命令执行失败（${target.sourcePath}）：${text.slice(-3000)}`,
      `Initialization command failed (${target.sourcePath}): ${text.slice(-3000)}`))
  }

  // A bootstrap that changes tracked files would silently become part of the
  // delivery. Block instead of committing dependency churn as business changes.
  const changed = await runGitResult(target.path, ['status', '--porcelain', '--untracked-files=no'])
  if (changed.ok && changed.stdout.trim()) {
    throw new Error(pick(language,
      `初始化命令修改了受版本控制的文件，已阻止交付：\n${changed.stdout.trim().slice(0, 2000)}\n请改用不会改写跟踪文件的安装命令，或把这类改动移出初始化脚本。`,
      `The initialization command modified tracked files, so the delivery was blocked:\n${changed.stdout.trim().slice(0, 2000)}\nUse an install command that does not rewrite tracked files, or move that work out of bootstrap.`))
  }

  const expectedHead = target.deliveryHead ?? target.baseHead
  if (expectedHead) {
    const head = await runGitResult(target.path, ['rev-parse', 'HEAD'])
    if (head.ok && head.stdout.trim() && head.stdout.trim() !== expectedHead) {
      throw new Error(pick(language,
        `初始化命令移动了 Worktree 的 HEAD（${expectedHead.slice(0, 12)} → ${head.stdout.trim().slice(0, 12)}），已阻止交付。`,
      `The initialization command moved the worktree HEAD (${expectedHead.slice(0, 12)} → ${head.stdout.trim().slice(0, 12)}), so the delivery was blocked.`))
    }
  }
  if (target.deliveryBranch) {
    const branch = await runGitResult(target.path, ['symbolic-ref', '--short', 'HEAD'])
    if (branch.ok && branch.stdout.trim() && branch.stdout.trim() !== target.deliveryBranch) {
      throw new Error(pick(language,
        `初始化命令切换了 Worktree 分支（${target.deliveryBranch} → ${branch.stdout.trim()}），已阻止交付。`,
        `The initialization command switched the worktree branch (${target.deliveryBranch} → ${branch.stdout.trim()}), so the delivery was blocked.`))
    }
  }
}

/**
 * Apply a repository profile after its isolated worktree exists.
 *
 * Copying and initialization are deliberately limited to isolated targets:
 * without a worktree the destination is the operator's source checkout, and an
 * automatic bootstrap would write outside the delivery boundary.
 */
export async function prepareRepositoryTarget(
  target: RepositoryTarget,
  profile: RepositoryProfile,
  language: HeliosLanguage = 'zh',
): Promise<RepositorySetupResult> {
  const result: RepositorySetupResult = { copied: [], skipped: [], warnings: [] }
  if (!target.isolated) {
    if (profile.copyIgnored.length || profile.init) {
      result.warnings.push(pick(language,
        '目标未使用隔离 Worktree，已跳过忽略文件拷贝和初始化命令。',
        'The target is not an isolated worktree, so ignored-file copying and initialization were skipped.'))
    }
    return result
  }

  const startedAt = new Date().toISOString()
  let copiedHashes: Record<string, string> | undefined
  let files: Promise<string[]> | undefined
  const allFiles = (): Promise<string[]> => {
    files ??= listFiles(target.sourcePath)
    return files
  }
  try {
    for (const rule of profile.copyIgnored) {
      await copyRule(target, rule, target.sourcePath, allFiles, result, language)
    }
    // Sample the copied payload before initialization can rewrite or delete it.
    copiedHashes = await hashCopiedFiles(target, result)
    if (profile.init) await runInitialization(target, profile.init, result, language)
    // The run snapshot schema bounds these arrays; a large copy rule can
    // otherwise make saving the run fail after the worktree was prepared.
    result.skipped = result.skipped.slice(0, 500)
    result.warnings = result.warnings.slice(0, 50)
    target.bootstrap = await bootstrapSnapshot(profile, result, copiedHashes, startedAt, new Date().toISOString(), 'passed')
    return result
  } catch (error) {
    // Keep the partial audit trail on the in-memory target for diagnostics.
    // The caller still blocks the run; no source tree or tracked file changes
    // are left behind by this function.
    try {
      const hashes = copiedHashes ?? await hashCopiedFiles(target, result)
      target.bootstrap = await bootstrapSnapshot(profile, result, hashes, startedAt, new Date().toISOString(), 'failed')
    } catch {
      // Preserve the original setup failure if even the partial audit cannot be read.
    }
    throw error
  }
}
