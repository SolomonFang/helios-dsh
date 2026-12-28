import { runSnapshotSchema, type RunSnapshot, type StageExecution } from '../src/domain.js'
import type { DeliveryMode } from '../src/domain.js'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { HeliosService, StartRunInput } from '../src/runner.js'
import { join } from 'node:path'
import { readConfig } from '../src/config.js'
import { approveExecution, projectExecution } from '../src/trust.js'

/**
 * Record the approval a human gives with `/helios trust --accept`.
 *
 * A project-declared external command is inert until this exists, so any test
 * that runs one has to perform the same explicit approval a user would.
 */
export function approveProjectConfig(projectRoot: string): void {
  approveExecution(projectRoot, projectExecution(readConfig(join(projectRoot, '.helios.yml'))))
}

export const RUN_ID = '00000000-0000-4000-8000-000000000001'

/** A DSH 0.4 subagent result is the child's final assistant message. */
export function stageReply(value: unknown): Array<{ type: 'text'; text: string }> {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

export function startTestRun(
  service: Pick<HeliosService, 'start'>,
  agent: Agent,
  task: string,
  workflowId = 'default',
  _mode?: DeliveryMode,
  intake: StartRunInput = {},
): Promise<RunSnapshot> {
  return service.start(agent, task, workflowId, { role: 'fullstack', baseBranch: 'main', ...intake })
}

const stage = (agent: string, overrides: Record<string, unknown> = {}) => ({
  agent,
  enabled: true,
  skipTo: '@complete',
  outcomes: ['completed', 'needs_clarification'],
  on: { completed: '@complete', needs_clarification: '@pause' },
  ...overrides,
})

export function makeWorkflow() {
  return {
    entry: 'requirements',
    stages: {
      requirements: stage('requirements', { skipTo: 'design', on: { completed: 'design', needs_clarification: '@pause' } }),
      design: stage('design', { skipTo: 'development', on: { completed: 'development', needs_clarification: '@pause' } }),
      development: stage('development', { skipTo: 'review', on: { completed: 'review', needs_clarification: '@pause' } }),
      review: stage('review', {
        skipTo: 'testing',
        outcomes: ['approved', 'changes_requested'],
        on: { approved: 'testing', changes_requested: 'development' },
      }),
      testing: stage('testing', {
        skipTo: '@complete',
        approval: true,
        approvalOn: ['passed'],
        rejectTo: 'development',
        finalCheck: true,
        freshStages: ['review'],
        outcomes: ['passed', 'failed'],
        on: { passed: '@complete', failed: 'development' },
      }),
    },
  }
}

export function makeRun(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  const createdAt = '2026-12-01T00:00:00.000Z'
  const workflow = makeWorkflow()
  const id = overrides.id ?? RUN_ID
  return runSnapshotSchema.parse({
    version: 1,
    id,
    sessionId: 'session-1',
    workflowId: 'default',
    mode: 'standard',
    task: 'add login',
    status: 'running',
    currentStage: 'requirements',
    workflow,
    agents: {
      requirements: { description: 'requirements', instructions: '', preset: 'helios-requirements' },
      design: { description: 'design', instructions: '', preset: 'helios-design' },
      development: { description: 'development', instructions: '', preset: 'helios-development' },
      review: { description: 'review', instructions: '', preset: 'helios-review' },
      testing: { description: 'testing', instructions: '', preset: 'helios-testing' },
    },
    stages: Object.fromEntries(Object.keys(workflow.stages).map(stageId => [stageId, { visits: 0, status: 'pending', history: [] }])),
    approvalHistory: [],
    repositoryTargets: [],
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  })
}

export function makeExecution(attempt: number, overrides: Partial<StageExecution> = {}): StageExecution {
  return {
    attempt,
    status: 'completed',
    repositoryExecutions: [],
    repositoryRevisions: {},
    batches: [],
    startedAt: '2026-12-01T00:01:00.000Z',
    endedAt: '2026-12-01T00:02:00.000Z',
    ...overrides,
  }
}
