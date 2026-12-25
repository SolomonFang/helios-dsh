import { describe, expect, it } from 'vitest'
import { aggregateRepositoryOutputs } from '../src/aggregate.js'
import { stageOutputSchema, type RepositoryExecution } from '../src/domain.js'

function execution(sourcePath: string, output: unknown): RepositoryExecution {
  return {
    sourcePath,
    path: sourcePath,
    isolated: false,
    status: 'completed',
    startedAt: '2026-12-01T00:00:00.000Z',
    endedAt: '2026-12-01T00:01:00.000Z',
    output: stageOutputSchema.parse(output),
  }
}

const criterion = (id: string, status: 'met' | 'unmet' | 'pending' | 'not_applicable' | 'deferred', kinds: Array<'code' | 'review' | 'test'> = []) => ({
  id,
  text: `criterion ${id}`,
  status,
  evidence: kinds.map(kind => ({ kind, detail: `${kind} evidence` })),
})

describe('aggregateRepositoryOutputs', () => {
  it('merges evidence across repositories and tags its source', () => {
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'approved', summary: 'a', artifact: 'A', acceptanceCriteria: [criterion('AC-001', 'met', ['code', 'review'])] }),
      execution('/repo/b', { outcome: 'approved', summary: 'b', artifact: 'B', acceptanceCriteria: [criterion('AC-001', 'met', ['code'])] }),
    ])
    expect(output.acceptanceCriteria).toHaveLength(1)
    expect(output.acceptanceCriteria[0]?.status).toBe('met')
    expect(output.acceptanceCriteria[0]?.evidence.map(item => item.repository)).toEqual(['/repo/a', '/repo/a', '/repo/b'])
  })

  it('lets a deferred repository dominate a met one until a human verifies it', () => {
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'approved', summary: 'a', artifact: 'A', acceptanceCriteria: [criterion('AC-001', 'met', ['code', 'review'])] }),
      execution('/repo/b', { outcome: 'approved', summary: 'b', artifact: 'B', acceptanceCriteria: [criterion('AC-001', 'deferred', ['code', 'review'])] }),
    ])
    expect(output.acceptanceCriteria[0]?.status).toBe('deferred')
  })

  it('lets unmet dominate met for the same criterion', () => {
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'approved', summary: 'a', artifact: 'A', acceptanceCriteria: [criterion('AC-001', 'met', ['code', 'review'])] }),
      execution('/repo/b', { outcome: 'approved', summary: 'b', artifact: 'B', acceptanceCriteria: [criterion('AC-001', 'unmet')] }),
    ])
    expect(output.acceptanceCriteria[0]?.status).toBe('unmet')
  })

  it('keeps pending when every repository is pending', () => {
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'completed', summary: 'a', artifact: 'A', acceptanceCriteria: [criterion('AC-001', 'pending')] }),
      execution('/repo/b', { outcome: 'completed', summary: 'b', artifact: 'B', acceptanceCriteria: [criterion('AC-001', 'pending')] }),
    ])
    expect(output.acceptanceCriteria[0]?.status).toBe('pending')
  })

  it('applies strictest-wins outcome precedence', () => {
    const cases: Array<[string[], string]> = [
      [['approved', 'changes_requested'], 'changes_requested'],
      [['passed', 'failed'], 'failed'],
      [['completed', 'needs_clarification'], 'needs_clarification'],
      [['completed', 'completed'], 'completed'],
      [['ready', 'ready'], 'ready'],
      [['failed', 'ready', 'needs_clarification', 'changes_requested'], 'needs_clarification'],
      [['changes_requested', 'ready', 'failed'], 'failed'],
      [['ready', 'changes_requested'], 'changes_requested'],
    ]
    for (const [outcomes, expected] of cases) {
      const rows = outcomes.map((outcome, index) => execution(`/repo/${index}`, { outcome, summary: 's', artifact: 'a' }))
      expect(aggregateRepositoryOutputs(rows).output.outcome).toBe(expected)
      expect(aggregateRepositoryOutputs(rows.toReversed()).output.outcome).toBe(expected)
    }
  })

  it('reports the same per-repository disagreement in either order', () => {
    const rows = [execution('/repo/a', { outcome: 'ready', summary: 's', artifact: 'a' }),
      execution('/repo/b', { outcome: 'blocked', summary: 's', artifact: 'b' })]
    for (const order of [rows, rows.toReversed()]) {
      expect(() => aggregateRepositoryOutputs(order)).toThrow('Repositories returned conflicting outcomes:\n/repo/a: ready\n/repo/b: blocked')
    }
  })

  it('rejects more than 50 unique acceptance criteria across repositories', () => {
    const first = Array.from({ length: 40 }, (_, index) => criterion(`AC-${String(index).padStart(3, '0')}`, 'met'))
    const second = Array.from({ length: 20 }, (_, index) => criterion(`AC-${String(index + 40).padStart(3, '0')}`, 'met'))
    expect(() => aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'completed', summary: 's', artifact: 'a', acceptanceCriteria: first }),
      execution('/repo/b', { outcome: 'completed', summary: 's', artifact: 'a', acceptanceCriteria: second }),
    ])).toThrow(/50 unique ID/)
  })

  it('warns instead of failing when aggregated text is truncated', () => {
    const { output, warnings } = aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'completed', summary: 's'.repeat(3000), artifact: 'a'.repeat(150000) }),
      execution('/repo/b', { outcome: 'completed', summary: 's'.repeat(3000), artifact: 'a'.repeat(150000) }),
    ])
    expect(output.summary.length).toBeLessThanOrEqual(4000)
    expect(output.artifact.length).toBeLessThanOrEqual(200000)
    expect(warnings.join('\n')).toMatch(/聚合摘要超过 4000/)
    expect(warnings.join('\n')).toMatch(/聚合产物超过 200000/)
  })

  it('preserves repository exclusions through aggregation', () => {
    const exclusion = { path: '/repo/app', reason: 'APP 消费同一 showValue，缺陷仅涉及 PC 展示层拼接' }
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/pc', { outcome: 'completed', summary: 's', artifact: 'a', repositoryExclusions: [exclusion] }),
    ])
    expect(output.repositoryExclusions).toEqual([exclusion])
  })

  it('preserves repository roles through aggregation', () => {
    const roles = [
      { path: '/repo/pc', role: 'change' as const },
      { path: '/repo/app', role: 'baseline' as const },
    ]
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/pc', { outcome: 'completed', summary: 's', artifact: 'a', repositoryRoles: roles }),
    ])
    expect(output.repositoryRoles).toEqual(roles)
  })

  it('preserves repository comparisons through aggregation', () => {
    const comparisons = [{ path: '/repo/app', reference: 'src/service/invoice.js:145', detail: 'APP and PC differ in label assembly.' }]
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/pc', { outcome: 'completed', summary: 's', artifact: 'a', repositoryComparisons: comparisons }),
    ])
    expect(output.repositoryComparisons).toEqual(comparisons)
  })

  it('annotates findings and checks with their repository', () => {
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/a', {
        outcome: 'changes_requested',
        summary: 's',
        artifact: 'a',
        findings: [{ severity: 'high', message: 'bug' }],
        checks: [{ name: 'unit', status: 'failed' }],
      }),
    ])
    expect(output.findings[0]?.repository).toBe('/repo/a')
    expect(output.checks[0]?.repository).toBe('/repo/a')
  })

  it('does not let a met repository hide an applicable pending repository', () => {
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'approved', summary: 'a', artifact: 'A', acceptanceCriteria: [criterion('AC-001', 'met')] }),
      execution('/repo/b', { outcome: 'approved', summary: 'b', artifact: 'B', acceptanceCriteria: [criterion('AC-001', 'pending')] }),
    ])
    expect(output.acceptanceCriteria[0]?.status).toBe('pending')
  })

  it('allows explicitly inapplicable repositories without weakening applicable results', () => {
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'approved', summary: 'a', artifact: 'A', acceptanceCriteria: [criterion('AC-001', 'met')] }),
      execution('/repo/b', { outcome: 'approved', summary: 'b', artifact: 'B', acceptanceCriteria: [criterion('AC-001', 'not_applicable')] }),
    ])
    expect(output.acceptanceCriteria[0]?.status).toBe('met')
  })

  it('rejects different requirement text for the same criterion id', () => {
    expect(() => aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'completed', summary: 'a', artifact: 'A', acceptanceCriteria: [criterion('AC-001', 'pending')] }),
      execution('/repo/b', { outcome: 'completed', summary: 'b', artifact: 'B', acceptanceCriteria: [{ ...criterion('AC-001', 'pending'), text: 'changed' }] }),
    ])).toThrow(/inconsistent text/)
  })

  it('does not treat Markdown markers as a text change across repositories', () => {
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'completed', summary: 'a', artifact: 'A', acceptanceCriteria: [criterion('AC-001', 'pending')] }),
      execution('/repo/b', { outcome: 'completed', summary: 'b', artifact: 'B', acceptanceCriteria: [{ ...criterion('AC-001', 'pending'), text: '`criterion AC-001`' }] }),
    ])
    expect(output.acceptanceCriteria).toHaveLength(1)
  })

  it('deduplicates identical interfaces but rejects conflicting definitions', () => {
    const endpoint = { name: 'invoice', method: 'POST', path: '/api/invoice', response: [{ name: 'code', type: 'string' }] }
    const rows = [
      execution('/repo/a', { outcome: 'completed', summary: 'a', artifact: 'A', interfaces: [endpoint] }),
      execution('/repo/b', { outcome: 'completed', summary: 'b', artifact: 'B', interfaces: [endpoint] }),
    ]
    const identical = aggregateRepositoryOutputs(rows)
    expect(identical.output.interfaces).toHaveLength(1)
    expect(() => aggregateRepositoryOutputs([
      rows[0]!,
      execution('/repo/b', { outcome: 'completed', summary: 'b', artifact: 'B', interfaces: [{ ...endpoint, response: [{ name: 'code', type: 'number' }] }] }),
    ])).toThrow(/Conflicting interface contract POST \/api\/invoice/)
  })

  it('renumbers task breakdowns from several repositories into one ledger', () => {
    const { output, warnings } = aggregateRepositoryOutputs([
      execution('/repo/a', {
        outcome: 'completed', summary: 'a', artifact: 'A',
        tasks: [
          { id: 'T001', title: '后端接口' },
          { id: 'T002', title: '后端测试', dependsOn: ['T001'] },
        ],
      }),
      execution('/repo/b', {
        outcome: 'completed', summary: 'b', artifact: 'B',
        tasks: [{ id: 'T001', title: '前端页面' }],
      }),
    ])
    expect(output.tasks?.map(task => task.id)).toEqual(['T001', 'T002', 'T003'])
    expect(output.tasks?.map(task => task.title)).toEqual(['后端接口', '后端测试', '前端页面'])
    // Dependencies are remapped inside their own repository.
    expect(output.tasks?.[1]?.dependsOn).toEqual(['T001'])
    // Every task is attributed to the repository that plans it.
    expect(output.tasks?.map(task => task.repository)).toEqual(['/repo/a', '/repo/a', '/repo/b'])
    expect(warnings).toEqual([])
  })

  it('normalizes the current worktree path to the source repository for task routing', () => {
    const isolated = execution('/repo/app', {
      outcome: 'completed', summary: 'a', artifact: 'A',
      tasks: [
        { id: 'T001', title: '前端页面', repository: '/worktrees/run/1-app' },
        { id: 'T002', title: '误填的其他仓库', repository: '/repo/other' },
      ],
    })
    isolated.path = '/worktrees/run/1-app'
    isolated.isolated = true

    const { output } = aggregateRepositoryOutputs([isolated])

    expect(output.tasks?.[0]?.repository).toBe('/repo/app')
    expect(output.tasks?.[1]?.repository).toBe('/repo/other')
  })

  it('rejects a cross-repository dependency instead of silently dropping it', () => {
    expect(() => aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'completed', summary: 'a', artifact: 'A', tasks: [{ id: 'T001', title: 'a' }] }),
      execution('/repo/b', {
        outcome: 'completed', summary: 'b', artifact: 'B',
        tasks: [{ id: 'T001', title: 'b', dependsOn: ['T009'] }],
      }),
    ])).toThrow(/cross-repository|跨仓库/)
  })

  it('keeps the review gap ledger through aggregation', () => {
    const { output } = aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'changes_requested', summary: 'a', artifact: 'A', gaps: [{ kind: 'missing', source: 'AC-001', detail: 'a 缺' }] }),
      execution('/repo/b', { outcome: 'changes_requested', summary: 'b', artifact: 'B', gaps: [{ kind: 'partial', source: 'AC-002', detail: 'b 半' }] }),
    ])
    expect(output.gaps?.map(gap => gap.kind)).toEqual(['missing', 'partial'])
  })

  it('rejects conflicting decision-table contracts instead of picking one', () => {
    const contract = {
      dimensions: [{ id: 'locale', name: 'Locale', values: ['cn', 'global'] }],
      rows: [{ when: { locale: 'cn' }, then: 'show' }, { when: { locale: 'global' }, then: 'show' }],
    }
    expect(() => aggregateRepositoryOutputs([
      execution('/repo/a', { outcome: 'completed', summary: 'a', artifact: 'A', contract }),
      execution('/repo/b', { outcome: 'completed', summary: 'b', artifact: 'B', contract: { ...contract, rows: [{ when: { locale: 'cn' }, then: 'hide' }, { when: { locale: 'global' }, then: 'show' }] } }),
    ])).toThrow(/conflicting decision-table contracts/)
  })
})
