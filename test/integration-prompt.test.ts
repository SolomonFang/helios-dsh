import { describe, expect, it } from 'vitest'
import { buildConflictFixPrompt } from '../src/integration.js'
import { makeRun } from './helpers.js'

describe('conflict-fix prompt', () => {
  const target = { sourcePath: '/repo', path: '/worktree', isolated: true }
  const state = { conflicts: [{ path: 'src/a.ts', sourcePath: '/repo' }] } as never

  it('carries the host-fetched external facts', () => {
    const run = makeRun({
      externalContext: { command: 'rdc detail', status: 'ok', reason: '', text: '缺陷 er-1001：城市显示错误', fetchedAt: new Date().toISOString() },
    })
    const prompt = buildConflictFixPrompt(run, target, state)
    expect(prompt).toContain('外部系统事实')
    expect(prompt).toContain('缺陷 er-1001：城市显示错误')
  })

  it('stays unchanged when no facts were fetched', () => {
    const prompt = buildConflictFixPrompt(makeRun(), target, state)
    expect(prompt).not.toContain('外部系统事实')
    expect(prompt).toContain('冲突文件')
  })

  it('labels empty facts and missing conflict paths without inventing a git excerpt', () => {
    const run = makeRun({
      externalContext: { command: 'rdc detail', status: 'ok', reason: '', text: '', fetchedAt: new Date().toISOString() },
    })
    const prompt = buildConflictFixPrompt(run, target, { conflicts: [] } as never)
    expect(prompt).toContain('外部系统事实')
    expect(prompt).toContain('（无内容）')
    expect(prompt).toContain('未报告具体冲突路径')
    expect(prompt).not.toContain('最近一次 Git 输出')
  })

  it('bounds the latest git output while keeping its beginning', () => {
    const rawOutput = 'x'.repeat(7000)
    const prompt = buildConflictFixPrompt(makeRun(), target, {
      conflicts: [{ path: 'src/a.ts', sourcePath: '/repo' }],
      rawOutput,
    } as never)
    const clipped = rawOutput.slice(0, 6000 - '\n... [truncated]'.length) + '\n... [truncated]'
    expect(prompt).toContain('冲突文件:\n- src/a.ts')
    expect(prompt).toContain('最近一次 Git 输出:\n' + clipped)
    expect(prompt).not.toContain(rawOutput)
  })

  it('uses resolved instructions and English context, including lookup failures', () => {
    const run = makeRun({
      role: 'fullstack',
      externalContext: { command: 'rdc detail', status: 'failed', reason: 'remote unavailable', text: 'stale facts', fetchedAt: new Date().toISOString() },
    })
    const prompt = buildConflictFixPrompt(run, target, state, 'CUSTOM CONFLICT RULE', 'en')
    expect(prompt).toContain('CUSTOM CONFLICT RULE')
    expect(prompt).toContain('Working directory (Worktree)')
    expect(prompt).toContain('Conflict files')
    expect(prompt).toContain('Lookup failed: remote unavailable')
    expect(prompt).not.toContain('原始任务')
  })
})
