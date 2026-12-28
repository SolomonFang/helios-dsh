import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it, vi } from 'vitest'
import { contractSummary, evaluateContract } from '../src/contract.js'
import { contractSchema, stageOutputSchema } from '../src/domain.js'
import { makeExecution, makeRun, stageReply, startTestRun } from './helpers.js'

const table = (rows: Array<{ when: Record<string, string>; then: string }>) => contractSchema.parse({
  dimensions: [
    { id: 'entry', name: '入口', values: ['cn', 'intl', 'generic'] },
    { id: 'page', name: '页面', values: ['ledger', 'bill'] },
  ],
  rows,
})

const row = (entry: string, page: string, then = 'ok') => ({ when: { entry, page }, then })

describe('contract evaluation', () => {
  it('accepts a complete table', () => {
    const contract = table([
      row('cn', 'ledger'), row('cn', 'bill'),
      row('intl', 'ledger'), row('intl', 'bill'),
      row('generic', 'ledger'), row('generic', 'bill'),
    ])
    const result = evaluateContract(contract)
    expect(result.totalCells).toBe(6)
    expect(result.undefinedCells).toEqual([])
    expect(result.findings.filter(finding => finding.severity === 'high')).toEqual([])
  })

  it('lists every missing combination with its labels', () => {
    const contract = table([row('cn', 'ledger'), row('intl', 'bill')])
    const result = evaluateContract(contract)
    expect(result.totalCells).toBe(6)
    expect(result.undefinedCells).toHaveLength(4)
    expect(result.undefinedCells[0]).toContain('入口=')
    expect(result.findings.some(finding => finding.message.includes('未定义组合'))).toBe(true)
  })

  it('rejects a row that leaves a dimension unassigned or uses an unknown value', () => {
    const missing = evaluateContract(table([{ when: { entry: 'cn' }, then: 'ok' }]))
    expect(missing.findings.some(finding => finding.message.includes('未覆盖维度'))).toBe(true)
    const unknown = evaluateContract(table([{ when: { entry: 'cn', page: 'receipt' }, then: 'ok' }]))
    expect(unknown.findings.some(finding => finding.message.includes('未声明的取值'))).toBe(true)
  })

  it('flags duplicate rows and duplicate dimension ids', () => {
    const duplicateRow = evaluateContract(table([row('cn', 'ledger'), row('cn', 'ledger')]))
    expect(duplicateRow.findings.some(finding => finding.message.includes('重复规则'))).toBe(true)
    const duplicateDimension = contractSchema.parse({
      dimensions: [
        { id: 'a', name: 'A', values: ['x', 'y'] },
        { id: 'a', name: 'A again', values: ['x', 'y'] },
      ],
      rows: [],
    })
    expect(evaluateContract(duplicateDimension).findings.some(finding => finding.message.includes('维度 id 重复'))).toBe(true)
  })


  it('finds the two gaps in the er-1002 style table', () => {
    const contract = contractSchema.parse({
      dimensions: [
        { id: 'cn', name: '国内入口', values: ['on', 'off'] },
        { id: 'intl', name: '国外入口', values: ['on', 'off'] },
        { id: 'generic', name: '通用入口', values: ['on', 'off'] },
      ],
      rows: [
        { when: { cn: 'on', intl: 'off', generic: 'off' }, then: '不显示 tab' },
        { when: { cn: 'off', intl: 'on', generic: 'off' }, then: '不显示 tab' },
        { when: { cn: 'on', intl: 'off', generic: 'on' }, then: '不显示 tab' },
        { when: { cn: 'off', intl: 'on', generic: 'on' }, then: '不显示 tab' },
        { when: { cn: 'on', intl: 'on', generic: 'off' }, then: '显示国内、国外 tab' },
        { when: { cn: 'on', intl: 'on', generic: 'on' }, then: '显示国内、国外 tab，通用入口两边都展示' },
      ],
    })
    const result = evaluateContract(contract)
    expect(result.totalCells).toBe(8)
    expect(result.undefinedCells).toEqual([
      '国内入口=off 且 国外入口=off 且 通用入口=on',
      '国内入口=off 且 国外入口=off 且 通用入口=off',
    ])
  })

  it('caps undefined cells and reports truncation', () => {
    const values = Array.from({ length: 30 }, (_, index) => 'v' + index)
    const contract = contractSchema.parse({
      dimensions: [
        { id: 'big', name: '大', values },
        { id: 'small', name: '小', values },
      ],
      rows: [],
    })
    const result = evaluateContract(contract)
    expect(result.undefinedCells).toHaveLength(100)
    expect(result.truncated).toBe(true)
    expect(result.domainTruncated).toBe(false)
  })

  it('marks a Cartesian domain above the verification cap as incomplete', () => {
    const values = Array.from({ length: 30 }, (_, index) => 'v' + index)
    const contract = contractSchema.parse({
      dimensions: [
        { id: 'a', name: 'A', values },
        { id: 'b', name: 'B', values },
        { id: 'c', name: 'C', values },
      ],
      rows: [],
    })
    expect(evaluateContract(contract).domainTruncated).toBe(true)
  })

  it('summarises dimensions, rows and gaps', () => {
    const contract = table([row('cn', 'ledger')])
    const evaluated = { ...contract, undefinedCells: evaluateContract(contract).undefinedCells }
    expect(contractSummary(evaluated)).toBe('2 个维度 · 1 条规则 · 5 个未定义组合')
  })
})

