import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { discoverRepositories, normalizeRepositoryPath, pathCovers } from '../src/repository.js'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-repo-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function initRepo(path: string): string {
  mkdirSync(path, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: path })
  return realpathSync(path)
}

describe('pathCovers', () => {
  it('accepts the root itself and nested paths', () => {
    expect(pathCovers('/work/repo', '/work/repo')).toBe(true)
    expect(pathCovers('/work/repo', '/work/repo/src/index.ts')).toBe(true)
  })

  it('rejects sibling prefixes and parents', () => {
    expect(pathCovers('/work/repo', '/work/repository')).toBe(false)
    expect(pathCovers('/work/repo', '/work')).toBe(false)
    expect(pathCovers('/work/repo', '/work/repo-other/x')).toBe(false)
  })
})

describe('normalizeRepositoryPath', () => {
  it('resolves relative paths against the workspace and removes trailing slashes', async () => {
    const repo = initRepo(join(root, 'repo'))
    expect(await normalizeRepositoryPath('repo/', root)).toBe(repo)
  })

  it.skipIf(process.platform === 'win32')('canonicalizes symlinks', async () => {
    const repo = initRepo(join(root, 'repo'))
    const link = join(root, 'link')
    symlinkSync(repo, link)
    expect(await normalizeRepositoryPath(link, root)).toBe(repo)
  })

  it('falls back to an absolute path when the target is missing', async () => {
    expect(await normalizeRepositoryPath('missing', root)).toBe(join(root, 'missing'))
  })
})

describe('discoverRepositories', () => {
  it('finds the workspace repository, nested repositories and authorized roots', async () => {
    const primary = initRepo(join(root, 'primary'))
    const nested = initRepo(join(primary, 'packages', 'nested'))
    const authorized = initRepo(join(root, 'authorized'))
    const discovery = await discoverRepositories(primary, [join(root, 'authorized')])
    const paths = discovery.repositories.map(repository => repository.path)
    expect(paths).toContain(primary)
    expect(paths).toContain(nested)
    expect(paths).toContain(authorized)
    expect(discovery.repositories.find(repository => repository.primary)?.path).toBe(primary)
    expect(discovery.complete).toBe(true)
  })

  it('warns instead of failing when an authorized root cannot be read', async () => {
    const discovery = await discoverRepositories(join(root, 'workspace'), [join(root, 'missing')])
    expect(discovery.warnings.join('\n')).toMatch(/无法访问授权目录/)
  })
})
