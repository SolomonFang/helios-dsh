import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stageArtifactPath, stageContextArtifactPath, writeRunContextArtifact, writeStageArtifact } from '../src/artifacts.js'
import { changeListSchema, stageOutputSchema, type RunSnapshot } from '../src/domain.js'
import { buildStagePrompt } from '../src/prompt.js'
import { missingRiskChecks } from '../src/risk.js'
import { bindPassedChecksToHost } from '../src/execution-evidence.js'
import { makeExecution, makeRun } from './helpers.js'

const target = { sourcePath: '/repo', path: '/wt', checkpointed: true, isolated: true, baseHead: 'base', deliveryHead: 'head' }
const prompt = (run: RunSnapshot, stage = 'testing', language: 'en' | 'zh' = 'en') =>
  buildStagePrompt(run, stage, run.agents[run.workflow.stages[stage]!.agent]!, target, language)

function local(path = 'style.css') {
  const run = makeRun({ task: 'Change the color', currentStage: 'testing', repositoryTargets: [target] })
  run.changes = changeListSchema.parse({
    capturedAt: run.updatedAt, totalFiles: 1,
    sets: [{ sourcePath: '/repo', path: '/wt', isolated: true, base: 'base', head: 'head', fileCount: 1,
      files: [{ path, changeType: 'modified', diffPreview: { text: '+color: blue;' } }] }],
  })
  return run
}

it('pins the active attempt across batches but ignores completed and failed attempts', () => {
  const run = local()
  expect(prompt(run)).toContain('Risk for this attempt L1')
  run.risk = { level: 'L2', reasons: ['local'] }
  const attempt = makeExecution(1, { status: 'running', endedAt: undefined, risk: { level: 'L4', reasons: ['money'] } })
  run.stages.testing!.history.push(attempt)
  expect(prompt(run)).toContain('[risk:money]')
  expect(prompt(run)).not.toContain('[risk:access]')
  for (const status of ['completed', 'failed'] as const) {
    attempt.status = status
    expect(prompt(run)).toContain('Risk for this attempt L2')
    expect(prompt(run)).not.toContain('[risk:money]')
  }
})

it('treats incomplete evidence independently of contract and repository scope', () => {
  const run = makeRun({ task: 'Change labels', repositoryTargets: [target] })
  const partial = prompt(run, 'requirements', 'zh')
  expect(partial).toContain('本次执行风险 L3')
  expect(partial).toContain('证据不足不代表跨仓')
  expect(partial).not.toContain('契约兼容性')
  run.task = 'Update the API response'
  run.repositoryTargets.push({ ...target, sourcePath: '/peer', path: '/peer-wt', deliveryBase: 'new-base', deliveryHead: 'peer-version' })
  const scoped = prompt(run, 'review')
  expect(scoped).toContain('contract compatibility')
  expect(scoped).toContain('"base":"new-base","delivery":"peer-version"')
  expect(scoped).toContain('"repository":"/repo"')
  expect(scoped).toContain('actual diff')
})

it('gives distinct instructions per stage, in both languages, while retaining role boundaries', () => {
  const run = local()
  run.role = 'frontend'
  for (const risk of [
    { level: 'L1', reasons: ['presentation'] }, { level: 'L2', reasons: ['local'] },
    { level: 'L3', reasons: ['contract'] }, { level: 'L4', reasons: ['sensitive'] },
  ] as const) {
    run.risk = { level: risk.level, reasons: [...risk.reasons] }
    for (const language of ['en', 'zh'] as const) {
      const focus = Object.keys(run.stages).map(stage => {
        const text = prompt(run, stage, language)
        expect(text).toContain(language === 'zh' ? '当前用户角色：前端' : 'Current user role: Frontend')
        return text.split('\n\n---\n\n').find(part => part.startsWith(language === 'zh' ? '本次执行风险' : 'Risk for this attempt'))
      })
      expect(focus).not.toContain(undefined)
      expect(new Set(focus).size).toBe(5)
    }
  }
})

it('scopes frontend contract and access risks to the supplied mock', () => {
  const run = local()
  run.role = 'frontend'
  run.risk = { level: 'L4', reasons: ['access', 'contract'] }
  const text = prompt(run, 'testing', 'zh')
  expect(text).toContain('前端角色只核对页面调用与接口消费契约')
  expect(text).toContain('未给 Mock 时只澄清前端必需契约')
  expect(text).toContain('前端 Mock 测试就是本次接口验收依据')
  expect(text).toContain('不得检查或推断服务端鉴权实现')
  expect(text).not.toContain('对照调用方与提供方的字段、错误码和契约兼容性')

  run.role = 'fullstack'
  expect(prompt(run, 'testing', 'zh')).toContain('对照调用方与提供方的字段、错误码和契约兼容性')
})

