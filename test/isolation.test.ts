import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RepositoryTarget } from '../src/domain.js'
import {
  MAX_CONFLICT_FILES,
  applyRepositoryTargets,
  captureConflictFingerprints,
  captureUnmergedFiles,
  checkpointDelivery,
  conflictLimitError,
  continueRepositoryRebase,
  createRepositoryTarget,
  listSourceBranches,
  rebaseRepositoryTarget,
  refreshSourceBranches,
  removeRepositoryTargets,
  recoverCopiedFiles,
  sameDeliveryPatch,
  switchSourceBranch,
  scanConflictMarkers,
  verifyConflictResolution,
} from '../src/isolation.js'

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
  git(repo, ['config', 'user.name', 'Repo User'])
  git(repo, ['config', 'user.email', 'repo@example.com'])
  writeFileSync(join(repo, 'app.txt'), 'v1\n')
  commitRepo('init')
})

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

describe('worktree isolation', () => {
  it('does not execute repository hooks when continuing a repaired rebase', async () => {
    const baseBranch = git(repo, ['symbolic-ref', '--short', 'HEAD']).trim()
    const proof = join(root, 'hook-ran')
    mkdirSync(join(repo, '.githooks'), { recursive: true })
    git(repo, ['config', 'core.hooksPath', '.githooks'])
    for (const name of ['prepare-commit-msg', 'post-commit', 'post-rewrite']) {
      const hook = join(repo, '.githooks', name)
      writeFileSync(hook, `#!/bin/sh\nprintf '${name}\\n' >> "${proof}"\n`)
      chmodSync(hook, 0o755)
    }
    git(repo, ['checkout', '-q', '-b', 'delivery'])
    writeFileSync(join(repo, 'app.txt'), 'delivery\n')
    commitRepo('delivery')
    git(repo, ['checkout', '-q', baseBranch])
    writeFileSync(join(repo, 'app.txt'), 'target\n')
    commitRepo('target')
    git(repo, ['checkout', '-q', '-b', 'target'])
    git(repo, ['checkout', '-q', 'delivery'])
    rmSync(proof, { force: true })
    expect(() => git(repo, ['rebase', 'target'])).toThrow()
    writeFileSync(join(repo, 'app.txt'), 'resolved\n')

    const result = await continueRepositoryRebase({ sourcePath: repo, path: repo, isolated: true }, { paths: ['app.txt'] })

    expect(result.status).toBe('succeeded')
    expect(existsSync(proof)).toBe(false)
  })

  it('creates a dedicated branch worktree without touching the source repository', async () => {
    const target = await createRepositoryTarget(repo, 'run-1', 0, true)
    expect(target.isolated).toBe(true)
    expect(target.deliveryBranch).toBe('helios-run1')
    expect(target.path).not.toBe(repo)
    expect(readFileSync(join(target.path, 'app.txt'), 'utf8')).toBe('v1\n')
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
    await removeRepositoryTargets([target])
  })

  it('removes a checkpointed worktree idempotently after a partial discard', async () => {
    const target = await createRepositoryTarget(repo, 'run-idempotent', 0, true)
    await removeRepositoryTargets([target])
    expect(existsSync(target.path)).toBe(false)
    await expect(removeRepositoryTargets([target])).resolves.toBeUndefined()
  })

  it('removes a partially copied file during inline force recovery', async () => {
    const source = join(root, 'copy-source')
    const worktree = join(root, 'copy-worktree')
    mkdirSync(source, { recursive: true })
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(worktree, 'partial.txt'), 'complete\n')
    writeFileSync(join(source, 'partial.txt'), 'half')
    const target = { sourcePath: source, path: worktree, isolated: true } as RepositoryTarget

    const errors = await recoverCopiedFiles(target, [{ path: join(source, 'partial.txt'), fingerprint: '' }], [], { force: true })

    expect(errors).toEqual([])
    expect(existsSync(join(source, 'partial.txt'))).toBe(false)
  })

  it('refuses to remove a path outside the Helios worktree root', async () => {
    const target = { sourcePath: repo, path: join(root, 'outside'), isolated: true } as RepositoryTarget
    await expect(removeRepositoryTargets([target])).rejects.toThrow(/outside Helios worktrees/)
  })

  it('uses the requirement id and preserves an existing delivery branch', async () => {
    const first = await createRepositoryTarget(repo, 'run-requirement', 0, true, undefined, 'er-123456')
    const second = await createRepositoryTarget(repo, 'run-requirement', 1, true, undefined, 'er-123456')
    expect(first.deliveryBranch).toBe('helios-er-123456')
    expect(second.deliveryBranch).toBe('helios-er-123456-2')
    await removeRepositoryTargets([first, second])
  })

  it('applies worktree changes back to a clean source repository', async () => {
    const target = await createRepositoryTarget(repo, 'run-2', 0, true)
    writeFileSync(join(target.path, 'app.txt'), 'v2\n')
    writeFileSync(join(target.path, 'new.txt'), 'added\n')

    const first = await checkpointDelivery(target, 'develop')
    writeFileSync(join(target.path, 'new.txt'), 'refined\n')
    const second = await checkpointDelivery(target, 'refine')
    // The delivery branch keeps one commit directly on the baseline instead of
    // stacking a second Helios commit in front of the source history.
    expect(git(repo, ['rev-parse', `${second}^`]).trim()).toBe(target.baseHead)
    expect(git(repo, ['rev-list', '--count', `${target.baseHead}..${second}`]).trim()).toBe('1')
    expect(second).not.toBe(first)
    expect(git(repo, ['show', '-s', '--format=%an <%ae>|%cn <%ce>', second]).trim())
      .toBe('Repo User <repo@example.com>|Repo User <repo@example.com>')
    await applyRepositoryTargets([target])

    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v2\n')
    expect(readFileSync(join(repo, 'new.txt'), 'utf8')).toBe('refined\n')
    expect(git(repo, ['status', '--porcelain']).trim()).toBe('')
    expect(git(repo, ['rev-parse', 'HEAD']).trim()).toBe(second)
    await removeRepositoryTargets([target])
    expect(git(repo, ['rev-parse', `refs/heads/${target.deliveryBranch}`]).trim()).toBe(second)
  })

  it('recovers only a host commit matching the persisted pre-write intent', async () => {
    const target = await createRepositoryTarget(repo, 'recover', 0, true)
    writeFileSync(join(target.path, 'app.txt'), 'delivery\n')
    let intent = structuredClone(target)
    const head = await checkpointDelivery(target, 'checkpoint', () => { intent = structuredClone(target) })
    expect(intent.deliveryHead).toBe(target.baseHead)
    expect(intent.pendingDeliveryHead).toBe(head)
    expect(await checkpointDelivery(intent, 'resume')).toBe(head)
    git(target.path, ['commit', '--allow-empty', '-m', 'unexpected'])
    await expect(checkpointDelivery(intent, 'retry')).rejects.toThrow(/new commits/)
  })

  it('rejects an untracked sensitive file before staging it', async () => {
    const target = await createRepositoryTarget(repo, 'secret', 0, true)
    writeFileSync(join(target.path, '.env'), 'TOKEN=test\n')
    await expect(checkpointDelivery(target, 'develop')).rejects.toThrow(/敏感文件/)
    expect(git(target.path, ['diff', '--cached', '--name-only'])).toBe('')
    expect(git(target.path, ['rev-parse', 'HEAD']).trim()).toBe(target.baseHead)
  })

  it('allows committing an environment template', async () => {
    const target = await createRepositoryTarget(repo, 'template', 0, true)
    writeFileSync(join(target.path, '.env.example'), 'TOKEN=\n')
    await expect(checkpointDelivery(target, 'template')).resolves.toBeTruthy()
  })

  it('removes the delivery commit when the worktree returns to the baseline', async () => {
    const target = await createRepositoryTarget(repo, 'reverted', 0, true)
    writeFileSync(join(target.path, 'app.txt'), 'v2\n')
    await checkpointDelivery(target, 'develop')
    expect(target.deliveryHead).not.toBe(target.baseHead)
    writeFileSync(join(target.path, 'app.txt'), 'v1\n')
    const reverted = await checkpointDelivery(target, 'revert development')
    expect(reverted).toBe(target.baseHead)
    expect(git(target.path, ['rev-parse', 'HEAD']).trim()).toBe(target.baseHead)
    expect(git(target.path, ['status', '--porcelain']).trim()).toBe('')
  })

  it('refuses to apply a legacy delivery that contains a sensitive file', async () => {
    const target = await createRepositoryTarget(repo, 'legacy-secret', 0, true)
    target.checkpointed = false
    writeFileSync(join(target.path, '.env'), 'TOKEN=test\n')
    await expect(applyRepositoryTargets([target])).rejects.toThrow(/敏感文件/)
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('v1\n')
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

describe('conflict verification', () => {
  it('reports markers before staging and accepts a resolved file', async () => {
    writeFileSync(join(repo, 'app.txt'), 'ours\n<<<<<<< HEAD\ntheirs\n=======\nours\n>>>>>>> other\n')
    expect(await scanConflictMarkers(repo, ['app.txt'])).toEqual(['app.txt'])
    const fingerprints = await captureConflictFingerprints(repo, ['app.txt'])
    expect(fingerprints['app.txt']).toBeTruthy()
    const unchanged = await verifyConflictResolution(repo, { conflicts: ['app.txt'], fingerprints })
    expect(unchanged.ok).toBe(false)
    expect(unchanged.unresolved).toEqual(['app.txt'])

    writeFileSync(join(repo, 'app.txt'), 'resolved\n')
    expect(await scanConflictMarkers(repo, ['app.txt'])).toEqual([])
    expect((await verifyConflictResolution(repo, { conflicts: ['app.txt'], fingerprints })).ok).toBe(true)
  })

  it('treats a deleted conflict file as resolved', async () => {
    const fingerprints = await captureConflictFingerprints(repo, ['gone.txt'])
    expect(fingerprints).toEqual({})
    expect((await verifyConflictResolution(repo, { conflicts: ['gone.txt'], fingerprints })).ok).toBe(true)
  })

  it('requires binary conflict files to change', async () => {
    writeFileSync(join(repo, 'image.bin'), Buffer.from([0, 1, 2, 3]))
    const fingerprints = await captureConflictFingerprints(repo, ['image.bin'])
    expect(fingerprints['image.bin']).toBeTruthy()

    const unchanged = await verifyConflictResolution(repo, { conflicts: ['image.bin'], fingerprints })
    expect(unchanged.ok).toBe(false)
    expect(unchanged.unresolved).toEqual(['image.bin'])

    writeFileSync(join(repo, 'image.bin'), Buffer.from([9, 9]))
    expect((await verifyConflictResolution(repo, { conflicts: ['image.bin'], fingerprints })).ok).toBe(true)
  })

  it.skipIf(process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0))('treats an unreadable conflict file as unresolved', async () => {
    const locked = join(repo, 'locked.txt')
    writeFileSync(locked, 'ours\n')
    chmodSync(locked, 0o000)
    try {
      const result = await verifyConflictResolution(repo, { conflicts: ['locked.txt'] })
      // Only ENOENT means "deleted by the resolution"; a permission error must
      // never be mistaken for a resolved conflict.
      expect(result.ok).toBe(false)
      expect(result.unresolved).toEqual(['locked.txt'])
      expect(result.output).toMatch(/could not be read/)
      expect(await scanConflictMarkers(repo, ['locked.txt'])).toEqual(['locked.txt'])
    } finally {
      chmodSync(locked, 0o644)
    }
  })

  it('accepts keeping one side of a binary conflict once the fix staged it', async () => {
    // Build a real add/add-style binary conflict: both sides rewrite image.bin.
    git(repo, ['checkout', '-q', '-b', 'side'])
    writeFileSync(join(repo, 'image.bin'), Buffer.from([0, 1, 2, 3]))
    git(repo, ['add', 'image.bin'])
    git(repo, ['commit', '-m', 'side image'])
    git(repo, ['checkout', '-q', '-'])
    writeFileSync(join(repo, 'image.bin'), Buffer.from([0, 9, 9]))
    git(repo, ['add', 'image.bin'])
    git(repo, ['commit', '-m', 'main image'])
    try {
      git(repo, ['merge', 'side'])
    } catch {
      // The merge is expected to stop on the binary conflict.
    }
    expect(await captureUnmergedFiles(repo)).toEqual(['image.bin'])
    const fingerprints = await captureConflictFingerprints(repo, ['image.bin'])
    expect(fingerprints['image.bin']).toBeTruthy()

    // Untouched bytes while the path is still unmerged stay unresolved.
    expect((await verifyConflictResolution(repo, { conflicts: ['image.bin'], fingerprints, unmerged: ['image.bin'] })).ok).toBe(false)

    // "Keep ours" leaves the bytes unchanged, but staging removes the unmerged
    // entry: that explicit resolution must be accepted instead of being a dead end.
    git(repo, ['checkout', '--ours', '--', 'image.bin'])
    git(repo, ['add', 'image.bin'])
    expect(await captureUnmergedFiles(repo)).toEqual([])
    expect((await verifyConflictResolution(repo, { conflicts: ['image.bin'], fingerprints })).ok).toBe(false)
    expect((await verifyConflictResolution(repo, { conflicts: ['image.bin'], fingerprints, unmerged: ['image.bin'] })).ok).toBe(true)
  })

  it('detects markers in files too large to read by asking Git', async () => {
    const body = Array.from({ length: 2100 }, () => 'x'.repeat(1024)).join('\n')
    writeFileSync(join(repo, 'big.txt'), `${body}\n<<<<<<< HEAD\ntheirs\n>>>>>>> other\n`)
    git(repo, ['add', 'big.txt'])
    git(repo, ['commit', '-m', 'big'])
    expect(await scanConflictMarkers(repo, ['big.txt'])).toEqual(['big.txt'])

    writeFileSync(join(repo, 'big.txt'), 'clean\n')
    expect(await scanConflictMarkers(repo, ['big.txt'])).toEqual([])
  })
})

describe('conflict fail-closed limits', () => {
  it('rejects a conflict set larger than the verifiable limit', () => {
    const paths = Array.from({ length: MAX_CONFLICT_FILES + 1 }, (_, index) => `file-${index}.txt`)
    expect(conflictLimitError(paths.slice(0, MAX_CONFLICT_FILES))).toBeUndefined()
    expect(conflictLimitError(paths)).toMatch(/超过可校验上限/)
  })

  it('keeps an oversized binary conflict unresolved without explicit staging', async () => {
    writeFileSync(join(repo, 'huge.bin'), Buffer.alloc(2 * 1024 * 1024 + 1, 0x61))
    expect(await captureConflictFingerprints(repo, ['huge.bin'])).toEqual({})
    const verification = await verifyConflictResolution(repo, { conflicts: ['huge.bin'], fingerprints: {}, unmerged: [] })
    expect(verification.ok).toBe(false)
    expect(verification.unresolved).toEqual(['huge.bin'])
  })

  it('keeps a non-regular conflict path unresolved', async () => {
    mkdirSync(join(repo, 'conflict-dir'))
    const verification = await verifyConflictResolution(repo, { conflicts: ['conflict-dir'], fingerprints: {}, unmerged: [] })
    expect(verification.ok).toBe(false)
    expect(verification.unresolved).toEqual(['conflict-dir'])
  })
})


describe('source branch selection and checkpoint rebase helpers', () => {
  it('lists available branches and omits branches checked out in worktrees', async () => {
    const target = await createRepositoryTarget(repo, 'branches', 0, true)
    try {
      const baseBranch = git(repo, ['branch', '--show-current']).trim()
      git(repo, ['branch', 'feature'])
      git(repo, ['branch', 'helios/queue/internal'])
      const branches = await listSourceBranches(repo)
      expect(branches).toEqual(expect.arrayContaining([baseBranch, 'feature']))
      expect(branches).not.toContain(target.deliveryBranch)
      expect(branches).not.toContain('helios/queue/internal')
      target.sourceBranches = []
      await refreshSourceBranches(target)
      expect(target.sourceBranches).toEqual(expect.arrayContaining([baseBranch, 'feature']))
      const legacy: RepositoryTarget = { sourcePath: repo, path: repo, isolated: false, sourceBranches: ['unchanged'] }
      await refreshSourceBranches(legacy)
      expect(legacy.sourceBranches).toEqual(['unchanged'])
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('switches cleanly and rejects bad, missing, unavailable or dirty targets', async () => {
    const target = await createRepositoryTarget(repo, 'switch', 0, true)
    try {
      const baseBranch = git(repo, ['branch', '--show-current']).trim()
      git(repo, ['branch', 'feature'])
      await expect(switchSourceBranch(target, 'bad branch')).rejects.toThrow(/Invalid branch name/)
      await expect(switchSourceBranch(target, 'missing')).rejects.toThrow(/does not exist/)
      await expect(switchSourceBranch(target, target.deliveryBranch!)).rejects.toThrow(/not available for checkout/)
      const head = await switchSourceBranch(target, 'feature')
      expect(head).toBe(git(repo, ['rev-parse', 'HEAD']).trim())
      expect(target.sourceBranch).toBe('refs/heads/feature')
      expect(target.sourceBranches).toEqual(expect.arrayContaining([baseBranch, 'feature']))
      writeFileSync(join(repo, 'app.txt'), 'dirty\n')
      await expect(switchSourceBranch(target, baseBranch)).rejects.toThrow(/uncommitted changes/)
      git(repo, ['restore', 'app.txt'])
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('compares empty, changed and unreadable delivery patches', async () => {
    const target = await createRepositoryTarget(repo, 'patches', 0, true)
    try {
      const base = target.baseHead!
      await expect(sameDeliveryPatch(target.path, { base, head: base }, { base, head: base })).resolves.toBe(true)
      const before = git(repo, ['rev-parse', 'HEAD']).trim()
      writeFileSync(join(target.path, 'app.txt'), 'delivered\n')
      await checkpointDelivery(target, 'delivery')
      const head = target.deliveryHead!
      await expect(sameDeliveryPatch(target.path, { base: before, head }, { base: before, head })).resolves.toBe(true)
      await expect(sameDeliveryPatch(target.path, { base: before, head: before }, { base: before, head })).resolves.toBe(false)
      await expect(sameDeliveryPatch(target.path, { base: 'missing', head }, { base: before, head })).rejects.toThrow(/Unable to compare/)
    } finally {
      await removeRepositoryTargets([target])
    }
  })

  it('fails a checkpoint rebase safely when the worktree is dirty or the target is invalid', async () => {
    const target = await createRepositoryTarget(repo, 'rebase-fail', 0, true)
    try {
      writeFileSync(join(target.path, 'app.txt'), 'delivered\n')
      await checkpointDelivery(target, 'delivery')
      writeFileSync(join(target.path, 'dirty.txt'), 'dirty\n')
      const dirty = await rebaseRepositoryTarget(target, {
        targetHead: target.baseHead!,
        branch: target.deliveryBranch!,
        message: 'delivery',
      })
      expect(dirty.status).toBe('failed')
      expect(dirty.message).toMatch(/uncommitted changes/)
      expect(git(target.path, ['status', '--porcelain'])).toContain('dirty.txt')
      git(target.path, ['clean', '-fd'])
      const invalid = await rebaseRepositoryTarget(target, {
        targetHead: 'refs/heads/missing',
        branch: target.deliveryBranch!,
        message: 'delivery',
      })
      expect(invalid.status).toBe('failed')
      expect(invalid.message).toMatch(/git rebase failed/)
      expect(git(target.path, ['rev-parse', 'HEAD']).trim()).toBe(target.deliveryHead)
    } finally {
      await removeRepositoryTargets([target])
    }
  })
})
