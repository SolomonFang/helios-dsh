import { describe, expect, it } from 'vitest'
import { buildConflictFixPrompt } from '../src/integration.js'
import { makeRun } from './helpers.js'

describe('conflict-fix prompt', () => {
  const target = { sourcePath: '/repo', path: '/worktree', isolated: true }
  const state = { conflicts: [{ path: 'src/a.ts', sourcePath: '/repo' }] } as never

  it('carries the host-fetched external facts', () => {
    const run = makeRun({
      externalContext: { command: 'rdc detail', status: 'ok', reason: '', text: '缺陷 er-210869：城市显示错误', fetchedAt: new Date().toISOString() },
    })
    const prompt = buildConflictFixPrompt(run, target, state)
    expect(prompt).toContain('外部系统事实')
    expect(prompt).toContain('缺陷 er-210869：城市显示错误')
  })

  it('stays unchanged when no facts were fetched', () => {
    const prompt = buildConflictFixPrompt(makeRun(), target, state)
    expect(prompt).not.toContain('外部系统事实')
    expect(prompt).toContain('冲突文件')
  })
})
