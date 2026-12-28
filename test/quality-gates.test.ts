import { describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AggregatedStageOutput } from '../src/aggregate.js'
import {
  checksConfigSchema,
  changeListSchema,
  contextConfigSchema,
  environmentConfigSchema,
  identityConfigSchema,
  batchesConfigSchema,
  principleRuleSchema,
  principlesConfigSchema,
  publishConfigSchema,
  specConfigSchema,
  stageOutputSchema,
  type AgentDefinition,
  type ResolvedConfig,
  type RunSnapshot,
} from '../src/domain.js'
import { enforceDesignConsistency, enforceDesignGates, enforcePrinciples, enforceRequirementsChecklist, enforceReviewGaps } from '../src/stage-gates.js'
import { REQUIRED_ENDS } from '../src/coverage.js'
import { makeExecution, makeRun } from './helpers.js'

const agent = {} as Agent

const profile = (preset: string): AgentDefinition => ({
  description: preset,
  instructions: '',
  preset,
  backend: 'spawn',
  timeoutMs: 600000,
})

function baseConfig(
  checks: Partial<ResolvedConfig['checks']> = {},
  principles: Partial<ResolvedConfig['principles']> = {},
): ResolvedConfig {
  return {
    identity: identityConfigSchema.parse({}),
    spec: specConfigSchema.parse({}),
    context: contextConfigSchema.parse({}),
    environment: environmentConfigSchema.parse({}),
    publish: publishConfigSchema.parse({}),
    principles: principlesConfigSchema.parse({ ...principles }),
    batches: batchesConfigSchema.parse({}),
    checks: checksConfigSchema.parse({ ...checks }),
    repositoryRoots: [],
    agents: {},
    workflows: {},
    sources: ['built-in'],
    untrusted: [],
    promptOverrides: [],
  } as ResolvedConfig
}

const context = (config: ResolvedConfig) => ({
  language: 'zh' as const,
  config: () => config,
  refreshChanges: async () => {},
})

function aggregated(overrides: Record<string, unknown> = {}): AggregatedStageOutput {
  return {
    output: stageOutputSchema.parse({
      outcome: 'completed',
      summary: 'design',
      artifact: '# 技术设计\n## 8. 验收标准逐条落地\n- AC-001: src/login.ts\n'.padEnd(400, '。'),
      ...overrides,
    }),
    warnings: [],
  }
}

function runWithBaseline(): RunSnapshot {
  const run = makeRun()
  run.stages.requirements?.history.push(makeExecution(1, {
    output: stageOutputSchema.parse({
      outcome: 'completed',
      summary: 'requirements',
      artifact: '# 需求',
      acceptanceCriteria: [
        { id: 'AC-001', text: '登录成功跳转首页', status: 'pending' },
        { id: 'AC-002', text: '密码错误提示', status: 'pending' },
      ],
    }),
  }))
  return run
}

