import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clarificationSchema, planTaskSchema, stageOutputSchema, type RepositoryTarget, type RunSnapshot } from '../src/domain.js'
import { stageArtifactPath, stageContextArtifactPath, writeRunContextArtifact } from '../src/artifacts.js'
import { buildStagePrompt } from '../src/prompt.js'
import { makeExecution, makeRun } from './helpers.js'

const target: RepositoryTarget = { sourcePath: '/repo', path: '/repo', isolated: false }
const criteria = [{ id: 'AC-001', text: 'the delivered behavior works', status: 'pending' as const }]

function output(overrides: Record<string, unknown>) {
  return stageOutputSchema.parse({
    outcome: 'completed',
    summary: 'summary',
    artifact: '# artifact',
    ...overrides,
  })
}

function stage(attempt: number, endedAt: string, value: ReturnType<typeof output>) {
  return {
    visits: attempt,
    status: 'completed' as const,
    history: [makeExecution(attempt, { endedAt, output: value })],
  }
}

function placeArtifacts(run: RunSnapshot, artifacts: Array<[string, number, string]>): void {
  for (const [stageId, attempt, text] of artifacts) {
    const path = stageArtifactPath(run.id, stageId, attempt)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
}

describe('stage handoff prompt', () => {
  let root = ''
  let previousHome: string | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-prompt-'))
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
  })

  afterEach(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  })

  it('sends the review handoff and only a compact index for older artifacts', () => {
    const requirementsArtifact = `# requirements\n${'REQUIREMENTS_BODY '.repeat(500)}REQUIREMENTS_TAIL`
    const developmentArtifact = `# development\n${'DEVELOPMENT_BODY '.repeat(500)}DEVELOPMENT_TAIL`
    const reviewArtifact = `# review\n${'REVIEW_BODY '.repeat(500)}REVIEW_TAIL`
    const requirements = output({
      summary: 'REQUIREMENTS_SUMMARY',
      artifact: requirementsArtifact,
      acceptanceCriteria: criteria,
      repositoryPaths: ['/repo'],
      repositoryRoles: [{ path: '/repo', role: 'change' }],
    })
    const development = output({
      summary: 'DEVELOPMENT_SUMMARY',
      artifact: developmentArtifact,
      checks: [{ name: 'old dev check', status: 'failed', command: 'OLD_FAILED_DEV_COMMAND', output: 'OLD_FAILED_DEV_OUTPUT' }],
    })
    const review = output({
      outcome: 'changes_requested',
      summary: 'REVIEW_SUMMARY',
      artifact: reviewArtifact,
      findings: [{ severity: 'high', message: 'BLOCKING_FINDING', file: 'src/a.ts', line: 7 }],
      checks: [
        { name: 'failed check', status: 'failed', command: 'FAILED_COMMAND_TOKEN', output: 'FAILED_OUTPUT_TOKEN' },
        { name: 'warning check', status: 'warning', command: 'WARNING_COMMAND_TOKEN', output: 'WARNING_OUTPUT_TOKEN' },
        { name: 'passed check', status: 'passed', command: 'PASSED_COMMAND_TOKEN', output: 'PASSED_OUTPUT_TOKEN' },
        { name: 'skipped check', status: 'skipped', command: 'SKIPPED_COMMAND_TOKEN', output: 'SKIPPED_OUTPUT_TOKEN' },
      ],
    })
    const base = makeRun()
    const run = makeRun({
      currentStage: 'development',
      repositoryTargets: [target],
      stages: {
        ...base.stages,
        requirements: stage(1, '2026-12-01T00:02:00.000Z', requirements),
        development: stage(1, '2026-12-01T00:04:00.000Z', development),
        review: stage(1, '2026-12-01T00:06:00.000Z', review),
      },
    })
    placeArtifacts(run, [
      ['requirements', 1, requirementsArtifact],
      ['development', 1, developmentArtifact],
      ['review', 1, reviewArtifact],
    ])

    const prompt = buildStagePrompt(run, 'development', run.agents.development!, target, 'zh')

    expect(prompt).toContain('上游阶段 review 的交接产物（outcome=changes_requested）')
    expect(prompt).toContain('REVIEW_BODY')
    expect(prompt).toContain('BLOCKING_FINDING')
    expect(prompt).toContain('FAILED_COMMAND_TOKEN')
    expect(prompt).toContain('WARNING_COMMAND_TOKEN')
    expect(prompt).toContain('检查汇总：共 4 项，通过 1，失败 1，警告 1，跳过 1。')

    // Older artifacts keep their outcome, summary and path, but not a second
    // full excerpt or their full command history.
    expect(prompt).toContain('REQUIREMENTS_SUMMARY')
    expect(prompt).toContain('DEVELOPMENT_SUMMARY')
    expect(prompt).toContain('requirements-1.md')
    expect(prompt).toContain('development-1.md')
    expect(prompt).not.toContain('REQUIREMENTS_BODY')
    expect(prompt).not.toContain('DEVELOPMENT_BODY')
    expect(prompt).not.toContain('OLD_FAILED_DEV_COMMAND')
    expect(prompt).not.toContain('PASSED_COMMAND_TOKEN')
    expect(prompt).not.toContain('SKIPPED_COMMAND_TOKEN')
    expect(prompt).not.toContain('REVIEW_TAIL')
  })

  it('hands development, not an approval-only review, to testing', () => {
    const requirements = output({ artifact: '# requirements', acceptanceCriteria: criteria })
    const development = output({ summary: 'DEVELOPMENT_SUMMARY', artifact: '# development\nDEVELOPMENT_BODY', checks: [] })
    const review = output({ outcome: 'approved', summary: 'REVIEW_SUMMARY', artifact: '# review\nREVIEW_BODY' })
    const base = makeRun()
    const run = makeRun({
      currentStage: 'testing',
      repositoryTargets: [target],
      stages: {
        ...base.stages,
        requirements: stage(1, '2026-12-01T00:02:00.000Z', requirements),
        development: stage(1, '2026-12-01T00:04:00.000Z', development),
        review: stage(1, '2026-12-01T00:06:00.000Z', review),
      },
    })
    placeArtifacts(run, [
      ['requirements', 1, '# requirements'],
      ['development', 1, '# development\nDEVELOPMENT_BODY'],
      ['review', 1, '# review\nREVIEW_BODY'],
    ])

    const prompt = buildStagePrompt(run, 'testing', run.agents.testing!, target, 'zh')

    expect(prompt).toContain('上游阶段 development 的交接产物（outcome=completed）')
    expect(prompt).toContain('DEVELOPMENT_BODY')
    expect(prompt).toContain('REVIEW_SUMMARY')
    expect(prompt).toContain('review-1.md')
    expect(prompt).not.toContain('REVIEW_BODY')
  })

  it('hands the approved task breakdown to later stages as data', () => {
    const run = makeRun()
    run.stages.requirements?.history.push(makeExecution(1, {
      output: output({
        acceptanceCriteria: criteria,
        repositoryPaths: ['/repo'],
        repositoryRoles: [{ path: '/repo', role: 'change' }],
      }),
    }))
    run.tasks = [
      planTaskSchema.parse({ id: 'T001', title: '实现登录接口', acceptance: ['AC-001'], ends: ['service'] }),
      planTaskSchema.parse({ id: 'T002', title: '补齐错误提示', dependsOn: ['T001'] }),
    ]

    const development = buildStagePrompt(run, 'development', run.agents.development!, target, 'zh')
    expect(development).toContain('已批准的任务清单')
    expect(development).toContain('T001 [AC-001]: 实现登录接口')
    expect(development).toContain('T002: 补齐错误提示 (after T001)')

    // The design owns the breakdown, so it never receives it as upstream data.
    const design = buildStagePrompt(run, 'design', run.agents.design!, target, 'zh')
    expect(design).not.toContain('已批准的任务清单')
  })

  it('scopes a batch prompt to its own criteria and tasks', () => {
    const run = makeRun()
    run.stages.requirements?.history.push(makeExecution(1, {
      output: output({
        acceptanceCriteria: [
          { id: 'AC-001', text: 'first behavior works', status: 'pending' },
          { id: 'AC-002', text: 'second behavior works', status: 'pending' },
        ],
      }),
    }))
    run.tasks = [
      planTaskSchema.parse({ id: 'T001', title: '实现第一批', acceptance: ['AC-001'], ends: ['service'] }),
      planTaskSchema.parse({ id: 'T002', title: '实现第二批', acceptance: ['AC-002'], ends: ['frontend'] }),
    ]

    const prompt = buildStagePrompt(run, 'development', run.agents.development!, target, 'zh', {
      batch: { index: 1, tasks: [run.tasks[0]!] },
      total: 2,
      completed: [],
      unassignedCriteria: [],
    })

    expect(prompt).toContain('- AC-001: first behavior works')
    expect(prompt).not.toContain('- AC-002: second behavior works')
    expect(prompt).toContain('本批执行范围（批次 1/2）')
    expect(prompt).toContain('T001')
    expect(prompt).not.toContain('已批准的任务清单')
    expect(prompt).not.toContain('T002')
  })

  it('restates confirmed clarifications so a clipped artifact cannot drop them', () => {
    const run = makeRun()
    run.stages.requirements?.history.push(makeExecution(1, {
      output: output({
        acceptanceCriteria: criteria,
        repositoryPaths: ['/repo'],
        repositoryRoles: [{ path: '/repo', role: 'change' }],
      }),
    }))
    run.clarifications = [clarificationSchema.parse({
      id: 'CL-1',
      question: '已支付时如何展示？',
      options: ['展示入口', '隐藏入口'],
      default: '展示入口',
      status: 'answered',
      answer: '隐藏入口',
    })]

    const development = buildStagePrompt(run, 'development', run.agents.development!, target, 'zh')
    expect(development).toContain('以下澄清决定已由人确认')
    expect(development).toContain('CL-1')
    expect(development).toContain('隐藏入口')

    // The requirements stage receives the answers as feedback instead.
    const requirements = buildStagePrompt(run, 'requirements', run.agents.requirements!, target, 'zh')
    expect(requirements).not.toContain('以下澄清决定已由人确认')
  })

  it('tells every stage which principles the run will be judged against', () => {
    const run = makeRun()
    run.principles = [{
      id: 'no-dependency-changes',
      kind: 'forbidden-paths',
      paths: ['**/package.json'],
      description: '不新增依赖',
    }]
    const design = buildStagePrompt(run, 'design', run.agents.design!, target, 'zh')
    expect(design).toContain('不可协商的原则')
    expect(design).toContain('no-dependency-changes')
    expect(design).toContain('不新增依赖')

    run.principles = []
    const withoutPrinciples = buildStagePrompt(run, 'design', run.agents.design!, target, 'zh')
    expect(withoutPrinciples).not.toContain('不可协商的原则')
  })

  it('externalizes large requirement context for later stages and batches', async () => {
    const run = makeRun({
      currentStage: 'development',
      repositoryTargets: [target],
      spec: {
        sources: [], content: `PRD_HEAD ${'P'.repeat(20_000)} PRD_TAIL`, metadata: {}, sections: [], blankSections: [], decisionTables: 0, findings: [], checkedAt: '2026-12-01T00:00:00.000Z',
      },
      externalContext: { command: '', status: 'ok', reason: '', text: `FACT_HEAD ${'F'.repeat(20_000)} FACT_TAIL`, fetchedAt: '2026-12-01T00:00:00.000Z' },
    })
    await writeRunContextArtifact(run)
    const requirements = buildStagePrompt(run, 'requirements', run.agents.requirements!, target, 'zh')
    expect(requirements).toContain('PRD_TAIL')
    expect(requirements).toContain('FACT_TAIL')

    const development = buildStagePrompt(run, 'development', run.agents.development!, target, 'zh')
    expect(development.length).toBeLessThan(requirements.length / 2)
    expect(development).toContain('PRD_HEAD')
    expect(development).not.toContain('PRD_TAIL')
    expect(development).toContain(stageContextArtifactPath(run.id))
  })

  it('hands the gap ledger to development as a rework checklist', () => {
    const run = makeRun()
    run.stages.requirements?.history.push(makeExecution(1, {
      output: output({
        acceptanceCriteria: criteria,
        repositoryPaths: ['/repo'],
        repositoryRoles: [{ path: '/repo', role: 'change' }],
      }),
    }))
    run.gaps = [{
      id: 'GAP-001',
      kind: 'partial',
      severity: 'high',
      source: 'AC-001',
      detail: '网络错误时没有提示',
      round: 2,
    }]

    const development = buildStagePrompt(run, 'development', run.agents.development!, target, 'zh')
    expect(development).toContain('上一轮评审记录到以下缺口')
    expect(development).toContain('GAP-001 [partial] (AC-001)')
    expect(development).toContain('第 2 轮')

    const review = buildStagePrompt(run, 'review', run.agents.review!, target, 'zh')
    expect(review).toContain('上一轮评审记录到以下缺口')
    expect(review).toContain('本轮必须逐条复核')
    expect(review).toContain('保持 ID')
  })
})
