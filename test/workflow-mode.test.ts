import { describe, expect, it } from 'vitest'
import { workflowDefinitionSchema } from '../src/domain.js'
import { workflowForMode } from '../src/runner.js'
import { makeWorkflow } from './helpers.js'

const base = workflowDefinitionSchema.parse(makeWorkflow())

describe('workflowForMode', () => {
  it('keeps the configured workflow for standard mode', () => {
    const workflow = workflowForMode(base, 'standard')
    expect(workflow.stages.design?.enabled).toBe(true)
    expect(workflow.stages.review?.enabled).toBe(true)
    expect(workflow.stages.testing?.approval).toBe(true)
  })

  it('skips design and review in fast mode while keeping the final approval', () => {
    const workflow = workflowForMode(base, 'fast')
    expect(workflow.stages.design?.enabled).toBe(false)
    expect(workflow.stages.review?.enabled).toBe(false)
    expect(workflow.stages.design?.skipTo).toBe('development')
    expect(workflow.stages.review?.skipTo).toBe('testing')
    expect(workflow.stages.testing?.approval).toBe(true)
    expect(workflow.stages.testing?.finalCheck).toBe(true)
  })

  it('enables every built-in stage and adds a review gate in strict mode', () => {
    const skipped = workflowDefinitionSchema.parse({
      ...base,
      stages: {
        ...base.stages,
        design: { ...base.stages.design!, enabled: false },
      },
    })
    const workflow = workflowForMode(skipped, 'strict')
    expect(workflow.stages.requirements?.enabled).toBe(true)
    expect(workflow.stages.design?.enabled).toBe(true)
    expect(workflow.stages.review?.approval).toBe(true)
    expect(workflow.stages.review?.approvalOn).toEqual(['approved'])
    expect(workflow.stages.review?.rejectTo).toBe('development')
  })

  it('does not mutate the configured workflow', () => {
    workflowForMode(base, 'fast')
    expect(base.stages.design?.enabled).toBe(true)
  })
})
