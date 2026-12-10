import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildChangeFiles, captureFileDiffPreview, collectRepositoryChanges, collectRunChanges, MAX_FILES_PER_REPOSITORY, MAX_HISTORICAL_FILE_DIFF_BYTES, MAX_RUN_DIFF_BYTES, parseNameStatusZ, parseNumstatZ } from '../src/changes.js'
import { removeRepositoryTargets } from '../src/isolation.js'
import { createLegacyTarget as legacyTarget } from './legacy-target.js'
import { changeFileSchema, MAX_FILE_DIFF_BYTES, type RepositoryTarget } from '../src/domain.js'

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
  root = mkdtempSync(join(tmpdir(), 'helios-changes-'))
  repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  process.env.DSH_HOME = join(root, 'home')
  git(repo, ['init', '-q'])
  writeFileSync(join(repo, 'app.txt'), 'v1\n')
  writeFileSync(join(repo, 'old.txt'), 'old\n')
  writeFileSync(join(repo, 'move.txt'), 'move me\n')
  commitRepo('init')
})

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

describe('git -z parsers', () => {
  it('parses regular and renamed name-status records', () => {
    expect(parseNameStatusZ('M\0app.txt\0R100\0old.txt\0new.txt\0A\0added.txt\0')).toEqual([
      { status: 'M', path: 'app.txt' },
      { status: 'R', path: 'new.txt', fromPath: 'old.txt' },
      { status: 'A', path: 'added.txt' },
    ])
  })

  it('parses regular, binary and renamed numstat records', () => {
    expect(parseNumstatZ('2\t1\tapp.txt\0-\t-\timage.png\0')).toEqual([
      { path: 'app.txt', additions: 2, deletions: 1 },
      { path: 'image.png', binary: true },
    ])
    expect(parseNumstatZ('3\t2\t\0old.txt\0new.txt\0')).toEqual([{ path: 'new.txt', fromPath: 'old.txt', additions: 3, deletions: 2 }])
  })
})

describe('buildChangeFiles', () => {
  it('merges statistics, untracked files and rename sources', () => {
    const built = buildChangeFiles(
      [
        { status: 'M', path: 'app.txt' },
        { status: 'R', path: 'new.txt', fromPath: 'old.txt' },
        { status: 'D', path: 'gone.txt' },
      ],
      [
        { path: 'app.txt', additions: 2, deletions: 1 },
        { path: 'new.txt', additions: 0, deletions: 0 },
      ],
      [{ path: 'untracked.txt', additions: 4 }],
    )
    expect(built.files).toEqual([
      { path: 'app.txt', changeType: 'modified', additions: 2, deletions: 1 },
      { path: 'gone.txt', changeType: 'deleted' },
      { path: 'new.txt', changeType: 'renamed', fromPath: 'old.txt', additions: 0, deletions: 0 },
      { path: 'untracked.txt', changeType: 'added', additions: 4 },
    ])
    expect(built.additions).toBe(6)
    expect(built.deletions).toBe(1)
    expect(built.truncated).toBe(false)
  })

  it('truncates long listings but keeps the full totals', () => {
    const nameStatus = Array.from({ length: 300 }, (_, index) => ({ status: 'M', path: `file-${index}.txt` }))
    const built = buildChangeFiles(nameStatus, [], [], { perRepository: 200 })
    expect(built.files).toHaveLength(200)
    // The count describes the real change set, so the card never shows
    // "200 files" for a 300-file delivery.
    expect(built.fileCount).toBe(300)
    expect(built.additions).toBe(0)
    expect(built.truncated).toBe(true)
    expect(built.warnings.join(' ')).toMatch(/Only the first 200 of 300/)
  })

  it('marks omitted overlong paths as an incomplete listing', () => {
    const built = buildChangeFiles([{ status: 'M', path: 'x'.repeat(1001) }], [], [])
    expect(built.files).toEqual([])
    expect(built.truncated).toBe(true)
  })
})

