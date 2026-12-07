import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyRepositoryTargets, createRepositoryTarget, removeRepositoryTargets } from '../src/isolation.js'

let root = ''
let repo = ''
const previousHome = process.env.DSH_HOME

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'helios-test',
      GIT_AUTHOR_EMAIL: 'helios@example.com',
      GIT_COMMITTER_NAME: 'helios-test',
      GIT_COMMITTER_EMAIL: 'helios@example.com',
    },
  })
}

function commitRepo(message: string): void {
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-m', message])
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-iso-'))
  repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  process.env.DSH_HOME = join(root, 'home')
  git(repo, ['init', '-q'])
  writeFileSync(join(repo, 'app.txt'), 'v1\n')
  commitRepo('init')
})

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

describe('worktree isolation', () => {
  it('creates a detached worktree without touching the source repository', async () => {
    const target = await createRepositoryTarget(repo, 'run-1', 0, true)
    expect(target.isolated).toBe(true)
    expect(target.path).not.toBe(repo)
    expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toBe('v1\n')
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
    await removeRepositoryTargets([target])
  })

  it('applies worktree changes back to a clean source repository', async () => {
    const target = await createRepositoryTarget(repo, 'run-2', 0, true)
    writeFileSync(join(target.path, 'app.txt'), 'v2\n')
    writeFileSync(join(target.path, 'new.txt'), 'added\n')

    await applyRepositoryTargets([target])

    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v2\n')
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('added\n')
    const status = git(repo, ['status', '--porcelain'])
    expect(status).toMatch(/app\.txt/)
    expect(status).toMatch(/new\.txt/)
    // Applying must never create a commit in the source repository.
    expect(git(repo, ['rev-list', '--count', 'HEAD']).trim()).toBe('1')
    await removeRepositoryTargets([target])
  })

  it('blocks apply when the source repository moved after the run started', async () => {
    const target = await createRepositoryTarget(repo, 'run-3', 0, true)
    writeFileSync(join(target.path, 'app.txt'), 'from-worktree\n')
    writeFileSync(join(repo, 'app.txt'), 'user-edit\n')

    await expect(applyRepositoryTargets([target])).rejects.toThrow(/Source repository changed/)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('user-edit\n')
    await removeRepositoryTargets([target])
  })

  it('blocks apply when the worktree gained commits', async () => {
    const target = await createRepositoryTarget(repo, 'run-4', 0, true)
    writeFileSync(join(target.path, 'app.txt'), 'committed\n')
    git(target.path, ['add', '-A'])
    git(target.path, ['commit', '-m', 'inside worktree'])

    await expect(applyRepositoryTargets([target])).rejects.toThrow(/contains new commits/)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
    await removeRepositoryTargets([target])
  })
})
