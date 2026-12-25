import { describe, expect, it } from 'vitest'
import { crossEndSignal, guessPlatform, runCrossEndSignal } from '../src/cross-end.js'
import { stageOutputSchema } from '../src/domain.js'
import { aggregateRepositoryOutputs } from '../src/aggregate.js'
import { changeRepositoryPaths } from '../src/evidence.js'
import { validateEvidence } from '../src/runner.js'
import { makeRun } from './helpers.js'

describe('cross-platform signal', () => {
  it('detects a two-platform discrepancy', () => {
    const signal = crossEndSignal('修复bug：er-1001 APP正常，中控不正常')
    expect(signal.labels).toEqual(['app', 'pc'])
    expect(signal.required).toBe(true)
  })

  it('recognises pc and web spellings with or without a space', () => {
    expect(crossEndSignal('PC 端显示不对，APP 正常').labels).toEqual(['app', 'pc'])
    expect(crossEndSignal('Web 主站与移动端不一致').labels).toEqual(['app', 'pc'])
  })

  it('distinguishes an explicit platform comparison from an ordinary value mismatch', () => {
    expect(crossEndSignal('中控与后端返回不一致').required).toBe(false)
    expect(crossEndSignal('当前规则计算的抵扣属性与保存时抵扣属性不一致').required).toBe(false)
    expect(crossEndSignal('这个接口比 APP 少了一个字段').required).toBe(true)
  })

  it('ignores an ordinary single-repository task', () => {
    expect(crossEndSignal('修复 er-1001 城市显示错误').required).toBe(false)
    expect(crossEndSignal('').required).toBe(false)
  })

  it('requires named frontend platforms before a frontend run needs a counterpart', () => {
    const single = makeRun({ role: 'frontend', task: '中控当前规则计算值与保存值不同步，按 Mock 展示' })
    expect(runCrossEndSignal(single).required).toBe(false)
    expect(crossEndSignal('前端无需跨端对照，只按 Mock 展示').required).toBe(false)
    const multiple = makeRun({ role: 'frontend', task: 'Web 主站与移动端展示不同步' })
    expect(runCrossEndSignal(multiple).required).toBe(true)
    expect(runCrossEndSignal({ ...single, role: 'fullstack' }).required).toBe(true)
  })

  it('collects API paths and file references as comparison anchors', () => {
    const signal = crossEndSignal('中控少掉了接口 /example-service/api/demo/aliases/{vendorType}/{code}，参考 src/containers/example/drop-down.js:100')
    expect(signal.anchors).toContain('/example-service/api/demo/aliases/{vendorType}/{code}')
    expect(signal.anchors).toContain('src/containers/example/drop-down.js:100')
  })

  it('guesses a platform from the repository name', () => {
    expect(guessPlatform('example-app-online')).toBe('app')
    expect(guessPlatform('example-refactoring-v2')).toBeUndefined()
    expect(guessPlatform('example-bff')).toBe('bff')
  })
})