describe('contract in stage output', () => {
  it('is accepted by the stage output schema', () => {
    const parsed = stageOutputSchema.parse({
      outcome: 'completed',
      summary: 'done',
      artifact: '# done',
      contract: table([]).dimensions ? { dimensions: table([]).dimensions, rows: [] } : undefined,
    })
    expect(parsed.contract?.dimensions).toHaveLength(2)
    expect(parsed.contract?.undefinedCells).toEqual([])
  })
})
describe('contract ownership', () => {
  it('rejects a later stage that redefines the requirements contract', async () => {
    const { validateEvidence } = await import('../src/runner.js')
    const run = makeRun({ currentStage: 'design' })
    const requirements = run.stages.requirements
    if (!requirements) throw new Error('requirements stage is required')
    requirements.visits = 1
    requirements.status = 'completed'
    requirements.history = [makeExecution(1, {
      output: stageOutputSchema.parse({
        outcome: 'completed',
        summary: 'requirements',
        artifact: '# requirements',
        contract: table([row('cn', 'ledger')]),
      }),
    })]
    const designOutput = stageOutputSchema.parse({
      outcome: 'completed',
      summary: 'design',
      artifact: '# design',
      contract: table([row('cn', 'ledger')]),
    })
    expect(() => validateEvidence(run, 'design', 'helios-design', designOutput)).toThrow(/must not redefine/)
  })
})

