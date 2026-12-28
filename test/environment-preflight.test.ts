import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadResolvedConfig } from '../src/config.js'
import { environmentConfigSchema, type ResolvedConfig, type RunSnapshot } from '../src/domain.js'
import { runEnvironmentPreflight } from '../src/policy/environment-preflight.js'
import { makeRun } from './helpers.js'

let root = ''
let home = ''
let workspace = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-env-preflight-'))
  home = join(root, 'home')
  workspace = join(root, 'workspace')
  mkdirSync(home, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  process.env.DSH_HOME = home
})

afterEach(() => {
  delete process.env.DSH_HOME
  rmSync(root, { recursive: true, force: true })
})

function context(run: RunSnapshot, stageId = 'development', environment = environmentConfigSchema.parse({})) {
  const base = loadResolvedConfig(workspace)
  return {
    run,
    stageId,
    config: { ...base, environment } as ResolvedConfig,
    language: 'zh' as const,
  }
}

function targetRun(): RunSnapshot {
  const run = makeRun()
  run.repositoryTargets = [{
    sourcePath: workspace, path: workspace, isolated: false, checkpointed: false,
  }]
  run.preflight = {
    workspace,
    stages: [],
    repositoryCount: 1,
    repositoryScanComplete: true,
    hasGitBaseline: true,
    warnings: [],
    checkedAt: run.createdAt,
  }
  return run
}

const environment = (checks: Array<{ name: string; command: string[]; timeoutMs?: number }>, onFailure: 'warn' | 'block' = 'block') =>
  environmentConfigSchema.parse({ onFailure, checks })

describe('environment preflight', () => {
  it('runs argv checks in the prepared repository target and succeeds silently', async () => {
    const command = [process.execPath, '-e', "require('node:fs').writeFileSync('preflight-marker','ok')"]
    await runEnvironmentPreflight(context(targetRun(), 'development', environment([{ name: 'marker', command }])))
    expect(existsSync(join(workspace, 'preflight-marker'))).toBe(true)
  })

  it('blocks before a child agent would start and includes the failing command and resume hint', async () => {
    const command = [process.execPath, '-e', 'process.exit(3)']
    const run = targetRun()
    const message = await runEnvironmentPreflight(context(run, 'testing', environment([{ name: 'missing-submodule', command }])))
      .then(() => '', (error: Error) => error.message)
    expect(message).toContain('环境预检失败（testing）')
    expect(message).toContain('missing-submodule')
    expect(message).toContain(`/helios resume --run ${run.id}`)
    expect(run.preflight?.warnings).toEqual([])
  })

  it('records a warning instead of throwing when onFailure=warn', async () => {
    const command = [process.execPath, '-e', 'process.exit(3)']
    const run = targetRun()
    await runEnvironmentPreflight(context(run, 'development', environment([{ name: 'toolchain', command }], 'warn')))
    expect(run.preflight?.warnings.join('\n')).toContain('toolchain')
  })

  it('does not run for read-only stages or when no checks are configured', async () => {
    const command = [process.execPath, '-e', "require('node:fs').writeFileSync('should-not-run','x')"]
    await runEnvironmentPreflight(context(targetRun(), 'design', environment([{ name: 'marker', command }])))
    await runEnvironmentPreflight(context(targetRun(), 'development', environmentConfigSchema.parse({ enabled: false, checks: [{ name: 'marker', command }] })))
    expect(existsSync(join(workspace, 'should-not-run'))).toBe(false)
  })
})