describe('cross-platform completion gate', () => {
  const output = (overrides: Record<string, unknown> = {}) => {
    const repositoryPaths = (overrides.repositoryPaths as string[] | undefined) ?? ['/repo/pc']
    const repositoryExclusions = (overrides.repositoryExclusions as Array<{ path: string }> | undefined) ?? []
    const repositoryRoles = overrides.repositoryRoles ?? [
      ...repositoryPaths.map(path => ({ path, role: 'change' })),
      ...repositoryExclusions.map(entry => ({ path: entry.path, role: 'baseline' })),
    ]
    return stageOutputSchema.parse({
      outcome: 'completed',
      summary: 'done',
      artifact: '# done',
      acceptanceCriteria: [{ id: 'AC-001', text: '城市显示为「中国」', status: 'pending' }],
      repositoryPaths,
      repositoryRoles,
      ...overrides,
    })
  }

  const comparison = (path: string, reference = '/repo/app/src/service/invoice/index.js:145', detail = 'APP and PC read the same showValue but render the label differently.') => ({
    path,
    reference,
    detail,
  })

  const run = makeRun({ task: '修复bug：er-1001 APP正常，中控不正常' })

  it('rejects completed when only the primary repository was inspected', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output())).toThrow(/cross-platform discrepancy/)
  })

  it('accepts completed when the counterpart is included and compared', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryPaths: ['/repo/pc', '/repo/app'],
      repositoryComparisons: [comparison('/repo/app')],
    }))).not.toThrow()
  })

  it('accepts a baseline exclusion with a concrete comparison', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryExclusions: [{ path: '/repo/app', reason: 'APP 消费同一 showValue，缺陷仅涉及 PC 展示层拼接' }],
      repositoryComparisons: [comparison('/repo/app')],
    }))).not.toThrow()
  })

  it('accepts a baseline exclusion with a comparison after aggregation', () => {
    const excluded = output({
      repositoryExclusions: [{ path: '/repo/app', reason: 'APP 消费同一 showValue，缺陷仅涉及 PC 展示层拼接' }],
      repositoryComparisons: [comparison('/repo/app')],
    })
    const aggregated = aggregateRepositoryOutputs([{
      sourcePath: '/repo/pc', path: '/repo/pc', isolated: false, status: 'completed', output: excluded,
      startedAt: '2026-12-01T00:00:00.000Z',
    }]).output
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', aggregated)).not.toThrow()
  })

  it('rejects a repository that is both a change target and an exclusion', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryPaths: ['/repo/pc', '/repo/app'],
      repositoryExclusions: [{ path: '/repo/app', reason: 'APP 只作为对端基线，本次不产生改动' }],
    }))).toThrow(/both a change target and an exclusion/)
  })

  it('normalizes trailing separators when detecting overlapping repository fields', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryPaths: ['/repo/pc/'],
      repositoryExclusions: [{ path: '/repo/pc', reason: 'PC 只作为对端基线，本次不产生改动' }],
    }))).toThrow(/both a change target and an exclusion/)
  })

  it('rejects overlapping repository fields on a non-requirements stage', () => {
    expect(() => validateEvidence(run, 'design', 'helios-design', output({
      repositoryPaths: ['/repo/pc'],
      repositoryExclusions: [{ path: '/repo/pc', reason: 'PC 只作为对端基线，本次不产生改动' }],
    }))).toThrow(/both a change target and an exclusion/)
  })

  it('requires repositoryRoles when repositories are selected', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryPaths: ['/repo/pc', '/repo/app'],
      repositoryRoles: [],
    }))).toThrow(/repositoryRoles/)
  })

  it('rejects a baseline role that is still a change target', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryPaths: ['/repo/pc'],
      repositoryRoles: [{ path: '/repo/pc', role: 'baseline' }],
    }))).toThrow(/only change may be a change target|未出现在 repositoryExclusions/)
  })

  it('rejects repositoryRoles that are not reflected in the path fields', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryPaths: [],
      repositoryRoles: [{ path: '/repo/pc', role: 'change' }],
    }))).toThrow(/repositoryPaths/)
  })

  it('rejects a change role missing from repositoryPaths', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryPaths: ['/repo/pc'],
      repositoryRoles: [
        { path: '/repo/pc', role: 'change' },
        { path: '/repo/app', role: 'change' },
      ],
    }))).toThrow(/role=change.*not appear in repositoryPaths/)
  })

  it('rejects a non-change role missing from repositoryExclusions', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryPaths: ['/repo/pc'],
      repositoryRoles: [
        { path: '/repo/pc', role: 'change' },
        { path: '/repo/app', role: 'baseline' },
      ],
    }))).toThrow(/does not appear in repositoryExclusions/)
  })

  it('rejects a cross-platform completion without a comparison record', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryExclusions: [{ path: '/repo/app', reason: '不相关' }],
    }))).toThrow(/cross-platform discrepancy/)
  })

  it('requires the comparison to match an excluded counterpart', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({
      repositoryExclusions: [{ path: '/repo/app', reason: 'APP 只作为对端基线，本次不产生改动' }],
      repositoryComparisons: [comparison('/repo/other')],
    }))).toThrow(/must match a repositoryExclusions path/)
  })

  it('requires a supplied anchor in the comparison reference', () => {
    const anchored = makeRun({ task: '修复bug：er-1001 中控少掉了接口 /example-service/api/demo/aliases/{vendorType}/{code}，APP 正常' })
    expect(() => validateEvidence(anchored, 'requirements', 'helios-requirements', output({
      repositoryExclusions: [{ path: '/repo/app', reason: 'APP 只作为对端基线，本次不产生改动' }],
      repositoryComparisons: [comparison('/repo/app')],
    }))).toThrow(/available anchor/)
    expect(() => validateEvidence(anchored, 'requirements', 'helios-requirements', output({
      repositoryExclusions: [{ path: '/repo/app', reason: 'APP 只作为对端基线，本次不产生改动' }],
      repositoryComparisons: [comparison('/repo/app', '/example-service/api/demo/aliases/{vendorType}/{code}', 'APP 返回完整字段，中控少一个别名。')],
    }))).not.toThrow()
    expect(() => validateEvidence(anchored, 'requirements', 'helios-requirements', output({
      repositoryExclusions: [{ path: '/repo/app', reason: 'APP 只作为对端基线，本次不产生改动' }],
      repositoryComparisons: [comparison('/repo/app', '/Example-Service\\api\\demo\\aliases\\{VendorType}\\{Code}。', 'APP 返回完整字段，中控少一个别名。')],
    }))).not.toThrow()
  })

  it('fans out only role=change repositories', () => {
    const parsed = output({
      repositoryPaths: ['/repo/pc', '/repo/app'],
      repositoryRoles: [
        { path: '/repo/pc', role: 'change' },
        { path: '/repo/app', role: 'baseline' },
      ],
      repositoryExclusions: [{ path: '/repo/app', reason: 'APP 只作为对端基线，本次不产生改动' }],
    })
    expect(changeRepositoryPaths(parsed)).toEqual(['/repo/pc'])
  })

  it('does not gate needs_clarification or single-platform tasks', () => {
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', output({ outcome: 'needs_clarification' }))).not.toThrow()
    const single = makeRun({ task: '修复 er-1001 城市显示错误' })
    expect(() => validateEvidence(single, 'requirements', 'helios-requirements', output())).not.toThrow()
    const mockFrontend = makeRun({ role: 'frontend', task: '当前规则计算的抵扣属性与保存时不一致，前端按已给 Mock 展示' })
    expect(() => validateEvidence(mockFrontend, 'requirements', 'helios-requirements', output())).not.toThrow()
    const singlePlatform = makeRun({ role: 'frontend', task: '中控当前规则计算值与保存值不同步，按 Mock 展示' })
    expect(() => validateEvidence(singlePlatform, 'requirements', 'helios-requirements', output())).not.toThrow()
    const multiplePlatforms = makeRun({ role: 'frontend', task: 'Web 主站与移动端展示不同步' })
    expect(() => validateEvidence(multiplePlatforms, 'requirements', 'helios-requirements', output())).toThrow(/cross-platform discrepancy/)
  })
})