describe('contract aggregation', () => {
  it('deduplicates identical contracts and warns on duplicates', async () => {
    const { aggregateRepositoryOutputs } = await import('../src/aggregate.js')
    const contract = table([row('cn', 'ledger')])
    const execution = (sourcePath: string, withContract: boolean) => ({
      sourcePath,
      path: sourcePath,
      isolated: false,
      status: 'completed' as const,
      startedAt: '2026-12-01T00:00:00.000Z',
      output: {
        outcome: 'completed',
        summary: sourcePath,
        artifact: sourcePath,
        findings: [],
        checks: [],
        repositoryPaths: [],
        acceptanceCriteria: [],
        ...(withContract ? { contract } : {}),
      },
    })
    const single = aggregateRepositoryOutputs([execution('/a', true), execution('/b', false)])
    expect(single.output.contract?.dimensions).toHaveLength(2)
    const duplicate = aggregateRepositoryOutputs([execution('/a', true), execution('/b', true)])
    expect(duplicate.warnings.some(warning => warning.includes('决策表'))).toBe(true)
  })
})
describe('contract at run time', () => {
  it.skipIf(process.platform === 'win32')('evaluates gaps and records findings', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { HeliosService } = await import('../src/runner.js')
    const root = mkdtempSync(join(tmpdir(), 'helios-contract-run-'))
    const workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
    writeFileSync(join(workspace, '.helios.yml'), [
      'workflows:',
      '  one-shot:',
      '    entry: requirements',
      '    stages:',
      '      requirements:',
      '        agent: requirements',
      '        outcomes: [completed]',
      '        on: { completed: "@complete" }',
    ].join('\n'))
    const agent = { session: { id: 'session-contract', header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('subagents', {
      rootOf: () => agent,
      startActivation: async () => ({
        childId: 'child-contract',
        result: Promise.resolve({
          stopReason: 'completed',
          output: stageReply({
            outcome: 'completed',
            summary: '需求完成',
            artifact: '# 需求',
            acceptanceCriteria: [{ id: 'AC-001', text: '按入口显示 tab', status: 'pending' }],
            contract: {
              dimensions: [{ id: 'entry', name: '入口', values: ['cn', 'intl', 'generic'] }],
              rows: [{ when: { entry: 'cn' }, then: '显示国内 tab' }, { when: { entry: 'intl' }, then: '不显示 tab' }],
            },
          }),
        }),
        dispose: async () => {},
      }),
    } as unknown as Context['subagents'])
    const service = new HeliosService(ctx, { isolationEnabled: () => false })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const started = await startTestRun(service, agent, '按入口显示 tab', 'one-shot')
      let run = await service.get(agent, started.id)
      for (let attempt = 0; attempt < 200 && run.status !== 'completed'; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 10))
        run = await service.get(agent, started.id)
      }
      expect(run.status).toBe('completed')
      const output = run.stages.requirements?.history[0]?.output
      expect(output?.contract?.undefinedCells).toEqual(['入口=generic'])
      expect(output?.findings.some(finding => finding.message.includes('未定义组合'))).toBe(true)
      expect(run.preflight?.warnings.some(warning => warning.includes('未定义组合'))).toBe(true)
      expect(run.clarifications).toHaveLength(1)
      expect(run.clarifications[0]?.default).toBe('显示国内 tab')
    } finally {
      warn.mockRestore()
      await service.close()
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      rmSync(root, { recursive: true, force: true })
    }
  })
})
describe('contract gate failures', () => {
  it.skipIf(process.platform === 'win32')('pauses instead of accepting a rule with an unassigned dimension', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { HeliosService } = await import('../src/runner.js')
    const root = mkdtempSync(join(tmpdir(), 'helios-contract-invalid-'))
    const workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
    writeFileSync(join(workspace, '.helios.yml'), [
      'workflows:',
      '  one-shot:',
      '    entry: requirements',
      '    stages:',
      '      requirements:',
      '        agent: requirements',
      '        outcomes: [completed]',
      '        on: { completed: "@complete" }',
    ].join('\n'))
    const agent = { session: { id: 'session-contract-invalid', header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('subagents', {
      rootOf: () => agent,
      startActivation: async () => ({
        childId: 'child-contract-invalid',
        result: Promise.resolve({
          stopReason: 'completed',
          output: stageReply({
            outcome: 'completed', summary: '需求完成', artifact: '# 需求',
            acceptanceCriteria: [{ id: 'AC-001', text: '按入口显示 tab', status: 'pending' }],
            contract: {
              dimensions: [
                { id: 'entry', name: '入口', values: ['cn', 'intl'] },
                { id: 'page', name: '页面', values: ['ledger', 'bill'] },
              ],
              rows: [{ when: { entry: 'cn' }, then: '显示国内 tab' }],
            },
          }),
        }),
        dispose: async () => {},
      }),
    } as unknown as Context['subagents'])
    const service = new HeliosService(ctx, { isolationEnabled: () => false })
    try {
      const started = await startTestRun(service, agent, '按入口显示 tab', 'one-shot')
      let run = await service.get(agent, started.id)
      for (let attempt = 0; attempt < 200 && run.status === 'running'; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 10))
        run = await service.get(agent, started.id)
      }
      expect(run.status).toBe('paused')
      expect(run.error).toContain('决策表契约无效')
      expect(run.error).toContain('未覆盖维度')
    } finally {
      await service.close()
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('clarifications', () => {
  it('proposes the nearest defined behaviour as the default', async () => {
    const { buildClarifications } = await import('../src/clarify.js')
    const contract = contractSchema.parse({
      dimensions: [
        { id: 'cn', name: '国内入口', values: ['on', 'off'] },
        { id: 'intl', name: '国外入口', values: ['on', 'off'] },
        { id: 'generic', name: '通用入口', values: ['on', 'off'] },
      ],
      rows: [
        { when: { cn: 'on', intl: 'off', generic: 'off' }, then: '不显示 tab' },
        { when: { cn: 'off', intl: 'on', generic: 'off' }, then: '不显示 tab' },
        { when: { cn: 'on', intl: 'off', generic: 'on' }, then: '不显示 tab' },
        { when: { cn: 'off', intl: 'on', generic: 'on' }, then: '不显示 tab' },
        { when: { cn: 'on', intl: 'on', generic: 'off' }, then: '显示国内、国外 tab' },
        { when: { cn: 'on', intl: 'on', generic: 'on' }, then: '显示国内、国外 tab，通用入口两边都展示' },
      ],
    })
    const evaluation = evaluateContract(contract)
    const clarifications = buildClarifications(contract, evaluation, 'zh')
    expect(clarifications).toHaveLength(2)
    expect(clarifications[0]?.id).toBe('CL-1')
    expect(clarifications[0]?.question).toContain('国内入口=off')
    expect(clarifications[0]?.default).toBe('不显示 tab')
    expect(clarifications[0]?.options).toContain('不显示 tab')
  })

  it('records listed choices and formats non-default answers for rework', async () => {
    const { applyClarificationAnswers, buildClarifications, clarificationPayload, formatClarificationFeedback } = await import('../src/clarify.js')
    const contract = contractSchema.parse({
      dimensions: [{ id: 'entry', name: '入口', values: ['a', 'b'] }],
      rows: [{ when: { entry: 'a' }, then: '显示' }],
    })
    const clarifications = buildClarifications(contract, evaluateContract(contract), 'zh')
    const item = clarifications[0]!
    const alternative = item.options.find(option => option !== item.default)!
    const payload = clarificationPayload(clarifications, { [item.id]: alternative })
    expect(applyClarificationAnswers(clarifications, payload)).toEqual([item.id])
    expect(item).toMatchObject({ status: 'answered', answer: alternative })
    expect(formatClarificationFeedback(clarifications, 'zh')).toContain(`${item.id}: ${alternative}`)
  })

  it('rejects missing or unlisted clarification answers without partial mutation', async () => {
    const { applyClarificationAnswers, buildClarifications } = await import('../src/clarify.js')
    const contract = contractSchema.parse({
      dimensions: [{ id: 'entry', name: '入口', values: ['a', 'b'] }],
      rows: [{ when: { entry: 'a' }, then: '显示' }],
    })
    const clarifications = buildClarifications(contract, evaluateContract(contract), 'zh')
    expect(() => applyClarificationAnswers(clarifications, '{}')).toThrow(/requires one of its listed options/)
    expect(() => applyClarificationAnswers(clarifications, '{"CL-1":"invented"}')).toThrow(/requires one of its listed options/)
    expect(() => applyClarificationAnswers(clarifications, '{"CL-1":"显示","CL-99":"invented"}')).toThrow(/Unknown clarification ID/)
    expect(clarifications[0]).toMatchObject({ status: 'assumed', answer: '' })
  })

  it('limits the number of questions', async () => {
    const { buildClarifications } = await import('../src/clarify.js')
    const contract = contractSchema.parse({
      dimensions: [{ id: 'entry', name: '入口', values: ['a', 'b', 'c', 'd', 'e'] }],
      rows: [{ when: { entry: 'a' }, then: 'A' }],
    })
    const clarifications = buildClarifications(contract, evaluateContract(contract), 'zh', 3)
    expect(clarifications).toHaveLength(3)
  })
})

describe('G1 requirement for contracts', () => {
  it('rejects a completed requirements stage without a contract when the PRD has decision tables', async () => {
    const { validateEvidence } = await import('../src/runner.js')
    const { makeRun } = await import('./helpers.js')
    const spec = {
      sources: [],
      metadata: {},
      sections: [],
      blankSections: [],
      decisionTables: 1,
      findings: [],
      checkedAt: '2026-12-01T00:00:00.000Z',
    }
    const run = makeRun({ spec })
    const criterion = [{ id: 'AC-001', text: 't', status: 'pending' as const, evidence: [] }]
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', {
      outcome: 'completed', summary: 's', artifact: 'a', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: criterion,
    })).toThrow(/decision table/i)
    expect(() => validateEvidence(run, 'requirements', 'helios-requirements', {
      outcome: 'completed', summary: 's', artifact: 'a', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: criterion,
      contract: { dimensions: [{ id: 'entry', name: '入口', values: ['a', 'b'] }], rows: [], invariants: [], undefinedCells: [] },
    })).not.toThrow()
  })
})