it('describes an executable Host-bound check for every applicable risk in a custom testing stage', () => {
  const run = makeRun({ task: 'Create table for payments and login', repositoryTargets: [target] })
  run.risk = { level: 'L4', reasons: ['access', 'money', 'migration', 'sensitive'] }
  run.workflow.stages.qa = { ...run.workflow.stages.review!, kind: 'testing' }
  const text = prompt(run, 'qa')
  for (const expected of ['across the run', 'positive and negative', 'rollback', 'synthetic data', 'exact command', 'verification', 'failed, warning or skipped']) {
    expect(text).toContain(expected)
  }
  expect(prompt(run, 'qa', 'zh')).toContain('宿主按命令匹配成功调用')
  expect(prompt(run, 'design')).not.toContain('exact command')
  const names = [...text.matchAll(/\[risk:\w+\]/g)].map(match => match[0])
  expect(names.sort()).toEqual(['[risk:access]', '[risk:migration]', '[risk:money]', '[risk:sensitive]'])
  const checks = names.map(name => ({ name: `${name} regression`, status: 'passed', command: `test-suite ${name.slice(6, -1)}` }))
  const output = stageOutputSchema.parse({ outcome: 'passed', artifact: 'results', summary: 'ok', checks })
  expect(missingRiskChecks(run.risk, output.checks)).toHaveLength(4)
  bindPassedChecksToHost(output, checks.flatMap(({ command }, i) => [
    { type: 'tool/call', data: { name: 'bash', callId: String(i), arguments: JSON.stringify({ command }) } },
    { type: 'tool/result', data: { message: { toolCallId: String(i), isError: false } } },
  ]))
  expect(missingRiskChecks(run.risk, output.checks)).toEqual([])
})

describe('recoverable excerpts', () => {
  let home: string
  const prefix = join(tmpdir(), 'helios-risk-prompt-')
  beforeEach(() => {
    home = mkdtempSync(prefix)
    vi.stubEnv('DSH_HOME', home)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    if (resolve(home).startsWith(prefix) && home.length === prefix.length + 6) rmSync(home, { recursive: true, force: true })
  })

  const prose = `${'x'.repeat(1200)}MEDIUM${'x'.repeat(1300)}STANDARD${'x'.repeat(2200)}TAIL`
  function handoff(path?: string) {
    const run = local(path)
    run.stages.requirements!.history.push(makeExecution(1, { output: stageOutputSchema.parse({
      outcome: 'completed', artifact: prose, summary: 'scope',
      findings: Array.from({ length: 6 }, (_, i) => ({ severity: 'high', message: `${'f'.repeat(800)}finding-${i}` })),
      checks: [
        ...Array.from({ length: 5 }, (_, i) => ({ status: 'warning', name: `warn-${i}`, output: 'w'.repeat(900) })),
        { name: 'layout', status: 'skipped' }, { name: 'lint', status: 'passed' },
      ],
      acceptanceCriteria: [{ id: 'AC-001', text: 'Check the requested color', status: 'pending' }],
    }) }))
    run.feedback = `${'f'.repeat(25000)}feedback-tail`
    run.externalContext = { command: '', status: 'ok', reason: '', text: `${'c'.repeat(600)}CTX-MEDIUM${'c'.repeat(450)}CTX-STANDARD`, fetchedAt: run.updatedAt }
    return run
  }

  it('shortens only recoverable prose, not feedback, acceptance, findings or actionable checks', async () => {
    const first = handoff()
    await writeStageArtifact(first.id, 'requirements', 1, prose)
    await writeRunContextArtifact(first)
    const l1 = prompt(first)
    const l2 = prompt(handoff('src/form.ts'))
    const l3 = prompt(handoff('src/api.ts'))
    expect(l1.length).toBeLessThan(l2.length)
    expect(l2.length).toBeLessThan(l3.length)
    expect(l1).not.toContain('MEDIUM')
    expect(l2).toContain('MEDIUM')
    expect(l2).toContain('CTX-MEDIUM')
    expect(l2).not.toContain('STANDARD')
    expect(l3).toContain('STANDARD')
    for (const text of [l1, l2, l3]) {
      for (const token of ['feedback-tail', 'AC-001: Check the requested color', 'finding-5', 'warn-4', 'layout [skipped]', 'lint [passed]', stageArtifactPath(first.id, 'requirements', 1)]) {
        expect(text).toContain(token)
      }
      expect(text).not.toContain('TAIL')
    }
    expect(l1).toContain(stageContextArtifactPath(first.id))
  })

  it('keeps full body and context for missing, stale or non-regular files', () => {
    const run = handoff()
    const path = stageArtifactPath(run.id, 'requirements', 1)
    expect(prompt(run)).toContain('TAIL')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, 'y'.repeat(prose.length))
    mkdirSync(stageContextArtifactPath(run.id))
    const text = prompt(run)
    expect(text).toContain('TAIL')
    expect(text).toContain('CTX-STANDARD')
    expect(text).not.toContain(path)
    expect(text).not.toContain(stageContextArtifactPath(run.id))
  })
})
