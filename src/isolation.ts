import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readlink, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { RepositoryTarget } from './domain.js'
import { captureRevision, captureWorkspaceBaseline } from './revision.js'

const execute = promisify(execFile)

async function git(cwd: string, args: string[], maxBuffer = 16 * 1024 * 1024) {
  return execute('git', args, { cwd, maxBuffer, windowsHide: true })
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

export async function createRepositoryTarget(sourcePath: string, runId: string, index: number, isolationEnabled: boolean): Promise<RepositoryTarget> {
  const baseline = await captureWorkspaceBaseline(sourcePath)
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
  try {
    await git(sourcePath, ['worktree', 'add', '--detach', path, 'HEAD'])
    return { sourcePath, path, isolated: true, baseRevision: baseline.revision, baseHead: head.trim() }
  } catch (error) {
    await git(sourcePath, ['worktree', 'remove', '--force', path]).catch(() => {})
    await rm(path, { recursive: true, force: true }).catch(() => {})
    throw new Error(`Unable to create isolated worktree for ${sourcePath}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

interface ApplyPlan {
  target: RepositoryTarget
  patchPath: string
  untracked: string[]
  copied: string[]
}

async function removeCopiedFiles(paths: string[], errors: string[]): Promise<void> {
  for (const path of paths.reverse()) {
    await rm(path, { force: true, recursive: true }).catch(error => {
      errors.push(`Failed to remove copied file ${path}: ${error instanceof Error ? error.message : String(error)}`)
    })
  }
}

export async function applyRepositoryTargets(targets: RepositoryTarget[]): Promise<void> {
  const isolated = targets.filter(target => target.isolated)
  if (!isolated.length) return
  for (const target of isolated) {
    const current = await captureRevision(target.sourcePath)
    if (!current || current !== target.baseRevision) {
      throw new Error(`Source repository changed after the run started; apply was blocked: ${target.sourcePath}`)
    }
    if (target.baseHead) {
      const { stdout } = await git(target.path, ['rev-parse', 'HEAD']).catch(() => ({ stdout: '' }))
      const head = stdout.trim()
      if (!head) {
        throw new Error(`Cannot read the isolated worktree HEAD; apply was blocked: ${target.path}`)
      }
      if (head !== target.baseHead) {
        throw new Error(`The isolated worktree contains new commits (HEAD moved from ${target.baseHead.slice(0, 12)} to ${head.slice(0, 12)}). Apply only covers uncommitted changes, so applying now would silently drop those commits. Reset the worktree commits or discard this run: ${target.path}`)
      }
    }
  }
  const plans: ApplyPlan[] = []
  try {
    for (const target of isolated) {
      const { stdout: diff } = await git(target.path, ['diff', '--binary', 'HEAD', '--'])
      const patchPath = `${target.path}.patch`
      await writeFile(patchPath, diff, { flag: 'wx' }).catch(async error => {
        if (error?.code !== 'EEXIST') throw error
        await writeFile(patchPath, diff)
      })
      const plan: ApplyPlan = { target, patchPath, untracked: await untrackedFiles(target.path), copied: [] }
      if (diff.trim()) await git(target.sourcePath, ['apply', '--check', patchPath])
      plans.push(plan)
    }
    const applied: ApplyPlan[] = []
    try {
      for (const plan of plans) {
        const { target, patchPath } = plan
        const { stdout: diff } = await git(target.path, ['diff', '--binary', 'HEAD', '--'])
        if (diff.trim()) await git(target.sourcePath, ['apply', patchPath])
        applied.push(plan)
        for (const relative of plan.untracked) {
          const source = resolve(target.path, relative)
          const destination = resolve(target.sourcePath, relative)
          const info = await lstat(source)
          await mkdir(dirname(destination), { recursive: true })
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
    } catch (error) {
      const rollbackErrors: string[] = []
      for (const plan of [...applied].reverse()) {
        if (plan.copied.length) await removeCopiedFiles(plan.copied, rollbackErrors)
        await git(plan.target.sourcePath, ['apply', '-R', plan.patchPath]).catch(rollbackError => {
          rollbackErrors.push(`Failed to reverse the patch in ${plan.target.sourcePath}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`)
        })
      }
      const message = error instanceof Error ? error.message : String(error)
      if (rollbackErrors.length) {
        throw new Error(`${message}\nRollback was incomplete; the source repositories may contain partially applied changes:\n- ${rollbackErrors.join('\n- ')}`)
      }
      throw error
    }
  } finally {
    for (const plan of plans) await unlink(plan.patchPath).catch(() => {})
  }
}

export async function removeRepositoryTargets(targets: RepositoryTarget[]): Promise<void> {
  const errors: string[] = []
  for (const target of targets.filter(item => item.isolated)) {
    await git(target.sourcePath, ['worktree', 'remove', '--force', target.path]).catch(() => {})
    try {
      await rm(target.path, { recursive: true, force: true })
      await rm(`${target.path}.patch`, { force: true })
    } catch (error) {
      errors.push(`${target.sourcePath}: ${error instanceof Error ? error.message : String(error)}`)
    }
    await git(target.sourcePath, ['worktree', 'prune']).catch(() => {})
  }
  if (errors.length) throw new Error(`Some worktrees could not be removed: ${errors.join('; ')}`)
}
