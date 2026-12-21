import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepositoryTarget } from '../src/domain.js'
import { prepareRepositoryTarget } from '../src/target-setup.js'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-setup-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function gitRepo(path: string): void {
  mkdirSync(path, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: path })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: path })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: path })
}

function target(sourcePath: string, path: string): RepositoryTarget {
  return { sourcePath, path, isolated: true }
}

describe('repository target setup', () => {
  it('copies an explicitly named ignored file and runs an initialization command in the worktree', async () => {
    const source = join(root, 'source')
    const worktree = join(root, 'worktree')
    mkdirSync(source)
    mkdirSync(worktree)
    writeFileSync(join(source, '.env.local'), 'PORT=3000\n')
    const result = await prepareRepositoryTarget(target(source, worktree), {
      copyIgnored: [{ pattern: '.env.local', required: true, mode: 'missing' }],
      init: { command: [process.execPath, '-e', 'process.stdout.write("ready")'], cwd: 'worktree', timeoutMs: 10_000, shell: false },
    }, 'en')

    expect(result.copied).toEqual([{ pattern: '.env.local', path: '.env.local', bytes: 10 }])
    expect(readFileSync(join(worktree, '.env.local'), 'utf8')).toBe('PORT=3000\n')
    expect(result.init?.status).toBe('passed')
    expect(result.init?.output).toContain('ready')
  })

  it('matches glob rules inside hidden configuration directories', async () => {
    const source = join(root, 'source')
    const worktree = join(root, 'worktree')
    mkdirSync(join(source, '.config'), { recursive: true })
    mkdirSync(worktree)
    writeFileSync(join(source, '.config', 'local.yml'), 'debug: true\n')
    const result = await prepareRepositoryTarget(target(source, worktree), {
      copyIgnored: [{ pattern: '.config/*.yml', required: true, mode: 'missing' }],
    }, 'en')
    expect(result.copied).toHaveLength(1)
    expect(readFileSync(join(worktree, '.config', 'local.yml'), 'utf8')).toBe('debug: true\n')
  })

  it('blocks an initialization command that modifies tracked files', async () => {
    const source = join(root, 'source')
    const worktree = join(root, 'worktree')
    mkdirSync(source)
    gitRepo(worktree)
    writeFileSync(join(worktree, 'package.json'), '{"name":"demo"}\n')
    execFileSync('git', ['add', 'package.json'], { cwd: worktree })
    execFileSync('git', ['commit', '-q', '-m', 'initial'], { cwd: worktree })

    await expect(prepareRepositoryTarget(target(source, worktree), {
      copyIgnored: [],
      init: {
        command: [process.execPath, '-e', 'require("node:fs").writeFileSync("package.json", "{\\"name\\":\\"changed\\"}\\n")'],
        cwd: 'worktree',
        timeoutMs: 10_000,
        shell: false,
      },
    }, 'en')).rejects.toThrow(/modified tracked files/)
  })

  it('blocks an initialization command that moves the worktree HEAD', async () => {
    const source = join(root, 'source')
    const worktree = join(root, 'worktree')
    mkdirSync(source)
    gitRepo(worktree)
    writeFileSync(join(worktree, 'README.md'), 'demo\n')
    execFileSync('git', ['add', 'README.md'], { cwd: worktree })
    execFileSync('git', ['commit', '-q', '-m', 'initial'], { cwd: worktree })
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktree }).toString().trim()

    await expect(prepareRepositoryTarget({
      sourcePath: source,
      path: worktree,
      isolated: true,
      baseHead: head,
      deliveryHead: head,
    }, {
      copyIgnored: [],
      init: {
        command: ['git', 'commit', '--allow-empty', '-m', 'bootstrap'],
        cwd: 'worktree',
        timeoutMs: 10_000,
        shell: false,
      },
    }, 'en')).rejects.toThrow(/moved the worktree HEAD/)
  })

  it('does not write to a non-isolated target', async () => {
    const source = join(root, 'source')
    mkdirSync(source)
    writeFileSync(join(source, '.env'), 'SECRET=1\n')
    const result = await prepareRepositoryTarget({ sourcePath: source, path: source, isolated: false }, {
      copyIgnored: [{ pattern: '.env', required: true, mode: 'missing' }],
    }, 'en')
    expect(result.copied).toEqual([])
    expect(result.warnings.join('\n')).toMatch(/not an isolated worktree/)
  })

  it('redacts secret-like environment values from initialization output', async () => {
    const worktree = join(root, 'worktree')
    mkdirSync(worktree)
    const result = await prepareRepositoryTarget(target(root, worktree), {
      copyIgnored: [],
      init: {
        command: [process.execPath, '-e', 'process.stdout.write(process.env.API_TOKEN ?? "")'],
        cwd: 'worktree',
        timeoutMs: 10_000,
        env: { API_TOKEN: 'super-secret-value' },
        shell: false,
      },
    }, 'en')
    expect(result.init?.output).toBe('***')
    expect(result.init?.output).not.toContain('super-secret-value')
  })

  it('keeps initialization output within the run snapshot limit', async () => {
    const worktree = join(root, 'worktree')
    mkdirSync(worktree)
    const result = await prepareRepositoryTarget(target(root, worktree), {
      copyIgnored: [],
      init: {
        command: [process.execPath, '-e', 'process.stdout.write("x".repeat(20000))'],
        cwd: 'worktree',
        timeoutMs: 10_000,
        shell: false,
      },
    }, 'en')
    expect(result.init?.output?.length).toBeLessThanOrEqual(12_000)
    expect(result.init?.output).toContain('输出已截断')
  })
})
