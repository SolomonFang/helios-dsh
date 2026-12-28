import { describe, expect, it } from 'vitest'
import { changeListSchema, planTaskSchema, stageOutputSchema, type ChangeFile } from '../src/domain.js'
import { assessRisk, missingRiskChecks, riskReasonText } from '../src/risk.js'
import { approvalTokenFor } from '../src/approval-token.js'
import { makeExecution, makeRun } from './helpers.js'

function delivery(file: Partial<ChangeFile> = {}) {
  const run = makeRun({ task: '调整按钮颜色', repositoryTargets: [{
    sourcePath: '/repo', path: '/wt', isolated: true, checkpointed: true, baseHead: 'base', deliveryHead: 'head',
  }] })
  run.changes = changeListSchema.parse({
    capturedAt: run.updatedAt, totalFiles: 1,
    sets: [{
      sourcePath: '/repo', path: '/wt', isolated: true, base: 'base', head: 'head', fileCount: 1,
      files: [{ path: 'ui/button.css', changeType: 'modified', diffPreview: { text: '-color: green;\n+color: blue;' }, ...file }],
    }],
  })
  return run
}

describe('adaptive delivery risk', () => {
  it('keeps critical signals across retries and invalidates the version when new ones are found', () => {
    const run = delivery({ path: 'migrations/001.sql' })
    run.status = 'waiting_approval'
    run.currentStage = 'testing'
    run.stages.testing = { status: 'waiting_approval', visits: 1, history: [makeExecution(1, { output: stageOutputSchema.parse({ outcome: 'passed', summary: 'ok', artifact: 'ok' }) })] }
    run.risk = assessRisk(run)
    const original = approvalTokenFor(run)
    delete run.changes
    expect(assessRisk(run)).toEqual({ level: 'L4', reasons: ['migration'] })
    run.task = 'verify payment'
    run.risk = assessRisk(run)
    expect(run.risk.reasons).toEqual(['money', 'migration'])
    expect(approvalTokenFor(run)).not.toBe(original)
  })

  it('requires exact tags, command evidence and no conflicting risk results', () => {
    const risk = { level: 'L4', reasons: ['access', 'money'] } as const
    const required = { ...risk, reasons: [...risk.reasons] }
    const check = { name: '[risk:money] rounding', status: 'passed', command: 'test', verification: { callId: 'a', tool: 'bash' } } as const
    expect(missingRiskChecks(required, [check])).toEqual(['access'])
    for (const invalid of [{ ...check, name: 'fake [risk:money]' }, { ...check, verification: undefined }, { ...check, command: '' }]) {
      expect(missingRiskChecks(required, [invalid])).toEqual(required.reasons)
    }
    expect(missingRiskChecks(required, [check, { ...check, status: 'skipped' }])).toEqual(required.reasons)
  })

  it('distinguishes presentation resources from logic and ignores unchanged context lines', () => {
    const run = delivery({ path: 'i18n/zh.json', diffPreview: { text: ' amount: 5\n-"保存"\n+"确认"' } })
    run.coverage = { cells: [{ end: 'permission', decision: 'no-change', reason: '不改权限' }] }
    expect(assessRisk(run)).toEqual({ level: 'L1', reasons: ['presentation'] })
    expect(assessRisk(delivery({ path: 'src/filters.tsx' }))).toEqual({ level: 'L2', reasons: ['local'] })
    expect(assessRisk(delivery({ path: 'src/locales/en.js' })).level).toBe('L2')
  })

  it('escalates planned scope before the diff and filters out baseline-only repositories', () => {
    const run = delivery()
    run.stages.requirements!.history.push(makeExecution(1, { output: stageOutputSchema.parse({
      outcome: 'completed', summary: 'ready', artifact: 'requirements', repositoryPaths: ['/repo'],
      repositoryRoles: [{ path: '/other', role: 'baseline' }],
    }) }))
    expect(assessRisk(run).level).toBe('L1')
    run.tasks.push(planTaskSchema.parse({ id: 'T001', title: '完善详情', ends: ['service'], repository: '/other' }))
    expect(assessRisk(run)).toEqual({ level: 'L3', reasons: ['repositories', 'contract'] })
    run.coverage = { cells: [{ end: 'ddl', decision: 'change', reason: 'create index' }] }
    expect(assessRisk(run)).toEqual({ level: 'L4', reasons: ['migration'] })
    run.tasks[0]!.ends.push('permission')
    run.tasks[0]!.detail = '检查金额'
    delete run.changes
    expect(assessRisk(run)).toEqual({ level: 'L4', reasons: ['access', 'money', 'migration'] })
  })

  it('uses requirements and only outputs stable reason keys even if diff evidence is withheld', () => {
    const run = delivery({ path: '.env.local', diffPreview: { reason: 'sensitive' } })
    run.task = 'Change API response: paymentAmount and access permissions'
    const before = structuredClone(run)
    expect(assessRisk(run)).toEqual({ level: 'L4', reasons: ['sensitive', 'access', 'money'] })
    expect(run).toEqual(before)
    expect(assessRisk(run)).toEqual(assessRisk(before))
  })

  it.each<[Partial<ChangeFile>, string]>([
    [{ changeType: 'renamed', fromPath: 'src/auth/roles.ts' }, 'access'],
    [{ path: 'db/v2.sql' }, 'migration'],
    [{ diffPreview: { text: '+ALTER TABLE orders ADD code text' } }, 'migration'],
    [{ diffPreview: { text: '-const oldAmount = 4' } }, 'money'],
    [{ path: 'openapi/v3.yaml' }, 'contract'],
    [{ diffPreview: { reason: 'sensitive' } }, 'sensitive'],
    [{ diffPreview: { text: '+color', truncated: true } }, 'incomplete'],
    [{ binary: true }, 'incomplete'],
  ])('evaluates path, changed lines and diff availability: %j', (file, reason) => {
    expect(assessRisk(delivery(file)).reasons).toEqual([reason])
  })

  it('does not infer low risk from missing, stale, partial, or failed diffs', () => {
    expect(assessRisk(makeRun({ task: '调整表单样式' }))).toEqual({ level: 'L3', reasons: ['incomplete'] })
    for (const patch of [{ head: 'stale' }, { base: 'obsolete' }, { fileCount: 50 }, { error: 'failed' }, { truncated: true }]) {
      const run = delivery()
      Object.assign(run.changes!.sets[0]!, patch)
      expect(assessRisk(run)).toEqual({ level: 'L3', reasons: ['incomplete'] })
    }
  })

  it('keeps test-only error copy from escalating the production access risk', () => {
    const testFile = delivery({
      path: 'src/__tests__/deduct-info.test.js',
      diffPreview: { text: '+expect(message).toBe("无权限")\n+expect(message).toBe("登录已过期")' },
    })
    expect(assessRisk(testFile)).toEqual({ level: 'L2', reasons: ['local'] })
    const production = delivery({
      path: 'src/service.js',
      diffPreview: { text: '+if (!allowed) throw new Error("无权限")' },
    })
    expect(assessRisk(production)).toEqual({ level: 'L4', reasons: ['access'] })
  })

  it('localizes stable keys without echoing unknown values', () => {
    expect(riskReasonText('migration', 'zh')).toContain('迁移')
    expect(riskReasonText('migration', 'en')).toContain('migration')
    expect(riskReasonText('__proto__', 'zh')).toBe('未知风险因素')
    expect(riskReasonText('constructor', 'en')).toBe('Unknown risk factor')
  })
})
