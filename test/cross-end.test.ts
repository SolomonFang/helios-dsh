import { describe, expect, it } from 'vitest'
import { crossEndSignal, guessPlatform } from '../src/cross-end.js'
import { stageOutputSchema } from '../src/domain.js'
import { aggregateRepositoryOutputs } from '../src/aggregate.js'
import { validateEvidence } from '../src/runner.js'
import { makeRun } from './helpers.js'

describe('cross-platform signal', () => {
  it('detects a two-platform discrepancy', () => {
    const signal = crossEndSignal('修复bug：er-210869 APP正常，中控不正常')
    expect(signal.labels).toEqual(['app', 'pc'])
    expect(signal.required).toBe(true)
  })

  it('recognises pc and web spellings with or without a space', () => {
    expect(crossEndSignal('PC 端显示不对，APP 正常').labels).toEqual(['app', 'pc'])
    expect(crossEndSignal('Web 主站与移动端不一致').labels).toEqual(['app', 'pc'])
  })

  it('detects a divergence phrase even with one platform named', () => {
    expect(crossEndSignal('中控与后端返回不一致').required).toBe(true)
    expect(crossEndSignal('这个接口比 APP 少了一个字段').required).toBe(true)
  })

  it('ignores an ordinary single-repository task', () => {
    expect(crossEndSignal('修复 er-210869 城市显示错误').required).toBe(false)
    expect(crossEndSignal('').required).toBe(false)
  })

  it('collects API paths and file references as comparison anchors', () => {
    const signal = crossEndSignal('中控少掉了接口 /location-service/api/vendor/aliases/{vendorType}/{code}，参考 src/containers/location/drop-down.js:834')
    expect(signal.anchors).toContain('/location-service/api/vendor/aliases/{vendorType}/{code}')
    expect(signal.anchors).toContain('src/containers/location/drop-down.js:834')
  })

  it('guesses a platform from the repository name', () => {
    expect(guessPlatform('huilianyi-app-online')).toBe('app')
    expect(guessPlatform('huilianyi-refactoring-v2')).toBeUndefined()
    expect(guessPlatform('expense-bff')).toBe('bff')
  })
})

describe('cross-platform completion gate', () => {
  const output = (overrides: Record<string, unknown> = {}) => stageOutputSchema.parse({
    outcome: 'completed',
    summary: 'done',
    artifact: '# done',
    acceptanceCriteria: [{ id: 'AC-001', text: '城市显示为「中国」', status: 'pending' }],
    repositoryPaths: ['/repo/pc'],
    ...overrides,
  })

  const run = makeRun({ task: '修复bug：er-210869 APP正常，中控不正常' })

  it('rejects completed when only the primary repository was inspected', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output())).toThrow(/cross-platform discrepancy/)
  })

  it('accepts completed when the counterpart is included', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({ repositoryPaths: ['/repo/pc', '/repo/app'] }))).not.toThrow()
  })

  it('accepts a verifiable exclusion reason', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryExclusions: [{ path: '/repo/app', reason: 'APP 消费同一 showValue，缺陷仅涉及 PC 展示层拼接' }],
    }))).not.toThrow()
  })

  it('accepts a verifiable exclusion after repository output aggregation', () => {
    const excluded = output({
      repositoryExclusions: [{ path: '/repo/app', reason: 'APP 消费同一 showValue，缺陷仅涉及 PC 展示层拼接' }],
    })
    const aggregated = aggregateRepositoryOutputs([{
      sourcePath: '/repo/pc', path: '/repo/pc', isolated: false, status: 'completed', output: excluded,
      startedAt: '2026-12-01T00:00:00.000Z',
    }]).output
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', aggregated)).not.toThrow()
  })

  it('rejects a generic exclusion reason', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryExclusions: [{ path: '/repo/app', reason: '不相关' }],
    }))).toThrow(/cross-platform discrepancy/)
  })

  it('does not gate needs_clarification or single-platform tasks', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({ outcome: 'needs_clarification' }))).not.toThrow()
    const single = makeRun({ task: '修复 er-210869 城市显示错误' })
    expect(() => validateEvidence(single, 'requirements', 'helios-requirements', output())).not.toThrow()
  })
})
