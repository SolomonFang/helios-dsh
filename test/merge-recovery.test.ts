import { createLegacyTarget } from './legacy-target.js'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runSnapshotSchema, type IntegrationResumePoint, type RepositoryTarget } from '../src/domain.js'
import { abortRun, mergeRun, rebaseRun, reconcileInterruptedIntegration } from '../src/integration.js'
import { applyPreparedTarget, prepareRepositoryApply } from '../src/isolation.js'
import { makeRun } from './helpers.js'

const originalHome = process.env.DSH_HOME
let root: string
let repo: string
let target: RepositoryTarget
const deps = { persist() {} }

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'helios-recovery-'))
  repo = join(root, 'repo')
  process.env.DSH_HOME = join(root, 'home')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo })
  git('init', '-q')
  writeFileSync(join(repo, 'tracked'), 'original\n')
  git('add', 'tracked')
  git('-c', 'user.name=Test', '-c', 'user.email=t@example.com', 'commit', '-qm', 'initial')
  target = await createLegacyTarget(repo, 'run', 0, true)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
})

function completed() {
  return makeRun({ status: 'completed', deliveryState: 'pending', repositoryTargets: [target] })
}

it('retries after unjournaled prepare and safely cancels a started but unapplied patch', async () => {
  writeFileSync(join(target.path, 'tracked'), 'delivery\n')
  const orphan = await prepareRepositoryApply(target)
  const plan = await prepareRepositoryApply(target)
  expect(plan.patchPath).not.toBe(orphan.patchPath)
  const run = completed()
  run.integration = { action: 'merge', status: 'failed', attempt: 1, conflicts: [], fixAttempts: [], resumePoints: [{
    sourcePath: repo, worktree: target.path, action: 'merge', sourceStatus: '', copiedFiles: [], patchState: 'started', patchPath: plan.patchPath, recordedAt: new Date().toISOString(),
  }] }
  await abortRun(run, deps)
  expect(run.integration?.rollback?.complete).toBe(true)
  expect(readFileSync(join(repo, 'tracked'), 'utf8')).toBe('original\n')
  await mergeRun(run, deps)
  expect(run.deliveryState).toBe('applied')
  expect(existsSync(orphan.patchPath)).toBe(false)
})

it('preserves a failed reverse patch for a later abort', async () => {
  writeFileSync(join(target.path, 'tracked'), 'delivery\n')
  const plan = await prepareRepositoryApply(target)
  await applyPreparedTarget(plan)
  const run = completed()
  run.integration = { action: 'merge', status: 'failed', attempt: 1, conflicts: [], fixAttempts: [], resumePoints: [{
    sourcePath: repo, worktree: target.path, action: 'merge', sourceStatus: '', copiedFiles: [], patchState: 'applied', patchPath: plan.patchPath, recordedAt: new Date().toISOString(),
  }] }
  writeFileSync(join(repo, 'tracked'), 'user edit\n')
  await abortRun(run, deps)
  expect(run.integration?.rollback?.complete).toBe(false)
  expect(existsSync(plan.patchPath)).toBe(true)
  expect(readFileSync(join(repo, 'tracked'), 'utf8')).toBe('user edit\n')
  writeFileSync(join(repo, 'tracked'), 'delivery\n')
  await abortRun(run, deps)
  expect(run.integration?.rollback?.complete).toBe(true)
  expect(readFileSync(join(repo, 'tracked'), 'utf8')).toBe('original\n')
})

it('merges non-UTF-8 text without changing its bytes', async () => {
  const delivered = Buffer.from([0x6f, 0x0a, 0xc4, 0xe3, 0xba, 0xc3, 0x0a])
  writeFileSync(join(target.path, 'tracked'), delivered)
  const run = completed()
  await mergeRun(run, deps)
  expect(run.deliveryState).toBe('applied')
  expect(readFileSync(join(repo, 'tracked'))).toEqual(delivered)
})

it('recovers a crash mid-copy beyond 200 entries, preserving later user edits and allowing a second abort', async () => {
  for (let i = 0; i < 204; i++) writeFileSync(join(target.path, `f-${String(i).padStart(3, '0')}`), 'delivery')
  writeFileSync(join(target.path, 'tracked'), 'delivered\n')
  const plan = await prepareRepositoryApply(target)
  const point: IntegrationResumePoint = { action: 'merge', sourcePath: repo, worktree: target.path, patchPath: plan.patchPath, patchState: 'prepared', sourceStatus: '', copiedFiles: [], recordedAt: new Date().toISOString() }
  await expect(applyPreparedTarget(plan, phase => {
    if (phase !== 'copy') point.patchState = phase
    else point.copyIntents = structuredClone(plan.copyIntents)
    if (point.copyIntents?.length === 203) throw new Error('simulated host stop')
  })).rejects.toThrow('simulated host stop')
  const run = completed()
  run.integration = { action: 'merge', status: 'merging', attempt: 1, conflicts: [], fixAttempts: [], resumePoints: [point] }
  const resumed = runSnapshotSchema.parse(JSON.parse(JSON.stringify(run)))
  reconcileInterruptedIntegration(resumed, false)
  await expect(mergeRun(resumed, deps)).rejects.toThrow(/interrupted merge/)
  await expect(rebaseRun(resumed, deps)).rejects.toThrow(/interrupted merge/)
  const last = join(repo, 'f-201')
  writeFileSync(last, 'user edit')
  await abortRun(resumed, deps)
  expect(resumed.integration?.rollback?.complete).toBe(false)
  expect(readFileSync(last, 'utf8')).toBe('user edit')
  expect(existsSync(join(repo, 'f-200'))).toBe(false)
  expect(existsSync(plan.patchPath)).toBe(true)
  expect(readFileSync(join(repo, 'tracked'), 'utf8')).toBe('original\n')
  writeFileSync(last, 'delivery')
  await abortRun(resumed, deps)
  expect(resumed.integration?.rollback?.complete).toBe(true)
  expect(existsSync(last)).toBe(false)
  expect(existsSync(plan.patchPath)).toBe(false)
})