describe('design consistency gate', () => {
  it('records findings without failing the stage by default', () => {
    const run = runWithBaseline()
    const output = aggregated()
    enforceDesignConsistency(agent, run, 'design', profile('helios-design'), output, context(baseConfig()))
    expect(output.output.findings.some(finding => finding.message.includes('AC-002'))).toBe(true)
    for (const finding of output.output.findings) {
      expect(finding.file).toBe('design.artifact')
      expect(finding.code).toContain('# 技术设计')
      expect(finding.code).not.toBe(finding.message)
    }
    expect(output.output.outcome).toBe('completed')
  })

  it('fails the stage when the policy blocks', () => {
    const run = runWithBaseline()
    const output = aggregated()
    expect(() => enforceDesignConsistency(
      agent,
      run,
      'design',
      profile('helios-design'),
      output,
      context(baseConfig({ consistency: { enabled: true, onFinding: 'block', requireTasks: false } })),
    )).toThrow(/AC-002[\s\S]*# 技术设计/)
  })

  it('does nothing when the check is disabled', () => {
    const run = runWithBaseline()
    const output = aggregated()
    enforceDesignConsistency(
      agent,
      run,
      'design',
      profile('helios-design'),
      output,
      context(baseConfig({ consistency: { enabled: false, onFinding: 'block', requireTasks: false } })),
    )
    expect(output.output.findings).toEqual([])
  })

  it('ignores stages that are not the design', () => {
    const run = runWithBaseline()
    const output = aggregated()
    enforceDesignConsistency(agent, run, 'development', profile('helios-development'), output, context(baseConfig()))
    expect(output.output.findings).toEqual([])
  })

  it('warns that reviewer checklist items are still open', () => {
    const run = runWithBaseline()
    run.qualityChecklist = [
      { id: 'CHK-002', kind: 'completeness', question: '接口设计未填写？', source: 'blank-section:接口设计', owner: 'reviewer', status: 'open' },
    ]
    const output = aggregated()
    enforceDesignConsistency(agent, run, 'design', profile('helios-design'), output, context(baseConfig()))
    expect(output.warnings.some(warning => warning.includes('CHK-002'))).toBe(true)
  })

  it('freezes the task breakdown onto the run', () => {
    const run = runWithBaseline()
    const output = aggregated({
      tasks: [
        { id: 'T001', title: '实现登录', acceptance: ['AC-001'], ends: [] },
        { id: 'T002', title: '错误提示', acceptance: ['AC-002'], ends: [] },
      ],
    })
    enforceDesignConsistency(agent, run, 'design', profile('helios-design'), output, context(baseConfig()))
    expect(run.tasks.map(task => task.id)).toEqual(['T001', 'T002'])
  })

  it('reports a breakdown that leaves a criterion unclaimed', () => {
    const run = runWithBaseline()
    const output = aggregated({ tasks: [{ id: 'T001', title: '实现登录', acceptance: ['AC-001'] }] })
    enforceDesignConsistency(agent, run, 'design', profile('helios-design'), output, context(baseConfig()))
    expect(output.output.findings.some(finding => finding.message.includes('AC-002'))).toBe(true)
  })

  it('requires a breakdown only when configured to', () => {
    const run = runWithBaseline()
    const lenient = aggregated()
    enforceDesignConsistency(agent, run, 'design', profile('helios-design'), lenient, context(baseConfig()))
    expect(lenient.output.findings.some(finding => finding.message.includes('任务分解'))).toBe(false)

    const strict = aggregated()
    expect(() => enforceDesignConsistency(
      agent,
      run,
      'design',
      profile('helios-design'),
      strict,
      context(baseConfig({ consistency: { enabled: true, onFinding: 'block', requireTasks: true } })),
    )).toThrow(/任务分解/)
  })
})

describe('design coverage gate without a PRD package', () => {
  it('validates and keeps a coverage matrix the design actually returned', async () => {
    const run = makeRun()
    expect(run.spec).toBeUndefined()
    const output = aggregated({
      coverage: { cells: REQUIRED_ENDS.map(end => ({ end, decision: end === 'frontend' ? 'change' : 'no-change', reason: '依据' })) },
    })
    await enforceDesignGates(agent, run, true, output, context(baseConfig()))
    expect(run.coverage?.cells).toHaveLength(REQUIRED_ENDS.length)
    const incomplete = aggregated({ coverage: { cells: [{ end: 'frontend', decision: 'change', reason: '只写了前端' }] } })
    await expect(enforceDesignGates(agent, makeRun(), true, incomplete, context(baseConfig())))
      .rejects.toThrow(/missing required ends/)
  })
})

describe('review gap ledger', () => {
  const reviewOutput = (overrides: Record<string, unknown> = {}) => ({
    output: stageOutputSchema.parse({
      outcome: 'changes_requested',
      summary: 'needs work',
      artifact: '# review',
      acceptanceCriteria: [{ id: 'AC-001', text: 'x', status: 'unmet' }],
      ...overrides,
    }),
    warnings: [] as string[],
  })

  it('records the validated ledger with ids and the review round', () => {
    const run = runWithBaseline()
    run.stages.review!.visits = 2
    const output = reviewOutput({
      gaps: [{ kind: 'partial', source: 'AC-002', detail: '网络错误没有提示' }],
    })
    enforceReviewGaps(agent, run, 'review', profile('helios-review'), output, context(baseConfig()))
    expect(run.gaps).toHaveLength(1)
    expect(run.gaps[0]).toMatchObject({ id: 'GAP-001', kind: 'partial', source: 'AC-002', round: 2 })
  })

  it('reports a review that asks for changes without itemising them', () => {
    const run = runWithBaseline()
    const output = reviewOutput()
    enforceReviewGaps(agent, run, 'review', profile('helios-review'), output, context(baseConfig()))
    expect(output.output.findings.some(finding => finding.message.includes('缺口条目'))).toBe(true)
  })

  it('does not leave a rework ledger when the review approved anyway', () => {
    const run = runWithBaseline()
    run.stages.review!.visits = 2
    const output = reviewOutput({ outcome: 'approved', gaps: [{ kind: 'missing', source: 'AC-002', detail: '仍缺一条' }] })
    enforceReviewGaps(agent, run, 'review', profile('helios-review'), output, context(baseConfig()))
    expect(run.gaps).toEqual([])
    // The gap is not lost: it stays visible as a finding and a warning.
    expect(output.output.findings.some(finding => finding.message.includes('AC-002'))).toBe(true)
    expect(output.warnings.some(warning => warning.includes('1 条缺口'))).toBe(true)
  })

  it('clears the previous ledger once a review approves', () => {
    const run = runWithBaseline()
    run.gaps = [{ id: 'GAP-001', kind: 'missing', severity: 'medium', source: 'AC-001', detail: '旧缺口', round: 1 }]
    enforceReviewGaps(agent, run, 'review', profile('helios-review'), reviewOutput({ outcome: 'approved' }), context(baseConfig()))
    expect(run.gaps).toEqual([])
  })

  it('drops gaps whose source does not exist', () => {
    const run = runWithBaseline()
    const output = reviewOutput({ gaps: [{ kind: 'missing', source: 'AC-999', detail: '不存在的标准' }] })
    enforceReviewGaps(agent, run, 'review', profile('helios-review'), output, context(baseConfig()))
    expect(run.gaps).toEqual([])
    expect(output.output.findings.some(finding => finding.message.includes('AC-999'))).toBe(true)
  })

  it('ignores stages that are not the review', () => {
    const run = runWithBaseline()
    run.gaps = [{ id: 'GAP-001', kind: 'missing', severity: 'medium', source: 'AC-001', detail: '旧缺口', round: 1 }]
    enforceReviewGaps(agent, run, 'development', profile('helios-development'), reviewOutput(), context(baseConfig()))
    expect(run.gaps).toHaveLength(1)
  })
})

describe('project principles gate', () => {
  const rule = principleRuleSchema.parse({ id: 'no-dependency-changes', kind: 'forbidden-paths', paths: ['**/package.json'] })
  const changes = changeListSchema.parse({
    capturedAt: '2026-12-01T00:00:00.000Z',
    sets: [{
      sourcePath: '/repo',
      path: '/repo',
      isolated: false,
      base: 'main',
      files: [{ path: 'package.json', changeType: 'modified' }],
    }],
  })

  it('records a violation as a finding on the review', async () => {
    const run = runWithBaseline()
    run.principles = [rule]
    run.changes = changes
    const output = aggregated({ outcome: 'approved' })
    await enforcePrinciples(agent, run, 'review', profile('helios-review'), output, context(baseConfig()))
    expect(output.output.findings.some(finding => finding.message.includes('no-dependency-changes'))).toBe(true)
  })

  it('fails the review when the policy blocks', async () => {
    const run = runWithBaseline()
    run.principles = [rule]
    run.changes = changes
    await expect(enforcePrinciples(
      agent,
      run,
      'review',
      profile('helios-review'),
      aggregated({ outcome: 'approved' }),
      context(baseConfig({}, { enabled: true, onViolation: 'block', rules: [rule] })),
    )).rejects.toThrow(/no-dependency-changes/)
  })

  it('finds the interface document through the requirement package', async () => {
    const run = runWithBaseline()
    run.principles = [principleRuleSchema.parse({ id: 'interfaces-must-be-published', kind: 'publish-required' })]
    run.changes = changes
    run.spec = {
      sources: [{ kind: 'interface-doc', ref: 'https://example.feishu.cn/docx/abc', title: '', status: 'ok', reason: '', revision: '' }],
      metadata: {},
      sections: [],
      blankSections: [],
      decisionTables: 0,
      findings: [],
      checkedAt: '2026-12-01T00:00:00.000Z',
    }
    const output = aggregated({ outcome: 'approved' })
    await enforcePrinciples(agent, run, 'review', profile('helios-review'), output, context(baseConfig()))
    expect(output.output.findings.some(finding => finding.message.includes('interfaces-must-be-published'))).toBe(true)
  })

  it('does not judge anything without a real diff', async () => {
    const run = runWithBaseline()
    run.principles = [rule]
    const output = aggregated({ outcome: 'approved' })
    await enforcePrinciples(agent, run, 'review', profile('helios-review'), output, context(baseConfig()))
    expect(output.output.findings).toEqual([])
  })

  it('ignores stages that are not the review', async () => {
    const run = runWithBaseline()
    run.principles = [rule]
    run.changes = changes
    const output = aggregated({ outcome: 'completed' })
    await enforcePrinciples(agent, run, 'development', profile('helios-development'), output, context(baseConfig()))
    expect(output.output.findings).toEqual([])
  })

  it('does nothing when no principle is frozen into the run', async () => {
    const run = runWithBaseline()
    run.changes = changes
    const output = aggregated({ outcome: 'approved' })
    await enforcePrinciples(agent, run, 'review', profile('helios-review'), output, context(baseConfig()))
    expect(output.output.findings).toEqual([])
  })
})

describe('requirements checklist gate', () => {
  it('writes a host + reviewer checklist onto the run', () => {
    const run = withSpec(runWithBaseline())
    const output: AggregatedStageOutput = {
      output: stageOutputSchema.parse({
        outcome: 'completed',
        summary: 'requirements',
        artifact: '# 需求',
        acceptanceCriteria: [
          { id: 'AC-001', text: '登录成功跳转首页', status: 'pending' },
          { id: 'AC-002', text: '密码错误提示', status: 'pending' },
        ],
      }),
      warnings: [],
    }
    enforceRequirementsChecklist(agent, run, 'requirements', profile('helios-requirements'), output, context(baseConfig()))
    expect(run.qualityChecklist.some(item => item.owner === 'host')).toBe(true)
    expect(run.qualityChecklist.some(item => item.source === 'blank-section:接口设计')).toBe(true)
    expect(run.qualityChecklist.every(item => /^CHK-\d{3}$/.test(item.id))).toBe(true)
  })

  it('leaves the checklist empty when disabled', () => {
    const run = withSpec(runWithBaseline())
    const output = aggregated({ acceptanceCriteria: [] })
    enforceRequirementsChecklist(
      agent,
      run,
      'requirements',
      profile('helios-requirements'),
      output,
      context(baseConfig({ checklist: { enabled: false, maxItems: 20 } })),
    )
    expect(run.qualityChecklist).toEqual([])
  })
})

function withSpec(run: RunSnapshot): RunSnapshot {
  run.spec = {
    sources: [],
    metadata: {},
    sections: [],
    blankSections: ['接口设计'],
    decisionTables: 0,
    findings: [],
    checkedAt: '2026-12-01T00:00:00.000Z',
  }
  return run
}
