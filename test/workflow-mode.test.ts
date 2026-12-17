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

  it('skips technical design but keeps code review and the final approval in fast mode', () => {
    const workflow = workflowForMode(base, 'fast')
    expect(workflow.stages.design?.enabled).toBe(false)
    expect(workflow.stages.design?.skipTo).toBe('development')
    expect(workflow.stages.requirements?.enabled).toBe(true)
    expect(workflow.stages.development?.enabled).toBe(true)
    expect(workflow.stages.review?.enabled).toBe(true)
    expect(workflow.stages.review?.on.approved).toBe('testing')
    expect(workflow.stages.review?.skipTo).toBe('testing')
    expect(workflow.stages.testing?.enabled).toBe(true)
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
    expect(workflow.stages.design?.approval).toBe(true)
    expect(workflow.stages.design?.approvalOn).toEqual(['completed'])
    expect(workflow.stages.review?.approval).toBe(true)
    expect(workflow.stages.review?.approvalOn).toEqual(['approved'])
    expect(workflow.stages.review?.rejectTo).toBe('development')
    expect(workflow.stages.testing?.approval).toBe(true)
    expect(workflow.stages.testing?.approvalOn).toEqual(['passed'])
    expect(workflow.stages.testing?.finalCheck).toBe(true)
  })

  it('restores mandatory gates and transitions weakened by YAML overrides', () => {
    const weakened = workflowDefinitionSchema.parse({
      ...base,
      stages: {
        ...base.stages,
        requirements: { ...base.stages.requirements!, enabled: false, on: { ...base.stages.requirements!.on, completed: '@complete' } },
        design: { ...base.stages.design!, approval: false },
        review: { ...base.stages.review!, enabled: false },
        testing: { ...base.stages.testing!, approval: false, approvalOn: undefined, finalCheck: false, freshStages: [], on: { ...base.stages.testing!.on, passed: '@pause' } },
      },
    })
    const fast = workflowForMode(weakened, 'fast')
    expect(fast.stages.requirements?.enabled).toBe(true)
    expect(fast.stages.requirements?.on.completed).toBe('design')
    expect(fast.stages.design?.enabled).toBe(false)
    expect(fast.stages.review?.enabled).toBe(true)
    expect(fast.stages.review?.on.approved).toBe('testing')
    expect(fast.stages.testing?.approval).toBe(true)
    expect(fast.stages.testing?.approvalOn).toEqual(['passed'])
    expect(fast.stages.testing?.on.passed).toBe('@complete')

    const strict = workflowForMode(weakened, 'strict')
    expect(strict.stages.design?.approval).toBe(true)
    expect(strict.stages.review?.enabled).toBe(true)
    expect(strict.stages.testing?.approval).toBe(true)
    expect(strict.stages.testing?.finalCheck).toBe(true)
    expect(strict.stages.testing?.freshStages).toContain('review')
  })

  it('rejects a default workflow incompatible with delivery-mode invariants', () => {
    const incompatible = workflowDefinitionSchema.parse({
      ...base,
      stages: {
        ...base.stages,
        review: {
          ...base.stages.review!,
          outcomes: ['changes_requested'],
          on: { changes_requested: 'development' },
        },
      },
    })
    expect(() => workflowForMode(incompatible, 'strict')).toThrow(/requires review.approved/)
  })

  it('does not mutate the configured workflow', () => {
    workflowForMode(base, 'fast')
    expect(base.stages.design?.enabled).toBe(true)
  })
})
