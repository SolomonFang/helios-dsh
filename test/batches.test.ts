import { describe, expect, it } from 'vitest'
import { batchPromptSection, mergeBatchOutputs, planBatches, reworkTaskIds } from '../src/batches.js'
import { planTaskSchema, stageOutputSchema } from '../src/domain.js'

const task = (id: string, overrides: Record<string, unknown> = {}) => planTaskSchema.parse({
  id,
  title: `任务 ${id}`,
  ...overrides,
})

const options = { maxTasks: 2, maxBatches: 10 }

describe('batch planning', () => {
  it('does not split a stage that fits in one call', () => {
    const plan = planBatches([task('T001'), task('T002')], options)
    expect(plan.batches).toEqual([])
    expect(plan.warnings).toEqual([])
  })

  it('packs tasks into bounded batches in dependency order', () => {
    const plan = planBatches([
      task('T003', { dependsOn: ['T001'] }),
      task('T001'),
      task('T002'),
      task('T004'),
      task('T005'),
    ], options)
    expect(plan.batches.map(batch => batch.tasks.map(item => item.id))).toEqual([
      ['T001', 'T002'],
      ['T003', 'T004'],
      ['T005'],
    ])
    expect(plan.batches.map(batch => batch.index)).toEqual([1, 2, 3])
  })

  it('keeps a dependency in an earlier batch than its dependent', () => {
    const plan = planBatches([
      task('T001'),
      task('T002', { dependsOn: ['T001'] }),
      task('T003', { dependsOn: ['T002'] }),
    ], { maxTasks: 1, maxBatches: 10 })
    expect(plan.batches.map(batch => batch.tasks[0]?.id)).toEqual(['T001', 'T002', 'T003'])
  })

  it('only plans the tasks of the requested repository', () => {
    const plan = planBatches([
      task('T001', { repository: '/repo/a' }),
      task('T002', { repository: '/repo/b' }),
      task('T003', { repository: '/repo/a' }),
    ], { ...options, maxTasks: 1, repository: '/repo/a' })
    expect(plan.batches.flatMap(batch => batch.tasks.map(item => item.id))).toEqual(['T001', 'T003'])
  })

  it('accepts a saved worktree path as an alias of the requested repository', () => {
    const plan = planBatches([
      task('T001', { repository: '/worktrees/run/1-app' }),
      task('T002', { repository: '/repo/other' }),
      task('T003', { repository: '/worktrees/run/1-app' }),
    ], { ...options, maxTasks: 1, repository: '/repo/app', repositoryAliases: ['/worktrees/run/1-app'] })

    expect(plan.batches.flatMap(batch => batch.tasks.map(item => item.id))).toEqual(['T001', 'T003'])
  })

  it('folds the overflow into the last batch and says so', () => {
    const tasks = Array.from({ length: 7 }, (_, index) => task(`T00${index + 1}`))
    const plan = planBatches(tasks, { maxTasks: 1, maxBatches: 4 })
    expect(plan.batches).toHaveLength(4)
    expect(plan.batches[3]?.tasks).toHaveLength(4)
    expect(plan.warnings.join(' ')).toContain('超过上限')
  })

  it('falls back to the given order when dependencies form a cycle', () => {
    const plan = planBatches([
      task('T001', { dependsOn: ['T002'] }),
      task('T002', { dependsOn: ['T001'] }),
      task('T003'),
    ], { maxTasks: 1, maxBatches: 10 })
    expect(plan.warnings.join(' ')).toContain('依赖存在环')
    expect(plan.batches.map(batch => batch.tasks[0]?.id)).toEqual(['T001', 'T002', 'T003'])
  })
})

describe('selective rework', () => {
  it('maps gap sources to tasks and includes dependent successors', () => {
    const tasks = [
      task('T001', { acceptance: ['AC-001'] }),
      task('T002', { dependsOn: ['T001'] }),
      task('T003', { acceptance: ['AC-002'] }),
    ]
    expect([...(reworkTaskIds(tasks, ['AC-001']) ?? [])]).toEqual(['T001', 'T002'])
  })

  it('falls back to a full rework when a source cannot be mapped safely', () => {
    expect(reworkTaskIds([task('T001')], ['plan:uncertain'])).toBeUndefined()
    expect(reworkTaskIds([task('T001')], ['AC-404'])).toBeUndefined()
  })
})

