import { describe, expect, it } from 'vitest'
import { workflowDefinitionSchema, type WorkflowDefinition } from '../src/domain.js'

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