describe('collectRepositoryChanges', () => {
  it('reads the isolated worktree against its delivery baseline', async () => {
    const target = await legacyTarget(repo, 'run-changes', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v1\nv2\n')
      writeFileSync(join(target.path, 'new.txt'), 'brand new\n')
      git(target.path, ['rm', '-q', 'old.txt'])
      git(target.path, ['mv', 'move.txt', 'moved.txt'])

      const set = await collectRepositoryChanges(target)
      expect(set.error).toBeUndefined()
      expect(set.isolated).toBe(true)
      expect(set.base).toBe(target.baseHead)
      const byPath = new Map(set.files.map(file => [file.path, file]))
      expect(byPath.get('app.txt')).toMatchObject({ changeType: 'modified', additions: 1 })
      expect(byPath.get('new.txt')).toMatchObject({ changeType: 'added', additions: 1 })
      expect(byPath.get('old.txt')).toMatchObject({ changeType: 'deleted', deletions: 1 })
      expect(byPath.get('moved.txt')).toMatchObject({ changeType: 'renamed', fromPath: 'move.txt' })
      expect(byPath.get('app.txt')?.diffPreview?.text).toContain('+v2')
      expect(byPath.get('new.txt')?.diffPreview?.text).toContain('+brand new')
      expect(byPath.get('old.txt')?.diffPreview?.text).toContain('-old')
      expect(byPath.get('moved.txt')?.diffPreview?.text).toContain('rename from move.txt')
      expect(set.fileCount).toBe(4)
      expect(set.additions).toBeGreaterThanOrEqual(2)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('reads a non-isolated workspace against HEAD', async () => {
    writeFileSync(join(repo, 'app.txt'), 'v2\n')
    writeFileSync(join(repo, 'untracked.txt'), 'fresh\n')
    const target: RepositoryTarget = { sourcePath: repo, path: repo, isolated: false }
    const set = await collectRepositoryChanges(target)
    expect(set.base).toBe('HEAD')
    expect(set.files.map(file => file.path)).toEqual(['app.txt', 'untracked.txt'])
    expect(set.files[0]).toMatchObject({ changeType: 'modified', additions: 1, deletions: 1 })
    expect(set.files[1]).toMatchObject({ changeType: 'added', additions: 1 })
  })

  it('marks untracked discovery beyond 200 files as truncated', async () => {
    for (let index = 0; index < 201; index += 1) writeFileSync(join(repo, `new-${index}.txt`), '')
    const set = await collectRepositoryChanges({ sourcePath: repo, path: repo, isolated: false })
    expect(set.files).toHaveLength(200)
    expect(set.truncated).toBe(true)
    expect(set.warnings.join(' ')).toMatch(/discovery stopped at 200/)
  })

  it('excludes Helios internal artifacts from the listing', async () => {
    process.env.DSH_HOME = repo
    writeFileSync(join(repo, 'app.txt'), 'v2\n')
    writeFileSync(join(repo, 'helios.sqlite'), 'db\n')
    mkdirSync(join(repo, 'helios-worktrees', 'run'), { recursive: true })
    writeFileSync(join(repo, 'helios-worktrees', 'run', 'scratch.txt'), 'scratch\n')
    const set = await collectRepositoryChanges({ sourcePath: repo, path: repo, isolated: false })
    expect(set.files.map(file => file.path)).toEqual(['app.txt'])
  })

  it.skipIf(process.platform === 'win32')('redacts both ends of sensitive renames, binary files, and symbolic links', async () => {
    writeFileSync(join(repo, '.env'), 'PRIVATE-VALUE\n')
    symlinkSync('outside-target', join(repo, 'old-link'))
    commitRepo('baseline')
    git(repo, ['mv', '.env', 'plain.txt'])
    git(repo, ['rm', 'old-link'])
    writeFileSync(join(repo, 'settings.key'), 'PRIVATE-VALUE')
    writeFileSync(join(repo, 'image'), Buffer.from([1, 0, 2]))
    symlinkSync('plain.txt', join(repo, 'new-link'))
    const set = await collectRepositoryChanges({ path: repo, sourcePath: repo, isolated: false })
    const previews = Object.fromEntries(set.files.map(f => [f.path, f.diffPreview]))
    expect(previews).toMatchObject({ 'plain.txt': { reason: 'sensitive' }, 'settings.key': { reason: 'sensitive' },
      image: { reason: 'binary' }, 'old-link': { reason: 'unavailable' }, 'new-link': { reason: 'unavailable' } })
    expect(JSON.stringify(previews)).not.toMatch(/PRIVATE-VALUE|outside-target/)
  })

  it('reads literal filenames only and refuses a directory replacement or traversal', async () => {
    mkdirSync(join(repo, 'dir'))
    writeFileSync(join(repo, 'dir', '.env'), 'PRIVATE-VALUE')
    writeFileSync(join(repo, '*.txt'), 'literal')
    git(repo, ['add', '-A'])
    const preview = (path: string) => captureFileDiffPreview(repo, 'HEAD', { path, changeType: 'added' }, false)
    expect((await preview('*.txt')).text).toContain('+literal')
    expect(await preview('dir')).toEqual({ reason: 'unavailable' })
    expect(await preview('../outside')).toEqual({ reason: 'unavailable' })
  })

  it('reports an error state instead of throwing when Git cannot be read', async () => {
    const set = await collectRepositoryChanges({ sourcePath: join(root, 'missing'), path: join(root, 'missing'), isolated: false })
    expect(set.files).toEqual([])
    expect(set.error).toBeTruthy()
  })

  it('groups several repositories in one change list', async () => {
    const repoB = join(root, 'repo-b')
    mkdirSync(repoB, { recursive: true })
    git(repoB, ['init', '-q'])
    writeFileSync(join(repoB, 'b.txt'), 'b\n')
    git(repoB, ['add', '-A'])
    git(repoB, ['commit', '-m', 'init'])

    const targetA = await legacyTarget(repo, 'run-multi-changes', 0, true)
    const targetB = await legacyTarget(repoB, 'run-multi-changes', 1, true)
    try {
      writeFileSync(join(targetA.path, 'app.txt'), 'v2\n')
      writeFileSync(join(targetB.path, 'c.txt'), 'c\n')
      const changes = await collectRunChanges([targetA, targetB])
      expect(changes.sets).toHaveLength(2)
      expect(changes.totalFiles).toBe(2)
      expect(changes.sets.map(set => set.sourcePath)).toEqual([repo, repoB])
    } finally {
      await removeRepositoryTargets([targetA, targetB])
    }
  })

  it('reads checkpoint files and patches from Git even after worktree cleanup and later edits', async () => {
    const base = git(repo, ['rev-parse', 'HEAD']).trim()
    writeFileSync(join(repo, 'app.txt'), 'approved version\n')
    git(repo, ['add', 'app.txt'])
    git(repo, ['commit', '-qm', 'deliver'])
    const head = git(repo, ['rev-parse', 'HEAD']).trim()
    writeFileSync(join(repo, 'app.txt'), 'later change\n')
    writeFileSync(join(repo, 'other.txt'), 'unrelated\n')
    const set = await collectRepositoryChanges({ sourcePath: repo, path: join(root, 'removed-worktree'), isolated: true, checkpointed: true, baseHead: base, deliveryBase: base, deliveryHead: head })
    expect(set.head).toBe(head)
    expect(set.files.map(file => file.path)).toEqual(['app.txt'])
    expect(set.files[0]?.diffPreview?.text).toContain('+approved version')
    expect(set.files[0]?.diffPreview?.text).not.toContain('later change')
  })

  it('uses the recorded delivery baseline after a rebase', async () => {
    const target = await legacyTarget(repo, 'run-changes-rebase', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      // Simulate a completed rebase: the worktree HEAD moved to a delivery commit
      // whose patch baseline is the recorded `deliveryBase`.
      git(target.path, ['checkout', '-q', '-b', 'helios/delivery'])
      git(target.path, ['add', '-A'])
      git(target.path, ['commit', '-q', '-m', 'delivery'])
      const head = git(target.path, ['rev-parse', 'HEAD']).trim()
      const updated: RepositoryTarget = { ...target, deliveryHead: head, deliveryBase: target.baseHead, deliveryBranch: 'helios/delivery' }
      writeFileSync(join(target.path, 'app.txt'), 'v2\nv3\n')
      const set = await collectRepositoryChanges(updated)
      expect(set.base).toBe(target.baseHead)
      expect(set.files).toEqual([expect.objectContaining({ path: 'app.txt', changeType: 'modified', additions: 2, deletions: 1 })])
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('falls back to uncommitted changes when the baseline is not an ancestor of HEAD', async () => {
    const target = await legacyTarget(repo, 'run-changes-stale-base', 0, true)
    try {
      // A delivery commit on its own baseline, but the record points the patch
      // baseline at a commit the worktree does not contain: diffing it would show
      // the source history in reverse.
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      git(target.path, ['checkout', '-q', '-b', 'helios/delivery'])
      git(target.path, ['add', '-A'])
      git(target.path, ['commit', '-q', '-m', 'delivery'])
      writeFileSync(join(target.path, 'draft.txt'), 'uncommitted\n')
      const head = git(target.path, ['rev-parse', 'HEAD']).trim()
      // The source repository advanced past the worktree base: that commit is a
      // known object but not an ancestor of the worktree HEAD.
      writeFileSync(join(repo, 'moved.txt'), 'moved\n')
      git(repo, ['add', '-A'])
      git(repo, ['commit', '-m', 'advance source'])
      const sourceHead = git(repo, ['rev-parse', 'HEAD']).trim()
      const stale: RepositoryTarget = { ...target, deliveryHead: head, deliveryBase: sourceHead, deliveryBranch: 'helios/delivery' }

      const set = await collectRepositoryChanges(stale)
      expect(set.base).toBe('HEAD')
      expect(set.files).toEqual([expect.objectContaining({ path: 'draft.txt', changeType: 'added' })])
      expect(set.warnings.join(' ')).toMatch(/not an ancestor/)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('lists only uncommitted changes when HEAD moved without a delivery baseline', async () => {
    const target = await legacyTarget(repo, 'run-changes-no-base', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'v2\n')
      git(target.path, ['checkout', '-q', '-b', 'helios/delivery'])
      git(target.path, ['add', '-A'])
      git(target.path, ['commit', '-q', '-m', 'delivery'])
      writeFileSync(join(target.path, 'draft.txt'), 'uncommitted\n')
      const head = git(target.path, ['rev-parse', 'HEAD']).trim()
      const set = await collectRepositoryChanges({ ...target, deliveryHead: head, deliveryBranch: 'helios/delivery' })
      expect(set.base).toBe('HEAD')
      expect(set.files.map(file => file.path)).toEqual(['draft.txt'])
      expect(set.warnings.join(' ')).toMatch(/without a recorded delivery baseline/)
    } finally {
      await removeRepositoryTargets([target])
    }
  })
})

describe('limits', () => {
  it('lets the sidebar fetch a larger single-file diff than the list preview', async () => {
    writeFileSync(join(repo, 'big.txt'), 'base\n')
    git(repo, ['add', 'big.txt'])
    git(repo, ['commit', '-m', 'big base'])
    writeFileSync(join(repo, 'big.txt'), Array.from({ length: 900 }, (_, index) => `line ${index} ${'x'.repeat(40)}`).join('\n'))
    const file = { path: 'big.txt', changeType: 'modified' as const }
    const small = await captureFileDiffPreview(repo, 'HEAD', file, false)
    expect(small.truncated).toBe(true)
    const large = await captureFileDiffPreview(repo, 'HEAD', file, false, undefined, MAX_HISTORICAL_FILE_DIFF_BYTES)
    expect(large.truncated).toBeFalsy()
    expect(Buffer.byteLength(large.text ?? '')).toBeGreaterThan(16 * 1024)
  })

  it('bounds UTF-8 text per file and across repositories, preserving legacy records', async () => {
    const repoB = join(root, 'clone')
    git(root, ['clone', '-q', repo, repoB])
    for (const path of [repo, repoB]) {
      for (let i = 0; i < 6; i++) writeFileSync(join(path, `${i}.txt`), '界'.repeat(6000))
    }
    const changes = await collectRunChanges([repo, repoB].map(path => ({ path, sourcePath: path, isolated: false })))
    const previews = changes.sets.flatMap(s => s.files.map(f => f.diffPreview))
    const sizes = previews.map(p => Buffer.byteLength(p?.text ?? ''))
    expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_FILE_DIFF_BYTES)
    expect(sizes.reduce((a, b) => a + b)).toBeLessThanOrEqual(MAX_RUN_DIFF_BYTES)
    expect(previews[0]?.truncated).toBe(true)
    expect(previews.at(-1)).toEqual({ reason: 'limit' })
    expect(changeFileSchema.parse({ path: 'x', changeType: 'modified' }).diffPreview).toBeUndefined()
  })

  it('keeps the per-repository cap small enough for a card', () => {
    expect(MAX_FILES_PER_REPOSITORY).toBeLessThanOrEqual(500)
  })
})
