import { describe, expect, it } from 'vitest'
import { runSnapshotSchema, workflowDefinitionSchema, type WorkflowDefinition } from '../src/domain.js'
import { makeWorkflow, RUN_ID } from './helpers.js'

const stage = (overrides: Partial<WorkflowDefinition['stages'][string]> = {}) => ({
  agent: 'requirements',
  outcomes: ['completed', 'needs_clarification'],
  on: { completed: '@complete', needs_clarification: '@pause' },
  ...overrides,
})

describe('workflowDefinitionSchema', () => {
  it('accepts the built-in shaped workflow', () => {
    const workflow = workflowDefinitionSchema.parse({
      entry: 'requirements',
      stages: {
        requirements: stage({ on: { completed: 'design', needs_clarification: '@pause' } }),
        design: stage({ agent: 'design', approval: true, rejectTo: 'design', on: { completed: '@complete', needs_clarification: '@pause' } }),
      },
    })
    expect(workflow.entry).toBe('requirements')
    expect(workflow.stages.design?.maxVisits).toBe(3)
  })

  it('rejects a transition for an undeclared outcome', () => {
    expect(() => workflowDefinitionSchema.parse({
      entry: 'requirements',
      stages: { requirements: stage({ on: { completed: '@complete', failed: '@fail' } }) },
    })).toThrow(/undeclared outcome/)
  })

  it('rejects a missing transition', () => {
    expect(() => workflowDefinitionSchema.parse({
      entry: 'requirements',
      stages: { requirements: stage({ on: { completed: '@complete' } }) },
    })).toThrow(/Missing transition/)
  })

  it('rejects an approval stage without rejectTo', () => {
    expect(() => workflowDefinitionSchema.parse({
      entry: 'requirements',
      stages: { requirements: stage({ approval: true }) },
    })).toThrow(/requires rejectTo/)
  })

  it('rejects an unreachable stage', () => {
    expect(() => workflowDefinitionSchema.parse({
      entry: 'requirements',
      stages: {
        requirements: stage(),
        orphan: stage({ agent: 'design' }),
      },
    })).toThrow(/Unreachable stage: orphan/)
  })

  it('rejects a disabled stage without skipTo', () => {
    expect(() => workflowDefinitionSchema.parse({
      entry: 'requirements',
      stages: { requirements: stage({ enabled: false }) },
    })).toThrow(/requires skipTo/)
  })

  it('rejects a disabled-stage skip cycle', () => {
    expect(() => workflowDefinitionSchema.parse({
      entry: 'requirements',
      stages: {
        requirements: stage({ enabled: false, skipTo: 'design', on: { completed: 'design', needs_clarification: '@pause' } }),
        design: stage({ agent: 'design', enabled: false, skipTo: 'requirements', on: { completed: 'requirements', needs_clarification: '@pause' } }),
      },
    })).toThrow(/skip cycle/)
  })

  it('rejects an unknown target', () => {
    expect(() => workflowDefinitionSchema.parse({
      entry: 'requirements',
      stages: { requirements: stage({ on: { completed: 'missing', needs_clarification: '@pause' } }) },
    })).toThrow(/Unknown target stage/)
  })

  it('rejects an entry stage that does not exist', () => {
    expect(() => workflowDefinitionSchema.parse({
      entry: 'missing',
      stages: { requirements: stage() },
    })).toThrow(/Unknown entry stage/)
  })
})

describe('runSnapshotSchema compatibility', () => {
  const legacySnapshot = (repositoryTargets: unknown[]) => ({
    version: 1,
    id: RUN_ID,
    sessionId: 'session-1',
    workflowId: 'default',
    mode: 'standard',
    task: 'legacy task',
    status: 'completed',
    currentStage: 'testing',
    workflow: makeWorkflow(),
    agents: {
      requirements: { description: 'requirements', instructions: '', preset: 'helios-requirements', backend: 'spawn', timeoutMs: 600000 },
      design: { description: 'design', instructions: '', preset: 'helios-design', backend: 'spawn', timeoutMs: 600000 },
      development: { description: 'development', instructions: '', preset: 'helios-development', backend: 'spawn', timeoutMs: 600000 },
      review: { description: 'review', instructions: '', preset: 'helios-review', backend: 'spawn', timeoutMs: 600000 },
      testing: { description: 'testing', instructions: '', preset: 'helios-testing', backend: 'spawn', timeoutMs: 600000 },
    },
    stages: {
      requirements: { visits: 0, status: 'pending', history: [] },
      design: { visits: 0, status: 'pending', history: [] },
      development: { visits: 0, status: 'pending', history: [] },
      review: { visits: 0, status: 'pending', history: [] },
      testing: { visits: 1, status: 'completed', history: [] },
    },
    approvalHistory: [],
    repositoryTargets,
    deliveryState: 'pending',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T01:00:00.000Z',
  })

  it('parses a record written before the change/integration fields existed', () => {
    const parsed = runSnapshotSchema.parse(legacySnapshot([{ sourcePath: '/repo', path: '/worktree', isolated: true, baseRevision: 'rev', baseHead: 'head' }]))
    expect(parsed.deliveryState).toBe('pending')
    expect(parsed.changes).toBeUndefined()
    expect(parsed.integration).toBeUndefined()
    expect(parsed.repositoryTargets[0]?.deliveryHead).toBeUndefined()
  })

  it('parses the new optional fields when present', () => {
    const parsed = runSnapshotSchema.parse({
      ...legacySnapshot([{
        sourcePath: '/repo',
        path: '/worktree',
        isolated: true,
        baseRevision: 'rev',
        baseHead: 'head',
        deliveryHead: 'delivery-head',
        deliveryBase: 'base',
        deliveryBaseRevision: 'rev-2',
        deliveryBranch: 'helios/abc-1',
      }]),
      changes: {
        capturedAt: '2026-12-01T00:30:00.000Z',
        sets: [{ sourcePath: '/repo', path: '/worktree', isolated: true, base: 'head', files: [{ path: 'a.txt', changeType: 'modified', additions: 1, deletions: 2 }], fileCount: 1, additions: 1, deletions: 2, binaryFiles: 0 }],
        totalFiles: 1,
        totalAdditions: 1,
        totalDeletions: 2,
      },
      integration: {
        action: 'rebase',
        status: 'conflict',
        conflicts: [{ sourcePath: '/repo', path: 'a.txt' }],
        fixAttempts: [],
        conflictUnmerged: ['a.txt', 'b.bin'],
      },
    })
    expect(parsed.changes?.sets[0]?.files[0]?.path).toBe('a.txt')
    expect(parsed.integration?.status).toBe('conflict')
    expect(parsed.integration?.conflictUnmerged).toEqual(['a.txt', 'b.bin'])
    expect(parsed.repositoryTargets[0]?.deliveryHead).toBe('delivery-head')
  })
})
