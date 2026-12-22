import { describe, expect, it } from 'vitest'
import { taskPlanHash } from '../src/batches.js'
import { developmentReworkTaskIds } from '../src/core/rework.js'
import { workflowDefinitionSchema, type PlanTask } from '../src/domain.js'
import { makeExecution, makeRun } from './helpers.js'

const tasks: PlanTask[] = [
  { id: 'T001', title: 'backend api', acceptance: ['AC-1'], ends: ['service'], dependsOn: [], repository: '' },
  { id: 'T002', title: 'frontend ui', acceptance: ['AC-2'], ends: ['web'], dependsOn: ['T001'], repository: '' },
  { id: 'T003', title: 'docs', acceptance: ['AC-3'], ends: ['docs'], dependsOn: [], repository: '' },
] as unknown as PlanTask[]

describe('developmentReworkTaskIds', () => {
  it('maps review gaps to task ids including dependent successors', () => {
    const run = makeRun({ tasks })
    run.gaps = [{ id: 'GAP-001', round: 1, kind: 'missing', source: 'T001', detail: 'missing', severity: 'high' }]
    const previous = makeExecution(1, { taskPlanHash: taskPlanHash(run.tasks), output: { outcome: 'completed' } as never })
    expect(developmentReworkTaskIds(run, previous)).toEqual(new Set(['T001', 'T002']))
  })

  it('maps unmet acceptance criteria from a failed testing stage declared by kind', () => {
    const workflow = workflowDefinitionSchema.parse({
      entry: 'verify',
      stages: {
        verify: { agent: 'testing', kind: 'testing', outcomes: ['passed', 'failed'], on: { passed: '@complete', failed: '@fail' } },
      },
    })
    const run = makeRun({
      tasks,
      workflow,
      currentStage: 'verify',
      agents: {
        testing: { description: 'testing', instructions: '', preset: 'plain-qa', backend: 'spawn', timeoutMs: 600000 },
      },
      stages: {
        verify: {
          visits: 1,
          status: 'completed',
          history: [makeExecution(1, {
            endedAt: '2026-12-01T00:05:00.000Z',
            output: {
              outcome: 'failed', summary: 'fail', artifact: '# fail', repositoryPaths: [], findings: [],
              acceptanceCriteria: [{ id: 'AC-2', text: 'ui', status: 'unmet', evidence: [] }],
            } as never,
          })],
        },
      },
    })
    const previous = makeExecution(1, { taskPlanHash: taskPlanHash(run.tasks), endedAt: '2026-12-01T00:02:00.000Z', output: { outcome: 'completed' } as never })
    expect(developmentReworkTaskIds(run, previous)).toEqual(new Set(['T002']))
  })

  it('returns undefined for full reruns when previous execution is unusable or plan changed', () => {
    const run = makeRun({ tasks })
    const hash = taskPlanHash(run.tasks)
    expect(developmentReworkTaskIds(run, undefined)).toBeUndefined()
    expect(developmentReworkTaskIds(run, makeExecution(1, { taskPlanHash: 'other', output: { outcome: 'completed' } as never }))).toBeUndefined()
    expect(developmentReworkTaskIds(run, makeExecution(1, { taskPlanHash: hash, output: { outcome: 'changes_requested' } as never }))).toBeUndefined()
    expect(developmentReworkTaskIds(run, makeExecution(1, { taskPlanHash: hash, output: { outcome: 'completed' } as never }))).toBeUndefined()
  })
})
