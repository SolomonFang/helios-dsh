import { describe, expect, it } from 'vitest'
import { coverageSchema, planTaskSchema } from '../src/domain.js'
import { checkPlanTasks, findCycle } from '../src/tasks.js'

const criteria = [{ id: 'AC-001' }, { id: 'AC-002' }]

const task = (overrides: Record<string, unknown> = {}) => planTaskSchema.parse({
  id: 'T001',
  title: '实现登录接口',
  acceptance: ['AC-001'],
  ends: ['service'],
  ...overrides,
})

const coverage = coverageSchema.parse({
  cells: [
    { end: 'service', decision: 'change', reason: '新增接口' },
    { end: 'frontend', decision: 'no-change', reason: '不改页面' },
  ],
})

describe('plan task coherence', () => {
  it('accepts a breakdown that discharges every criterion and change end', () => {
    const findings = checkPlanTasks({
      tasks: [task(), task({ id: 'T002', acceptance: ['AC-002'], ends: ['service'] })],
      acceptanceCriteria: criteria,
      coverage,
    })
    expect(findings).toEqual([])
  })

  it('reports criteria no task discharges', () => {
    const findings = checkPlanTasks({ tasks: [task()], acceptanceCriteria: criteria, coverage })
    const finding = findings.find(candidate => candidate.severity === 'high')
    expect(finding?.message).toContain('AC-002')
    expect(finding?.message).not.toContain('AC-001')
  })

  it('reports criteria cited by a task but absent from the baseline', () => {
    const findings = checkPlanTasks({
      tasks: [task({ acceptance: ['AC-001', 'AC-999'] }), task({ id: 'T002', acceptance: ['AC-002'] })],
      acceptanceCriteria: criteria,
    })
    expect(findings.some(finding => finding.message.includes('AC-999'))).toBe(true)
  })

  it('reports change ends with no owning task', () => {
    const findings = checkPlanTasks({
      tasks: [task({ acceptance: ['AC-001', 'AC-002'], ends: [] })],
      acceptanceCriteria: criteria,
      coverage,
    })
    expect(findings.some(finding => finding.message.includes('service'))).toBe(true)
  })

  it('ignores ends the impact map marks unchanged', () => {
    const findings = checkPlanTasks({
      tasks: [task({ acceptance: ['AC-001', 'AC-002'], ends: ['service'] })],
      acceptanceCriteria: criteria,
      coverage,
    })
    expect(findings.some(finding => finding.message.includes('frontend'))).toBe(false)
  })

  it('reports duplicate ids, self dependency and unknown dependency', () => {
    const findings = checkPlanTasks({
      tasks: [
        task({ id: 'T001', dependsOn: ['T001'] }),
        task({ id: 'T001', dependsOn: ['T009'] }),
      ],
      acceptanceCriteria: criteria,
    })
    expect(findings.some(finding => finding.message.includes('重复'))).toBe(true)
    expect(findings.some(finding => finding.message.includes('依赖自己'))).toBe(true)
    expect(findings.some(finding => finding.message.includes('T009'))).toBe(true)
  })

  it('reports a repository outside the change targets', () => {
    const findings = checkPlanTasks({
      tasks: [task(), task({ id: 'T002', acceptance: ['AC-002'], repository: '/repo/other' })],
      acceptanceCriteria: criteria,
      repositories: ['/repo/app'],
    })
    expect(findings.some(finding => finding.message.includes('/repo/other'))).toBe(true)
  })

  it('accepts tasks in the provided change repositories', () => {
    const findings = checkPlanTasks({
      tasks: [task(), task({ id: 'T002', acceptance: ['AC-002'], repository: '/repo/app' })],
      acceptanceCriteria: criteria,
      repositories: ['/repo/app'],
    })
    expect(findings).toEqual([])
  })

  it('treats an empty breakdown as a blocking gap', () => {
    const findings = checkPlanTasks({ tasks: [], acceptanceCriteria: criteria })
    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('high')
  })

  it('names the cycle instead of reporting it generically', () => {
    const tasks = [
      task({ id: 'T001', dependsOn: ['T002'], acceptance: ['AC-001', 'AC-002'] }),
      task({ id: 'T002', dependsOn: ['T001'] }),
    ]
    expect(findCycle(tasks)).toEqual(['T001', 'T002', 'T001'])
    const findings = checkPlanTasks({ tasks, acceptanceCriteria: criteria })
    expect(findings.some(finding => finding.message.includes('T001 → T002'))).toBe(true)
  })

  it('does not report a cycle for a valid chain', () => {
    expect(findCycle([
      task({ id: 'T001' }),
      task({ id: 'T002', dependsOn: ['T001'] }),
      task({ id: 'T003', dependsOn: ['T002'] }),
    ])).toBeUndefined()
  })
})