describe('batch output merge', () => {
  const output = (overrides: Record<string, unknown> = {}) => stageOutputSchema.parse({
    outcome: 'completed',
    summary: 'done',
    artifact: 'body',
    ...overrides,
  })

  it('unions acceptance criteria across batches', () => {
    const merged = mergeBatchOutputs([
      { batch: { index: 1, tasks: [task('T001')] }, output: output({ acceptanceCriteria: [{ id: 'AC-001', text: 'a', status: 'met' }] }) },
      { batch: { index: 2, tasks: [task('T002')] }, output: output({ acceptanceCriteria: [{ id: 'AC-002', text: 'b', status: 'met' }] }) },
    ])
    expect(merged.acceptanceCriteria.map(criterion => criterion.id)).toEqual(['AC-001', 'AC-002'])
  })

  it('keeps the strictest status when a criterion is reported twice', () => {
    const merged = mergeBatchOutputs([
      { batch: { index: 1, tasks: [task('T001')] }, output: output({ acceptanceCriteria: [{ id: 'AC-001', text: 'a', status: 'met' }] }) },
      { batch: { index: 2, tasks: [task('T002')] }, output: output({ acceptanceCriteria: [{ id: 'AC-001', text: 'a', status: 'unmet' }] }) },
    ])
    expect(merged.acceptanceCriteria[0]?.status).toBe('unmet')
  })

  it('lets a clarification request override completion', () => {
    const merged = mergeBatchOutputs([
      { batch: { index: 1, tasks: [task('T001')] }, output: output() },
      { batch: { index: 2, tasks: [task('T002')] }, output: output({ outcome: 'needs_clarification' }) },
    ])
    expect(merged.outcome).toBe('needs_clarification')
  })

  it('labels artifacts, findings and checks with their batch', () => {
    const merged = mergeBatchOutputs([
      {
        batch: { index: 1, tasks: [task('T001')] },
        output: output({ artifact: 'first', findings: [{ severity: 'medium', message: 'oops' }], checks: [{ name: 'unit', status: 'passed' }] }),
      },
      { batch: { index: 2, tasks: [task('T002')] }, output: output({ artifact: 'second' }) },
    ])
    expect(merged.artifact).toContain('## 批次 1/2：T001')
    expect(merged.artifact).toContain('## 批次 2/2：T002')
    expect(merged.findings[0]?.message).toContain('[批次 1]')
    expect(merged.checks[0]?.name).toContain('批次 1')
    expect(merged.summary).toContain('批次 1/2')
  })
})

describe('batch prompt section', () => {
  it('names the tasks, the completed batches and the acceptance override', () => {
    const section = batchPromptSection(
      { index: 2, tasks: [task('T003', { title: '接入前端', detail: '改 src/page.tsx', acceptance: ['AC-003'] })] },
      3,
      [{ index: 1, taskIds: ['T001', 'T002'], commit: 'abcdef1234' }],
      'zh',
    )
    expect(section).toContain('批次 2/3')
    expect(section).toContain('T003 [AC-003] 接入前端')
    expect(section).toContain('改 src/page.tsx')
    expect(section).toContain('批次 1/3：T001, T002 (abcdef12)')
    expect(section).toContain('覆盖前面“返回基线中全部验收标准 ID”的要求')
  })

  it('keeps baseline criteria that no task owns in every batch scope', () => {
    const section = batchPromptSection(
      { index: 1, tasks: [task('T001', { acceptance: ['AC-001'] })] },
      2,
      [],
      'zh',
      ['AC-002'],
    )
    expect(section).toContain('AC-002')
    expect(section).toContain('没有映射到任何任务')
    expect(section).toContain('本批仍必须按 ID 返回')
  })
})
