import { describe, expect, it } from 'vitest'
import { checksConfigSchema, contextConfigSchema, batchesConfigSchema, identityConfigSchema, lanesConfigSchema, principlesConfigSchema, publishConfigSchema, specConfigSchema, workflowDefinitionSchema, workflowStageOverrideSchema } from '../src/domain.js'
import {
  isDeliveryCheckStage,
  isDesignStage,
  isRequirementsStage,
  isTestingStage,
  runStageKind,
  stageKindOf,
} from '../src/stage-kind.js'
import { enforceRequirementsChecklist } from '../src/stage-gates.js'
import { isTestingStageId } from '../src/verification.js'
import { makeRun } from './helpers.js'
import type { AggregatedStageOutput } from '../src/aggregate.js'
import type { Agent } from '@deepseek-ai/dsh-agent'

describe('stage kind', () => {
  it('lets an explicit kind win over legacy id and preset matching', () => {
    expect(isRequirementsStage('anything', 'custom', 'requirements')).toBe(true)
    expect(isDesignStage('design', 'helios-design', 'requirements')).toBe(false)
    expect(isDeliveryCheckStage('check', 'custom', 'review')).toBe(true)
    expect(isDeliveryCheckStage('check', 'custom', 'design')).toBe(false)
    expect(isTestingStage('testing', 'helios-testing')).toBe(true)
    expect(stageKindOf('mystery', 'custom')).toBeUndefined()
  })

  it('parses optional kind without materializing it on existing workflows', () => {
    const parsed = workflowDefinitionSchema.parse({
      entry: 'intake',
      stages: {
        intake: { agent: 'requirements', kind: 'requirements', outcomes: ['completed'], on: { completed: 'plain' } },
        plain: { agent: 'requirements', outcomes: ['completed'], on: { completed: '@complete' } },
      },
    })
    expect(parsed.stages.intake?.kind).toBe('requirements')
    expect('kind' in parsed.stages.plain!).toBe(false)
    expect(workflowStageOverrideSchema.parse({ kind: 'review' }).kind).toBe('review')
  })

  it('resolves custom stage semantics in run helpers and gates', () => {
    const base = makeRun()
    const workflow = workflowDefinitionSchema.parse({
      entry: 'intake',
      stages: {
        intake: { agent: 'req', kind: 'requirements', outcomes: ['completed'], on: { completed: 'verify' } },
        verify: { agent: 'qa', kind: 'testing', outcomes: ['passed'], on: { passed: '@complete' } },
      },
    })
    const run = makeRun({
      workflow,
      currentStage: 'intake',
      stages: {
        intake: { visits: 0, status: 'pending', history: [] },
        verify: { visits: 0, status: 'pending', history: [] },
      },
      agents: {
        req: { description: 'req', instructions: '', preset: 'plain', backend: 'spawn', timeoutMs: 600000 },
        qa: { description: 'qa', instructions: '', preset: 'plain', backend: 'spawn', timeoutMs: 600000 },
      },
    })
    expect(runStageKind(run, 'intake')).toBe('requirements')
    expect(isTestingStageId(run, 'verify')).toBe(true)
    expect(isTestingStageId(run, 'intake')).toBe(false)

    const settings = {
      checks: checksConfigSchema.parse({ checklist: { enabled: true } }),
      identity: identityConfigSchema.parse({}),
      context: contextConfigSchema.parse({}),
      batches: batchesConfigSchema.parse({}),
      lanes: lanesConfigSchema.parse({}),
      principles: principlesConfigSchema.parse({}),
      publish: publishConfigSchema.parse({}),
      spec: specConfigSchema.parse({}),
    }
    enforceRequirementsChecklist(
      {} as Agent,
      run,
      'intake',
      run.agents.req!,
      {
        output: {
          outcome: 'completed', summary: 'ok', artifact: '', acceptanceCriteria: [{ id: 'AC-1', text: 'works', status: 'pending', evidence: [] }],
          repositoryPaths: [], findings: [],
        },
        warnings: [],
      } as unknown as AggregatedStageOutput,
      { language: 'zh', config: () => settings as never, refreshChanges: async () => {} },
    )
    expect(run.qualityChecklist.length).toBeGreaterThan(0)
    expect(base.workflow.stages.requirements?.kind).toBeUndefined()
  })
})
