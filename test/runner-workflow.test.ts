import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { coverageSchema, type RunSnapshot } from '../src/domain.js'
import { HeliosService, stageArtifactPath } from '../src/runner.js'
import { approvalTokenFor } from '../src/approval-token.js'
import { deliveryTokenFor } from '../src/delivery-confirmation.js'
import { verificationBlock, verificationResult } from '../src/verification.js'
import * as repository from '../src/repository.js'
import { approveProjectConfig, makeRun, stageReply, startTestRun } from './helpers.js'

type AgentId = 'requirements' | 'design' | 'development' | 'review' | 'testing'
type Response = Record<string, unknown>
type Responses = Partial<Record<AgentId, Response[]>>

const criterion = (status: 'pending' | 'met' | 'unmet', kinds: string[] = []) => ({
  id: 'AC-001',
  text: 'the delivered behavior works',
  status,
  evidence: kinds.map(kind => ({ kind, detail: `${kind} evidence`, reference: kind === 'code' ? 'src/feature.ts' : 'verification' })),
})

const completed = (criteria = [criterion('pending')]): Response => ({
  outcome: 'completed', summary: 'completed', artifact: '# completed', acceptanceCriteria: criteria,
})

const changeRoles = (...paths: string[]) => paths.map(path => ({ path, role: 'change' }))

function successfulResponses(): Responses {
  return {
    requirements: [completed()],
    design: [completed()],
    development: [
      completed([criterion('met', ['code'])]),
      completed([criterion('met', ['code'])]),
    ],
    review: [
      {
        outcome: 'changes_requested', summary: 'rework', artifact: '# rework', acceptanceCriteria: [criterion('unmet')],
        findings: [{ severity: 'high', message: 'edge case is not handled', file: 'src/feature.ts', line: 7, code: 'return calculate(input.value)' }],
      },
      {
        outcome: 'approved', summary: 'approved', artifact: '# approved', acceptanceCriteria: [criterion('met', ['code', 'review'])],
      },
    ],
    testing: [{
      outcome: 'passed', summary: 'passed', artifact: '# passed', acceptanceCriteria: [criterion('met', ['code', 'test'])],
      checks: [{ name: 'unit', status: 'passed', command: 'pnpm test', output: '1 passed' }],
    }],
  }
}

describe('HeliosService workflow contracts', () => {
  let root = ''
  let workspace = ''
  let previousHome: string | undefined
  let service: HeliosService | undefined
  let agent: Agent
  let required = false
  let isolated = false
  let calls: AgentId[]
  let activationOptions: Array<Record<string, unknown>>
  let ctx: Context
  let activationSeq = 0
  let childIds: string[]
  let listenersDuringActivation = 0

  async function approveCurrent(id: string, feedback?: string) {
    const run = await service!.get(agent, id)
    return service!.approve(agent, id, feedback, approvalTokenFor(run)!)
  }

  const hookCount = (): number => {
    const hooks = (ctx.events as unknown as { _hooks?: Record<string, unknown[]> })._hooks?.['session/event']
    return hooks?.length ?? 0
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-runner-'))
    workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
    required = false
    isolated = false
    calls = []
    activationOptions = []
    activationSeq = 0
    childIds = []
    listenersDuringActivation = 0
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    await service?.close()
    service = undefined
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  /** What one fake child emits while it is alive, and how it ends. */
  interface ChildScript {
    events?: ReadonlyArray<Record<string, unknown>>
    stopReason?: string
  }

  interface ChildScriptInput {
    id: AgentId
    attempt: number
    cwd: string
    childId: string
  }

  const usageEvent = { type: 'assistant/message', seq: 1, data: {
    turn: 1, step: 1, message: { source: { provider: 'test-provider', model: 'test-model' } },
    usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
  } }

  /** Default child behavior: a testing stage records one successful shell run. */
  const defaultChildScript = (input: ChildScriptInput): ChildScript => input.id === 'testing'
    ? {
      events: [
        { type: 'tool/call', data: { turn: 1, step: 1, callId: 'call-test', name: 'bash', arguments: JSON.stringify({ command: 'pnpm test' }) } },
        { type: 'tool/result', data: { turn: 1, step: 1, message: { toolCallId: 'call-test', isError: false, content: [] } } },
      ],
    }
    : {}

  function writeProjectConfig(yaml: string): void {
    writeFileSync(join(workspace, '.helios.yml'), yaml)
    approveProjectConfig(workspace)
  }

  function setup(
    responses: Responses,
    testingEnabled: boolean | undefined = false,
    explicit: Partial<Record<AgentId, boolean>> = {},
    inheritTesting = false,
    childScript: (input: ChildScriptInput) => ChildScript = defaultChildScript,
  ): void {
    const attempts = new Map<AgentId, number>()
    agent = {
      session: {
        id: 'session-workflow',
        header: { cwd: workspace, agentPreset: 'helios' },
        snapshotEvents: () => [],
      },
    } as unknown as Agent
    // No `agents` registry: a disposed child is exactly this unreadable, so any
    // implementation that reads it after the result settles must fail the tests.
    ctx = new Context()
    const subagents = {
      rootOf: () => agent,
      startActivation: async (options: { label: string } & Record<string, unknown>) => {
        activationOptions.push({ ...options })
        const id = options.label.split(':')[0] as AgentId
        calls.push(id)
        const attempt = (attempts.get(id) ?? 0) + 1
        attempts.set(id, attempt)
        if (isolated && id === 'development') writeFileSync(join(String(options.cwd), 'feature'), String(attempt))
        const reply = responses[id]?.[attempt - 1]
        if (!reply) throw new Error(`No fake response for ${id} attempt ${attempt}`)
        // Concurrent repositories share the stage attempt, so the serial suffix
        // keeps every child identity unique and therefore isolatable.
        const childId = `child-${id}-${attempt}-${++activationSeq}`
        childIds.push(childId)
        const scripted = childScript({ id, attempt, cwd: String(options.cwd), childId })
        return {
          childId,
          result: new Promise(resolve => {
            // DSH disposes the child before settling the result; the events must
            // be emitted while the plugin's live subscription is still attached.
            setTimeout(() => {
              listenersDuringActivation = Math.max(listenersDuringActivation, hookCount())
              for (const event of scripted.events ?? []) {
                ctx.emit('session/event', { id: childId } as never, event as never)
              }
              resolve({ stopReason: scripted.stopReason ?? 'completed', output: stageReply(reply) })
            }, 0)
          }),
          dispose: async () => {},
        }
      },
    }
    ctx.provide('subagents', subagents as unknown as Context['subagents'])
    service = new HeliosService(ctx, {
      isolationEnabled: () => isolated,
      isolationRequired: () => required,
      maxConcurrentRuns: () => 1,
      enabledFor: id => explicit[id as AgentId] ?? (id === 'testing' && !inheritTesting ? testingEnabled : undefined),
    })
  }

  async function waitFor(runId: string, predicate: (run: RunSnapshot) => boolean): Promise<RunSnapshot> {
    if (!service) throw new Error('Service is not initialized')
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const run = await service.get(agent, runId)
      if (predicate(run)) return run
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const run = await service.get(agent, runId)
    throw new Error(`Timed out at ${run.status}/${run.currentStage}: ${run.error ?? 'no error'}`)
  }

  it('drives approvals, review rework, evidence validation, and final completion when testing is enabled', async () => {
    setup(successfulResponses(), true)
    const started = await startTestRun(service!, agent, 'deliver a feature')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    expect(design.stages.requirements?.visits).toBe(1)

    await approveCurrent(design.id, 'design accepted')
    const testing = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'testing')
    expect(testing.stages.development?.visits).toBe(2)
    expect(testing.stages.review?.visits).toBe(2)
    expect(testing.stages.testing?.history.at(-1)?.output?.outcome).toBe('passed')
    expect(testing.stages.testing?.history.at(-1)?.output?.checks[0]?.verification).toEqual({
      callId: 'call-test',
      tool: 'bash',
      outputHash: expect.any(String),
    })

    await approveCurrent(testing.id, 'delivery accepted')
    const completedRun = await waitFor(started.id, run => run.status === 'completed')
    expect(completedRun.approvalHistory.map(decision => decision.stage)).toEqual(['design', 'testing'])
    expect(calls).toEqual(['requirements', 'design', 'development', 'review', 'development', 'review', 'testing'])
  })

  it('creates the requirement card from the identity analyzed by the calling AI', async () => {
    setup(successfulResponses())
    const started = await startTestRun(service!, agent, '请按需求卡推进，原始任务正文不包含编号格式。', 'default', undefined, {
      requirementId: ' ER-123456 ',
      iterationId: '260100',
      title: '测试需求标题-员工甲',
      platform: '中控 后端',
    })
    expect(started.identity).toMatchObject({
      requirementId: 'er-123456',
      iterationId: '260100',
      platform: '中控 后端',
      title: '测试需求标题-员工甲',
    })
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    expect(design.identity?.requirementId).toBe('er-123456')
    const prompt = activationOptions.find(options => String(options.label).startsWith('requirements:'))?.prompt as Array<{ text?: string }> | undefined
    expect(prompt?.[0]?.text).toContain('需求号 er-123456；迭代号 260100；平台 中控 后端')
  })

  it('rejects incomplete requirement-card fields from the AI instead of guessing', async () => {
    setup(successfulResponses())
    await expect(startTestRun(service!, agent, '原始需求', 'default', undefined, { requirementId: 'er-123456' }))
      .rejects.toThrow(/AI 提取的需求卡字段无效.*requirement_id and iteration_id/)
  })

  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

  it('fails a passed testing stage without host-recorded shell evidence', async () => {
    setup(successfulResponses(), true, {}, false, () => ({ events: [] }))
    const started = await startTestRun(service!, agent, 'deliver a feature')
    await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(started.id)
    const paused = await waitFor(started.id, run => run.status === 'paused')
    expect(paused.currentStage).toBe('testing')
    const execution = paused.stages.testing!.history.at(-1)!
    const reason = 'Test check "unit" has no successful host-recorded shell execution for command: pnpm test.'
    expect(execution.repositoryExecutions[0]?.error).toContain(reason)
    expect(paused.error).toContain(reason)
    expect(execution.repositoryExecutions[0]?.output).toBeUndefined()
  })

  it('isolates concurrent repository failures', async () => {
    const sibling = join(root, 'sibling')
    mkdirSync(sibling)
    writeProjectConfig('repositoryRoots: [../sibling]\n')
    // Git baselines without isolation: both stages then run in their own source
    // directory, which is what the scripted child keys on.
    for (const path of [workspace, sibling]) {
      git(path, 'init', '-q', '-b', 'main')
      git(path, 'config', 'user.name', 'Helios Test')
      git(path, 'config', 'user.email', 'helios@example.test')
      git(path, 'add', '-A')
      git(path, 'commit', '--allow-empty', '-qm', 'base')
    }
    const responses = successfulResponses()
    responses.requirements = [{ ...completed(), repositoryPaths: [workspace, sibling], repositoryRoles: changeRoles(workspace, sibling) }]
    // The fake keys attempts per agent, so both concurrent repositories need a
    // response; the scripted failure overrides the response either way.
    responses.design = [completed(), completed()]
    setup(responses, true, {}, false, ({ id, cwd }) => id !== 'design'
      ? {}
      : {
        stopReason: 'error',
        events: [usageEvent, {
          type: 'turn/end',
          data: cwd.endsWith('sibling')
            ? { turn: 1, reason: { kind: 'error', error: { code: 'STREAM_CLOSED', message: 'stream closed by the provider' } } }
            : { turn: 1, reason: { kind: 'error', error: { code: 'MALFORMED_RESPONSE', message: 'DeepSeek Messages stream: tool input is invalid JSON' } } },
        }],
      })
    const started = await startTestRun(service!, agent, 'isolate concurrent failures')
    const paused = await waitFor(started.id, run => run.status === 'paused')
    const executions = paused.stages.design!.history[0]!.repositoryExecutions
    expect(executions).toHaveLength(2)
    expect(paused.stages.design!.history[0]!.usage).toMatchObject({ activations: 2, measured: 2, totalTokens: 200 })
    const errors = executions.map(item => item.error ?? '')
    expect(errors.filter(error => error.includes('MALFORMED_RESPONSE: DeepSeek Messages stream: tool input is invalid JSON'))).toHaveLength(1)
    expect(errors.filter(error => error.includes('STREAM_CLOSED: stream closed by the provider'))).toHaveLength(1)
    expect(paused.error).toMatch(/MALFORMED_RESPONSE|STREAM_CLOSED/)
    expect(new Set(childIds.filter(childId => childId.startsWith('child-design'))).size).toBe(2)
  })

  it('tells requirements to keep baseline repositories out of repositoryPaths', async () => {
    setup(successfulResponses())
    const started = await startTestRun(service!, agent, 'separate change and baseline repositories')
    await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    const requirements = activationOptions.find(options => String(options.label).startsWith('requirements:'))
    const prompt = (requirements?.prompt as Array<{ text: string }> | undefined)?.[0]?.text ?? ''
    expect(prompt).toContain('只把后续需要产生代码改动的仓库写入 repositoryPaths')
    expect(prompt).toContain('基线/排除仓库')
    expect(prompt).toContain('repositoryExclusions')
    expect(prompt).toContain('repositoryRoles')
    expect(prompt).toContain('repositoryComparisons')
  })

  it('does not fan out design to a repository excluded as a baseline', async () => {
    const sibling = join(root, 'sibling')
    mkdirSync(sibling)
    writeProjectConfig('repositoryRoots: [../sibling]\n')
    for (const path of [workspace, sibling]) {
      git(path, 'init', '-q', '-b', 'main')
      git(path, 'config', 'user.name', 'Helios Test')
      git(path, 'config', 'user.email', 'helios@example.test')
      git(path, 'add', '-A')
      git(path, 'commit', '--allow-empty', '-qm', 'base')
    }
    const responses = successfulResponses()
    responses.requirements = [{
      ...completed(),
      repositoryPaths: [workspace],
      repositoryRoles: [{ path: workspace, role: 'change' }, { path: sibling, role: 'baseline' }],
      repositoryExclusions: [{ path: sibling, reason: 'Sibling is a read-only baseline and must not receive changes in this run.' }],
    }]
    responses.design = [completed()]
    setup(responses)
    const started = await startTestRun(service!, agent, 'change only the primary repository')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    expect(design.repositoryTargets.map(target => target.sourcePath.split('/').at(-1))).toEqual(['workspace'])
    expect(design.stages.design?.history[0]?.repositoryExecutions).toHaveLength(1)
    expect(calls.filter(call => call === 'design')).toHaveLength(1)
    const designActivation = activationOptions.find(options => String(options.label).startsWith('design:'))
    const designPrompt = (designActivation?.prompt as Array<{ text: string }> | undefined)?.[0]?.text ?? ''
    expect(designPrompt).toContain('只读基线/排除仓库')
    expect(designPrompt).toContain(sibling)
  })

  it('pauses instead of falling back to the primary repository when there is no change target', async () => {
    const sibling = join(root, 'sibling')
    mkdirSync(sibling)
    writeProjectConfig('repositoryRoots: [../sibling]\n')
    for (const path of [workspace, sibling]) {
      git(path, 'init', '-q', '-b', 'main')
      git(path, 'config', 'user.name', 'Helios Test')
      git(path, 'config', 'user.email', 'helios@example.test')
      git(path, 'add', '-A')
      git(path, 'commit', '--allow-empty', '-qm', 'base')
    }
    const responses = successfulResponses()
    responses.requirements = [{
      ...completed(),
      repositoryPaths: [],
      repositoryRoles: [{ path: sibling, role: 'baseline' }],
      repositoryExclusions: [{ path: sibling, reason: 'Sibling is a read-only baseline; this run has no change target.' }],
    }]
    setup(responses)
    const started = await startTestRun(service!, agent, 'no change repositories')
    const paused = await waitFor(started.id, run => run.status === 'paused')
    expect(paused.currentStage).toBe('requirements')
    expect(paused.stages.requirements?.status).toBe('pending')
    expect(paused.repositoryTargets).toEqual([])
    expect(paused.error).toContain('no change repositories')
    expect(calls).toEqual(['requirements'])
    await expect(service!.resume(agent, undefined, paused.id)).rejects.toThrow(/answer the clarification/)
    expect(await service!.get(agent, paused.id)).toMatchObject({ status: 'paused', currentStage: 'requirements' })
  })

  it('does not accumulate session/event listeners across stages', async () => {
    setup(successfulResponses(), true)
    const started = await startTestRun(service!, agent, 'deliver a feature')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    const testing = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'testing')
    // Stages ran sequentially: one live subscription per activation, never more.
    expect(listenersDuringActivation).toBe(1)
    expect(hookCount()).toBe(0)
    await approveCurrent(testing.id)
    await waitFor(started.id, run => run.status === 'completed')
    expect(hookCount()).toBe(0)
  })

  it('stops the remaining batches when one asks for clarification', async () => {
    const responses = successfulResponses()
    responses.design = [{
      ...completed(),
      tasks: [
        { id: 'T001', title: '第一段', acceptance: ['AC-001'] },
        { id: 'T002', title: '第二段', acceptance: ['AC-001'] },
        { id: 'T003', title: '第三段', acceptance: ['AC-001'] },
      ],
    }]
    responses.development = [
      completed([criterion('met', ['code'])]),
      { ...completed(), outcome: 'needs_clarification', summary: '需要确认' },
      completed([criterion('met', ['code'])]),
    ]
    writeProjectConfig('batches:\n  maxTasks: 1\n')
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'clarify mid batch')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    const paused = await waitFor(started.id, run => run.status === 'paused')
    expect(paused.error ?? '').toBe('')
    const attempt = paused.stages.development!.history.at(-1)!
    expect(attempt.batches?.map(batch => batch.status)).toEqual(['completed', 'clarification'])
    expect(attempt.output?.outcome).toBe('needs_clarification')
  })

  it('still runs when the task breakdown carries no acceptance ids', async () => {
    const responses = successfulResponses()
    // The design omitted the task-to-criterion mapping. The design stage reports
    // that as a finding (warn by default), so development must not then fail
    // every batch for claiming criteria no task owns.
    responses.design = [{
      ...completed(),
      tasks: [
        { id: 'T001', title: '第一段' },
        { id: 'T002', title: '第二段' },
      ],
    }]
    responses.development = [
      completed([criterion('met', ['code'])]),
      completed([criterion('met', ['code'])]),
    ]
    // Approve straight away so the test can finish the run instead of leaving a
    // background rework that would leak child activations into later tests.
    responses.review = [{
      outcome: 'approved', summary: 'approved', artifact: '# approved',
      acceptanceCriteria: [criterion('met', ['code', 'review'])],
    }]
    writeProjectConfig('batches:\n  maxTasks: 1\n')
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'tasks without acceptance ids')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    // The design stage reports the gap without blocking by default.
    expect(design.stages.design?.history.at(-1)?.output?.findings.some(finding => finding.message.includes('没有任何任务承接'))).toBe(true)
    await approveCurrent(design.id)
    const developed = await waitFor(started.id, run =>
      Boolean(run.stages.development?.history.at(-1)?.output)
      && (run.status === 'waiting_approval' || run.status === 'completed' || run.status === 'paused'))
    expect(developed.stages.development!.history.at(-1)!.batches?.map(batch => batch.status)).toEqual(['completed', 'completed'])
    const prompts = activationOptions
      .filter(options => String(options.label).startsWith('development:'))
      .map(options => (options.prompt as Array<{ text?: string }>)[0]?.text ?? '')
    expect(prompts.every(prompt => prompt.includes('AC-001') && prompt.includes('没有映射到任何任务'))).toBe(true)
  })

  it('commits one checkpoint per development batch in an isolated run', async () => {
    const responses = successfulResponses()
    responses.design = [{
      ...completed(),
      tasks: [
        { id: 'T001', title: '第一段', acceptance: ['AC-001'] },
        { id: 'T002', title: '第二段', acceptance: ['AC-001'] },
      ],
    }]
    responses.development = [
      completed([criterion('met', ['code'])]),
      completed([criterion('met', ['code'])]),
    ]
    responses.review = [{
      outcome: 'approved', summary: 'approved', artifact: '# approved',
      acceptanceCriteria: [criterion('met', ['code', 'review'])],
    }]
    // The config has to be committed: an uncommitted file would make the
    // workspace dirty and isolation would fall back to the original directory.
    writeProjectConfig('batches:\n  maxTasks: 1\n')
    initRepository()
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'isolated batched development')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    // Drain the run so no background work leaks into the next test.
    const settled = await waitFor(started.id, run =>
      Boolean(run.stages.development?.history.at(-1)?.output)
      && (run.status === 'waiting_approval' || run.status === 'completed' || run.status === 'paused'))

    const attempt = settled.stages.development!.history.at(-1)!
    expect(attempt.batches?.map(batch => batch.status)).toEqual(['completed', 'completed'])
    const commits = attempt.batches!.map(batch => batch.commit)
    expect(commits.every(Boolean)).toBe(true)
    // Each batch is a separate checkpoint, and the delivery head is the last one.
    expect(new Set(commits).size).toBe(2)
    expect(settled.repositoryTargets[0]?.deliveryHead).toBe(commits.at(-1))
  })

  it('resumes a failed batch without calling completed batches again', async () => {
    const responses = successfulResponses()
    const criteria = (status: 'pending' | 'met') => [
      { id: 'AC-001', text: 'first behavior', status, evidence: status === 'met' ? [{ kind: 'code', detail: 'impl', reference: 'src/a.ts' }] : [] },
      { id: 'AC-002', text: 'second behavior', status, evidence: status === 'met' ? [{ kind: 'code', detail: 'impl', reference: 'src/b.ts' }] : [] },
    ]
    responses.requirements = [completed(criteria('pending'))]
    responses.design = [{
      ...completed(criteria('pending')),
      tasks: [
        { id: 'T001', title: '第一段', acceptance: ['AC-001'] },
        { id: 'T002', title: '第二段', acceptance: ['AC-002'] },
      ],
    }]
    responses.development = [completed([criteria('met')[0]!])]
    responses.review = [{
      outcome: 'approved', summary: 'approved', artifact: '# approved',
      acceptanceCriteria: criteria('met').map(item => ({ ...item, evidence: [...item.evidence, { kind: 'review', detail: 'checked', reference: 'src' }] })),
    }]
    writeProjectConfig('batches:\n  maxTasks: 1\n')
    setup(responses, false, {}, false, ({ id }) => id === 'development' ? { events: [usageEvent] } : {})
    const started = await startTestRun(service!, agent, 'resume a failed batch')
    await waitFor(started.id, run => run.status === 'waiting_approval')
    await approveCurrent(started.id)
    const paused = await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'development')
    expect(paused.stages.development!.history.at(-1)!.batches?.map(batch => batch.status)).toEqual(['completed', 'failed'])
    responses.development!.push(completed([criteria('met')[1]!]), completed([criteria('met')[1]!]))

    await service!.resume(agent, undefined, started.id)
    const developed = await waitFor(started.id, run => run.status === 'completed' || run.status === 'paused')
    expect(developed.error).toBeUndefined()
    const attempt = developed.stages.development!.history.at(-1)!
    expect(attempt.batches?.map(batch => batch.status)).toEqual(['reused', 'completed'])
    expect(attempt.batches?.[0]?.reusedFromAttempt).toBe(1)
    expect(attempt.batches?.every(batch => batch.output)).toBe(true)
    expect(attempt.usage).toMatchObject({ activations: 1, measured: 1, totalTokens: 100 })
    expect(service!.store.evidence(started.id).metrics.usage).toMatchObject({ measured: 2, totalTokens: 200 })
    expect(calls.filter(id => id === 'development')).toHaveLength(3)
  })

  it('does not reuse completed batches when the task plan hash changes', async () => {
    const responses = successfulResponses()
    const criteria = (status: 'pending' | 'met') => [
      { id: 'AC-001', text: 'first behavior', status, evidence: status === 'met' ? [{ kind: 'code', detail: 'impl', reference: 'src/a.ts' }] : [] },
      { id: 'AC-002', text: 'second behavior', status, evidence: status === 'met' ? [{ kind: 'code', detail: 'impl', reference: 'src/b.ts' }] : [] },
    ]
    responses.requirements = [completed(criteria('pending'))]
    responses.design = [{
      ...completed(criteria('pending')),
      tasks: [
        { id: 'T001', title: '第一段', acceptance: ['AC-001'] },
        { id: 'T002', title: '第二段', acceptance: ['AC-002'] },
      ],
    }]
    responses.development = [completed([criteria('met')[0]!])]
    responses.review = [{ outcome: 'approved', summary: 'approved', artifact: '# approved',
      acceptanceCriteria: criteria('met').map(item => ({ ...item, evidence: [...item.evidence, { kind: 'review', detail: 'checked', reference: 'src' }] })) }]
    writeProjectConfig('batches:\n  maxTasks: 1\n')
    setup(responses, false, {}, false, ({ id }) => id === 'development' ? { events: [usageEvent] } : {})
    const started = await startTestRun(service!, agent, 'replan a failed batch')
    await waitFor(started.id, run => run.status === 'waiting_approval')
    await approveCurrent(started.id)
    const paused = await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'development')
    paused.stages.development!.history.at(-1)!.taskPlanHash = 'different-plan'
    service!.store.save(agent, paused)
    responses.development!.push(completed([criteria('met')[0]!]), completed([criteria('met')[0]!]), completed([criteria('met')[1]!]))

    await service!.resume(agent, undefined, started.id)
    const developed = await waitFor(started.id, run => run.status === 'completed' || run.status === 'paused')
    expect(developed.error).toBeUndefined()
    const attempt = developed.stages.development!.history.at(-1)!
    expect(attempt.batches?.map(batch => batch.status)).toEqual(['completed', 'completed'])
    expect(attempt.batches?.every(batch => batch.reusedFromAttempt === undefined)).toBe(true)
    expect(calls.filter(id => id === 'development')).toHaveLength(4)
  })

  it('reworks only affected batches and reuses unaffected outputs', async () => {
    const responses = successfulResponses()
    const criteria = (status: 'pending' | 'met' | 'unmet') => [
      { id: 'AC-001', text: 'first behavior', status, evidence: status === 'met' ? [{ kind: 'code', detail: 'impl', reference: 'src/a.ts' }] : [] },
      { id: 'AC-002', text: 'second behavior', status: status === 'unmet' ? 'pending' : status, evidence: status === 'met' ? [{ kind: 'code', detail: 'impl', reference: 'src/b.ts' }] : [] },
    ]
    responses.requirements = [completed(criteria('pending'))]
    responses.design = [{
      ...completed(criteria('pending')),
      tasks: [
        { id: 'T001', title: '第一段', acceptance: ['AC-001'] },
        { id: 'T002', title: '第二段', acceptance: ['AC-002'] },
      ],
    }]
    responses.development = [
      completed([criteria('met')[0]!]),
      completed([criteria('met')[1]!]),
      completed([criteria('met')[0]!]),
    ]
    responses.review = [
      {
        outcome: 'changes_requested', summary: 'fix first', artifact: '# rework', acceptanceCriteria: criteria('unmet'),
        gaps: [{ kind: 'partial', source: 'AC-001', detail: '第一段需要返工' }],
      },
      {
        outcome: 'approved', summary: 'approved', artifact: '# approved',
        acceptanceCriteria: criteria('met').map(item => ({ ...item, evidence: [...item.evidence, { kind: 'review', detail: 'checked', reference: 'src' }] })),
      },
    ]
    writeProjectConfig('batches:\n  maxTasks: 1\n')
    setup(responses)
    const started = await startTestRun(service!, agent, 'selective batch rework')
    await waitFor(started.id, run => run.status === 'waiting_approval')
    await approveCurrent(started.id)
    const finished = await waitFor(started.id, run => run.status === 'completed')
    const attempt = finished.stages.development!.history.at(-1)!
    expect(attempt.batches?.map(batch => batch.status)).toEqual(['completed', 'reused'])
    expect(attempt.batches?.[1]?.output?.acceptanceCriteria[0]?.id).toBe('AC-002')
    expect(calls.filter(id => id === 'development')).toHaveLength(3)
    expect(finished.stages.review?.visits).toBe(2)
  })

  it('drops the previous task breakdown when a redesign returns none', async () => {
    const responses = successfulResponses()
    responses.design = [
      { ...completed(), tasks: [{ id: 'T001', title: '旧方案第一段', acceptance: ['AC-001'] }, { id: 'T002', title: '旧方案第二段', acceptance: ['AC-001'] }] },
      completed(),
    ]
    responses.development = [completed([criterion('met', ['code'])])]
    responses.review = [{
      outcome: 'approved', summary: 'approved', artifact: '# approved',
      acceptanceCriteria: [criterion('met', ['code', 'review'])],
    }]
    writeProjectConfig('batches:\n  maxTasks: 1\n')
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'redesign without tasks')
    const firstDesign = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    expect(firstDesign.tasks).toHaveLength(2)
    await service!.reject(agent, 'change the approach', firstDesign.id, approvalTokenFor(firstDesign)!)
    const redesign = await waitFor(started.id, run =>
      run.status === 'waiting_approval' && run.currentStage === 'design' && (run.stages.design?.visits ?? 0) === 2)
    // The approved plan is the new one, even though it declares no breakdown.
    expect(redesign.tasks).toEqual([])
    await approveCurrent(redesign.id)
    const settled = await waitFor(started.id, run =>
      Boolean(run.stages.development?.history.at(-1)?.output)
      && (run.status === 'waiting_approval' || run.status === 'completed' || run.status === 'paused'))
    // Without a breakdown the stage must fall back to one call, not the old plan.
    expect(settled.stages.development!.history.at(-1)!.batches ?? []).toEqual([])
  })

  it('runs development in task batches and merges their results', async () => {
    const responses = successfulResponses()
    const twoCriteria = (status: 'pending' | 'met') => [
      { id: 'AC-001', text: 'first behavior', status, evidence: status === 'met' ? [{ kind: 'code', detail: 'impl', reference: 'src/a.ts' }] : [] },
      { id: 'AC-002', text: 'second behavior', status, evidence: status === 'met' ? [{ kind: 'code', detail: 'impl', reference: 'src/b.ts' }] : [] },
    ]
    responses.requirements = [completed(twoCriteria('pending'))]
    responses.design = [{
      ...completed(twoCriteria('pending')),
      tasks: [
        { id: 'T001', title: '实现第一段', acceptance: ['AC-001'] },
        { id: 'T002', title: '实现第二段', acceptance: ['AC-002'] },
      ],
    }]
    responses.development = [
      completed([twoCriteria('met')[0]!]),
      completed([twoCriteria('met')[1]!]),
    ]
    responses.review = [{
      outcome: 'approved', summary: 'approved', artifact: '# approved',
      acceptanceCriteria: twoCriteria('met').map(criterion => ({ ...criterion, evidence: [...criterion.evidence, { kind: 'review', detail: 'checked', reference: 'src' }] })),
    }]
    writeProjectConfig('batches:\n  maxTasks: 1\n')
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'batched development')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    const developed = await waitFor(started.id, run =>
      Boolean(run.stages.development?.history.at(-1)?.output)
      && (run.status === 'waiting_approval' || run.status === 'completed' || run.status === 'paused'))

    const attempt = developed.stages.development!.history.at(-1)!
    expect(attempt.batches?.map(batch => batch.taskIds)).toEqual([['T001'], ['T002']])
    expect(attempt.batches?.every(batch => batch.status === 'completed')).toBe(true)
    expect(attempt.output?.artifact).toContain('## 批次 1/2：T001')
    expect(attempt.output?.artifact).toContain('## 批次 2/2：T002')
    expect(attempt.output?.acceptanceCriteria.map(criterion => criterion.id)).toEqual(['AC-001', 'AC-002'])

    // The second call knows what the first one already did.
    const developmentPrompts = activationOptions
      .filter(options => String(options.label).startsWith('development:'))
      .map(options => (options.prompt as Array<{ text?: string }> | undefined)?.[0]?.text ?? '')
    expect(developmentPrompts[1]).toContain('批次 2/2')
    expect(developmentPrompts[1]).toContain('已完成批次')
    expect(developmentPrompts[1]).toContain('T001')
  })

  it("rejects a batch that claims another batch's acceptance criteria", async () => {
    const responses = successfulResponses()
    const twoCriteria = (status: 'pending' | 'met') => [
      { id: 'AC-001', text: 'first behavior', status, evidence: status === 'met' ? [{ kind: 'code', detail: 'impl', reference: 'src/a.ts' }] : [] },
      { id: 'AC-002', text: 'second behavior', status, evidence: status === 'met' ? [{ kind: 'code', detail: 'impl', reference: 'src/b.ts' }] : [] },
    ]
    responses.requirements = [completed(twoCriteria('pending'))]
    responses.design = [{
      ...completed(twoCriteria('pending')),
      tasks: [
        { id: 'T001', title: '第一段', acceptance: ['AC-001'] },
        { id: 'T002', title: '第二段', acceptance: ['AC-002'] },
      ],
    }]
    // Batch 2 owns AC-002 only, but claims AC-001 as well.
    responses.development = [
      completed([twoCriteria('met')[0]!]),
      completed(twoCriteria('met')),
    ]
    writeProjectConfig('batches:\n  maxTasks: 1\n')
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'out of scope batch')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    const paused = await waitFor(started.id, run => run.status === 'paused')
    expect(paused.error).toContain('批次 2/2')
    expect(paused.error).toContain('AC-001')
    const attempt = paused.stages.development!.history.at(-1)!
    expect(attempt.batches?.map(batch => batch.status)).toEqual(['completed', 'failed'])
  })

  it('keeps the single call when the task list fits one batch', async () => {
    const responses = successfulResponses()
    responses.design = [{
      ...completed(),
      tasks: [
        { id: 'T001', title: '第一段', acceptance: ['AC-001'] },
        { id: 'T002', title: '第二段', acceptance: ['AC-001'] },
      ],
    }]
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'unbatched development')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    const developed = await waitFor(started.id, run =>
      (run.stages.development?.history.length ?? 0) > 0
      && (run.status === 'waiting_approval' || run.status === 'completed' || run.status === 'paused'))
    expect(developed.stages.development!.history.at(-1)!.batches ?? []).toEqual([])
  })

  it('itemsises review rework and clears the ledger once the review approves', async () => {
    const responses = successfulResponses()
    responses.review = [
      {
        outcome: 'changes_requested',
        summary: 'rework',
        artifact: '# rework',
        acceptanceCriteria: [criterion('unmet')],
        findings: [{ severity: 'high', message: 'edge case is not handled', file: 'src/feature.ts', line: 7, code: 'return calculate(input.value)' }],
        gaps: [{ kind: 'partial', source: 'AC-001', detail: '边界条件没有处理' }],
      },
      {
        outcome: 'approved',
        summary: 'approved',
        artifact: '# approved',
        acceptanceCriteria: [criterion('met', ['code', 'review'])],
      },
    ]
    // Explicitly disable design so the rework loop runs without a design gate
    // in the way while keeping the review stage.
    setup(responses, true, { design: false }, false, defaultChildScript)
    const started = await startTestRun(service!, agent, 'rework by the gap ledger')
    const withGaps = await waitFor(started.id, run => run.gaps.length > 0)
    expect(withGaps.gaps[0]).toMatchObject({ id: 'GAP-001', kind: 'partial', source: 'AC-001' })

    // Development re-runs against the itemised ledger. Wait for the activation
    // rather than sampling right after the ledger appears: the rework child may
    // not have started yet, which made the prompt assertion racy.
    const developmentPrompt = (): string => activationOptions
      .filter(options => String(options.label).startsWith('development:'))
      .map(options => (options.prompt as Array<{ text?: string }> | undefined)?.[0]?.text ?? '')
      .at(-1) ?? ''
    await waitFor(started.id, () => developmentPrompt().includes('GAP-001'))
    expect(developmentPrompt()).toContain('边界条件没有处理')

    const approved = await waitFor(started.id, run => run.currentStage === 'testing' || run.status === 'completed')
    expect(approved.gaps).toEqual([])
  })

  it('writes the clarification history into the specification artifact', async () => {
    const responses = successfulResponses()
    responses.requirements = [
      {
        ...completed(),
        outcome: 'needs_clarification',
        summary: 'open questions',
        artifact: '# 需求分析\n\n接口与状态机待确认',
        contract: {
          dimensions: [{ id: 'order-status', name: '订单状态', values: ['待支付', '已支付'] }],
          rows: [{ when: { 'order-status': '待支付' }, then: '展示去支付' }],
        },
      },
      completed(),
    ]
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'clarify the status machine')
    const paused = await waitFor(started.id, run => run.status === 'paused')
    expect(paused.clarifications.length).toBeGreaterThan(0)

    await service!.resume(agent, '已支付后也展示去支付入口', started.id)
    const rerun = await waitFor(started.id, run =>
      (run.stages.requirements?.history.length ?? 0) > 1
      && run.stages.requirements!.history.at(-1)!.status === 'completed')
    const artifact = rerun.stages.requirements!.history.at(-1)!.output!.artifact
    expect(artifact).toContain('## 澄清记录')
    // The unanswered question is shown as a proposed default, not as a decision.
    expect(artifact).toContain('建议默认')
    expect(artifact).not.toContain('- 人的决定：')
    // The human's free-text answer is preserved verbatim.
    expect(artifact).toContain('已支付后也展示去支付入口')
  })

  it('records rejection feedback and reruns the rejected stage', async () => {
    const responses = successfulResponses()
    responses.design = [completed(), completed()]
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'reject the design')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    const token = (await service!.inspectRun(agent, design.id)).approvalToken!
    await service!.reject(agent, 'tighten the design', design.id, token)
    const rework = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design' && run.stages.design?.visits === 2)
    await expect(service!.approve(agent, design.id, undefined, token)).rejects.toThrow(/STALE_APPROVAL/)
    await expect(service!.reject(agent, 'again', design.id, token)).rejects.toThrow(/STALE_APPROVAL/)
    await expect(service!.approve(agent, design.id, undefined, '')).rejects.toThrow(/STALE_APPROVAL/)
    expect(rework.approvalHistory).toHaveLength(1)
    expect(rework.approvalHistory[0]).toMatchObject({
      action: 'rejected',
      stage: 'design',
      attempt: 1,
      target: 'design',
      feedback: 'tighten the design',
    })
  })

  it('records default clarification choices without bypassing the approval gate', async () => {
    setup(successfulResponses(), true)
    const started = await startTestRun(service!, agent, 'confirm clarification defaults')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    design.clarifications = [{ id: 'CL-1', question: 'What should happen?', options: ['默认行为', '替代行为'], default: '默认行为', status: 'assumed', answer: '' }]
    const confirmed = await service!.clarify(agent, '{"CL-1":"默认行为"}', design.id, approvalTokenFor(design)!)
    expect(confirmed.status).toBe('waiting_approval')
    expect(confirmed.clarifications[0]).toMatchObject({ status: 'answered', answer: '默认行为' })
    const approved = await approveCurrent(design.id)
    expect(approved.approvalHistory.at(-1)?.feedback).toContain('CL-1: 默认行为')
  })

  it('requires rework for non-default clarification choices and preserves them as feedback', async () => {
    const responses = successfulResponses()
    responses.design = [completed(), completed()]
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'change a clarification choice')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    design.clarifications = [{ id: 'CL-1', question: 'What should happen?', options: ['默认行为', '替代行为'], default: '默认行为', status: 'assumed', answer: '' }]
    await service!.clarify(agent, '{"CL-1":"替代行为"}', design.id, approvalTokenFor(design)!)
    await expect(approveCurrent(design.id)).rejects.toThrow(/Changed clarification choices require rework/)
    const rejected = await service!.reject(agent, '', design.id, approvalTokenFor(design)!)
    expect(rejected.approvalHistory.at(-1)?.feedback).toContain('CL-1: 替代行为')
    await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design' && run.stages.design?.visits === 2)
  })

  it('cancels a waiting run and refuses later approval', async () => {
    setup(successfulResponses(), true)
    const started = await startTestRun(service!, agent, 'cancel the design')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    const cancelled = await service!.cancel(agent, design.id)
    expect(cancelled.status).toBe('cancelled')
    await expect(approveCurrent(design.id)).rejects.toThrow(/Cannot approve a cancelled run/)
  })


  function initRepository(cwd = workspace) {
    git(cwd, 'init', '-q', '-b', 'main')
    git(cwd, 'config', 'user.name', 'Helios Test')
    git(cwd, 'config', 'user.email', 'helios@example.test')
    git(cwd, 'add', '-A')
    git(cwd, 'commit', '--allow-empty', '-qm', 'base')
    isolated = true
  }

  it.each(['retry', 'allow-original'])('gates original workspace writes until an isolation decision (%s)', async decision => {
    required = true
    if (decision === 'retry') {
      initRepository()
      writeFileSync(join(workspace, 'existing'), 'user change')
    } else isolated = true // No Git baseline.
    setup(successfulResponses())
    const started = await startTestRun(service!, agent, 'gated development')
    const blocked = await waitFor(started.id, run => run.status === 'paused')
    const blockedPaths = blocked.isolationBlockedPaths?.slice()
    expect(blockedPaths).toHaveLength(1)
    expect(blocked.repositoryTargets).toEqual([])
    expect(calls).toEqual(['requirements'])
    await expect(service!.resume(agent, 'ok', started.id)).rejects.toThrow(/--allow-original/)
    await service!.resume(agent, undefined, started.id)
    const refreshed = await waitFor(started.id, run => run.status === 'paused')
    expect(calls).toEqual(['requirements'])
    required = false // The run keeps the frozen policy.
    if (decision === 'retry') {
      git(workspace, 'add', 'existing')
      git(workspace, 'commit', '-qm', 'save existing work')
    }
    await service!.resume(agent, decision === 'retry' ? undefined : `--allow-original ${refreshed.isolationBlockId}`, started.id)
    const ready = await waitFor(started.id, run => run.status === 'waiting_approval')
    expect(ready.repositoryTargets[0]?.isolated).toBe(decision === 'retry')
    expect(ready.isolationBlockedPaths).toBeUndefined()
    expect(ready.originalWorkspaceConsent).toEqual(decision === 'retry' ? undefined : blockedPaths)
    expect(calls).toEqual(['requirements', 'design'])
  })

  it('resumes one missing baseline at a time without rerunning requirements or inheriting another repository choice', async () => {
    const siblings = ['first', 'second'].map(name => join(root, name))
    writeProjectConfig('repositoryRoots: [../first, ../second]\n')
    initRepository()
    for (const path of siblings) {
      mkdirSync(path)
      initRepository(path)
      git(path, 'branch', '-m', 'other')
    }
    required = true
    const responses = successfulResponses()
    responses.requirements = [{ ...completed(), repositoryPaths: siblings, repositoryRoles: changeRoles(...siblings) }]
    responses.design!.push(completed())
    setup(responses)
    const started = await startTestRun(service!, agent, 'confirm each baseline')
    const wait = () => waitFor(started.id, r => r.status === 'paused')
    const first = (await wait()).baselineBlock!
    expect(first.sourcePath).toMatch(/first$/)
    expect(service!.store.listAllItems({ attention: true })).toMatchObject([{ id: started.id, attentionKind: 'baseline' }])
    await expect(service!.resume(agent, undefined, started.id)).rejects.toThrow(/--refresh-baseline/)
    await service!.resume(agent, `--refresh-baseline ${first.id}`, started.id)
    const refreshed = (await wait()).baselineBlock!
    await expect(service!.resume(agent, `--refresh-baseline ${first.id}`, started.id)).rejects.toThrow(/Stale/)
    await expect(service!.resume(agent, `--baseline ${first.id} 1`, started.id)).rejects.toThrow(/Stale/)
    await service!.resume(agent, `--baseline ${refreshed.id} 1`, started.id)
    const second = (await wait()).baselineBlock!
    expect(second.sourcePath).toMatch(/second$/)
    await expect(service!.resume(agent, `--refresh-baseline ${refreshed.id}`, started.id)).rejects.toThrow(/Stale/)
    expect(calls).toEqual(['requirements'])
    await service!.resume(agent, `--baseline ${second.id} 1`, started.id)
    const ready = await waitFor(started.id, r => r.status === 'waiting_approval')
    expect(ready.repositoryTargets.map(target => target.baseBranch)).toEqual(['other', 'other'])
    expect(ready.baselineDecisions?.map(item => item.sourcePath)).toEqual([first.sourcePath, second.sourcePath])
    expect(calls).toEqual(['requirements', 'design', 'design'])
  })

  it('limits original-workspace consent to paths displayed when the run paused', async () => {
    const sibling = join(root, 'sibling')
    mkdirSync(sibling)
    writeProjectConfig('repositoryRoots: [../sibling]\n')
    initRepository()
    initRepository(sibling)
    required = true
    writeFileSync(join(workspace, 'existing'), 'user change')
    setup({ requirements: [{ ...completed(), repositoryPaths: [workspace, sibling], repositoryRoles: changeRoles(workspace, sibling) }] })
    const run = await startTestRun(service!, agent, 'scope consent')
    const first = await waitFor(run.id, r => r.status === 'paused')
    const listed = first.isolationBlockedPaths?.slice()
    writeFileSync(join(sibling, 'new-change'), 'later change')
    const consent = `--allow-original ${first.isolationBlockId}`
    await expect(service!.resume(agent, '--allow-original', run.id)).rejects.toThrow(/incomplete/)
    await service!.resume(agent, consent, run.id)
    const second = await waitFor(run.id, r => r.status === 'paused')
    await expect(service!.resume(agent, consent, run.id)).rejects.toThrow(/Stale/)
    expect(second.originalWorkspaceConsent).toEqual(listed)
    expect(second.isolationBlockedPaths).toHaveLength(1)
    expect(second.isolationBlockedPaths![0]).toMatch(/sibling$/)
    expect(calls).toEqual(['requirements'])
  })

  it.each([true, false])('validates repository selection from a write-capable requirements stage (retain primary=%s)', async retainPrimary => {
    const sibling = join(root, 'sibling')
    mkdirSync(sibling)
    writeProjectConfig('repositoryRoots: [../sibling]\nagents:\n  requirements:\n    preset: helios-development\n')
    initRepository()
    initRepository(sibling)
    required = true
    const responses = successfulResponses()
    const selectedPaths = retainPrimary ? [sibling, workspace] : [sibling]
    responses.requirements = [{ ...completed(), repositoryPaths: selectedPaths, repositoryRoles: changeRoles(...selectedPaths) }]
    responses.design!.push(completed())
    setup(responses)
    const started = await startTestRun(service!, agent, 'custom requirements selection')
    const ready = await waitFor(started.id, r => ['failed', 'waiting_approval'].includes(r.status))
    expect(activationOptions[0]!.cwd).not.toBe(workspace)
    if (!retainPrimary) {
      expect(ready.error).toMatch(/exclude its prepared workspace/)
      expect(calls).toEqual(['requirements'])
      return
    }
    expect(ready.repositoryTargets.map(target => target.sourcePath.split('/').at(-1))).toEqual(['sibling', 'workspace'])
    expect(ready.repositoryTargets.every(target => target.isolated)).toBe(true)
    expect(calls).toEqual(['requirements', 'design', 'design'])
  })

  it.each([true, false])('checkpoints renamed development by preset only after evidence validation (valid=%s)', async valid => {
    writeProjectConfig(`workflows:
  renamed:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: implement}
      implement:
        agent: development
        outcomes: [completed]
        on: {completed: '@complete'}
`)
    initRepository()
    setup({ requirements: [completed()], development: [completed(valid ? [criterion('met', ['code'])] : [])] })
    const run = await startTestRun(service!, agent, 'renamed stage', 'renamed')
    const finished = await waitFor(run.id, r => ['paused', 'completed'].includes(r.status))
    const target = finished.repositoryTargets[0]!
    expect(target.checkpointed).toBe(true)
    if (!valid) {
      expect(finished.error).toMatch(/验收标准必须沿用需求基线/)
      expect(git(target.path, 'rev-parse', 'HEAD')).toBe(target.baseHead)
      return
    }
    expect(finished.status).toBe('completed')
    expect(target.deliveryHead).not.toBe(target.baseHead)
    expect(finished.stages.implement!.history[0]?.repositoryRevisions[target.sourcePath]).toBe(git(target.path, 'rev-parse', 'HEAD'))
    const child = { session: { id: 'child', header: { cwd: target.path } } } as unknown as Agent
    expect(service!.reviewRange(child)).toEqual({ base: target.baseHead, head: target.deliveryHead })
    // An isolated stage runs in a worktree while its session header still records
    // the directory it was created in; only the working-directory projection has
    // the delivery path, and without it reviewRange cannot find the target.
    const projected = { session: { id: 'child-projected', header: { cwd: join(root, 'original') } } } as unknown as Agent
    expect(service!.reviewRange(projected)).toBeUndefined()
    const context = (service as unknown as { ctx: Context }).ctx
    context.provide('workingDirectory', { get: (session: { id: string }) => session.id === 'child-projected' ? target.path : undefined })
    expect(service!.reviewRange(projected)).toEqual({ base: target.baseHead, head: target.deliveryHead })
  })

  it('starts from the effective session working directory instead of the creation header', async () => {
    const effective = join(root, 'effective')
    mkdirSync(effective, { recursive: true })
    writeFileSync(join(effective, '.helios.yml'), `workflows:
  effective:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: '@complete'}
`)
    setup({ requirements: [completed()] })
    ctx.provide('workingDirectory', { get: () => effective })

    const run = await startTestRun(service!, agent, 'start in the effective directory', 'effective')
    expect(run.preflight?.workspace).toBe(effective)
    const finished = await waitFor(run.id, candidate => candidate.status === 'completed')
    expect(finished.status).toBe('completed')
    expect(activationOptions[0]!.cwd).toBe(effective)
  })

  it('cuts the worktree from the selected base branch and tailors stage prompts by role', async () => {
    writeProjectConfig(`workflows:
  selected:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: design}
      design:
        agent: design
        outcomes: [completed]
        on: {completed: development}
      development:
        agent: development
        outcomes: [completed]
        on: {completed: '@complete'}
`)
    initRepository()
    git(workspace, 'switch', '-qc', 'release/next')
    writeFileSync(join(workspace, 'selected.txt'), 'from selected branch\n')
    git(workspace, 'add', '-A')
    git(workspace, 'commit', '-qm', 'selected base')
    const selectedHead = git(workspace, 'rev-parse', 'HEAD')
    git(workspace, 'switch', '-q', 'main')
    setup({
      requirements: [completed()],
      design: [completed()],
      development: [completed([criterion('met', ['code'])])],
    })
    const started = await startTestRun(service!, agent, '前端交付选定分支', 'selected', undefined, { role: 'frontend', baseBranch: 'release/next' })
    const finished = await waitFor(started.id, run => ['completed', 'paused', 'failed'].includes(run.status))
    expect(finished.status, finished.error).toBe('completed')
    expect(finished.role).toBe('frontend')
    expect(finished.baseBranch).toBe('release/next')
    const target = finished.repositoryTargets[0]!
    expect(target.isolated).toBe(true)
    expect(target.path).not.toBe(workspace)
    expect(target.baseBranch).toBe('release/next')
    expect(target.baseHead).toBe(selectedHead)
    expect(target.sourceBranch).toBe('refs/heads/release/next')
    expect(target.checkedOutBranch).toBe('refs/heads/main')
    expect(readFileSync(join(target.path, 'selected.txt'), 'utf8')).toBe('from selected branch\n')
    expect(existsSync(join(workspace, 'selected.txt'))).toBe(false)
    expect(git(workspace, 'branch', '--show-current')).toBe('main')
    const requirementsActivation = activationOptions.find(options => String(options.label).startsWith('requirements:'))
    const requirementsPrompt = (requirementsActivation?.prompt as Array<{ text?: string }> | undefined)?.[0]?.text ?? ''
    expect(requirementsPrompt).toContain('当前用户角色：前端。')
    expect(requirementsPrompt).toContain('需求阶段重点梳理页面入口')
    expect(requirementsPrompt).toContain('开发基线分支：release/next')
    const designActivation = activationOptions.find(options => String(options.label).startsWith('design:'))
    expect(designActivation?.cwd).toBe(target.path)
    const designPrompt = (designActivation?.prompt as Array<{ text?: string }> | undefined)?.[0]?.text ?? ''
    expect(designPrompt).toContain('当前用户角色：前端。')
    expect(designPrompt).toContain('设计阶段聚焦组件')
    const developmentActivation = activationOptions.find(options => String(options.label).startsWith('development:'))
    expect(developmentActivation?.cwd).toBe(target.path)
    const developmentPrompt = (developmentActivation?.prompt as Array<{ text?: string }> | undefined)?.[0]?.text ?? ''
    expect(developmentPrompt).toContain('开发阶段只实现前端代码和前端测试')
    expect(calls).toEqual(['requirements', 'design', 'development'])

    await service!.merge(agent, finished.id, deliveryTokenFor(finished))
    expect(finished.deliveryState).toBe('applied')
    expect(git(workspace, 'rev-parse', 'refs/heads/release/next')).toBe(target.deliveryHead)
    expect(git(workspace, 'branch', '--show-current')).toBe('main')
    expect(existsSync(join(workspace, 'selected.txt'))).toBe(false)
    expect(git(workspace, 'show', 'release/next:selected.txt')).toBe('from selected branch')
    expect(git(workspace, 'show', 'release/next:feature')).toBe('1')
  })

  it('uses requirement branch and commit conventions through the final merge', async () => {
    writeProjectConfig(`workflows:
  delivery:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: development}
      development:
        agent: development
        outcomes: [completed]
        on: {completed: '@complete'}
`)
    initRepository()
    setup({ requirements: [completed()], development: [completed([criterion('met', ['code'])]), completed([criterion('met', ['code'])])] })
    const run = await startTestRun(service!, agent, 'er-123456【260100】【APP】修复支付回调重复入账', 'delivery')
    const gate = await waitFor(run.id, candidate => candidate.status === 'waiting_approval')
    expect(gate.currentStage).toBe('development')
    await expect(approveCurrent(run.id)).rejects.toThrow('RISK_CONFIRMATION')
    const originalToken = approvalTokenFor(gate)!
    const finished = await service!.approve(agent, run.id, undefined, originalToken, ['money'])
    expect(finished.status).toBe('completed')
    const target = finished.repositoryTargets[0]!
    expect(target.deliveryBranch).toBe('helios-er-123456')
    expect(git(target.path, 'log', '-1', '--pretty=%B')).toBe('feat(er-123456): 修复支付回调重复入账')

    writeFileSync(join(workspace, 'upstream.txt'), 'advanced\n')
    git(workspace, 'add', 'upstream.txt')
    git(workspace, 'commit', '-qm', 'advance source before applying')
    await service!.rebase(agent, run.id, undefined, deliveryTokenFor(run))
    await expect(service!.merge(agent, run.id, deliveryTokenFor(run))).rejects.toThrow(/confirmed/)
    await service!.revalidate(agent, run.id, deliveryTokenFor(run))
    const next = await waitFor(run.id, r => r.status === 'waiting_approval')
    expect(next.stages.development!.visits).toBe(2)
    await expect(service!.approve(agent, run.id, undefined, originalToken, ['money'])).rejects.toThrow('STALE_APPROVAL')
    await service!.approve(agent, run.id, undefined, approvalTokenFor(next)!, ['money'])
    await service!.merge(agent, run.id, deliveryTokenFor(next))

    expect(git(workspace, 'rev-parse', 'HEAD')).toBe(next.repositoryTargets[0]!.deliveryHead)
    expect(git(workspace, 'log', '-1', '--pretty=%B')).toBe('feat(er-123456): 修复支付回调重复入账')
  })

  it('switches source branches and rebases a completed delivery through the service', async () => {
    writeProjectConfig(`workflows:
  delivery:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: development}
      development:
        agent: development
        outcomes: [completed]
        on: {completed: '@complete'}
`)
    initRepository()
    setup({ requirements: [completed()], development: [completed([criterion('met', ['code'])])] })
    const run = await startTestRun(service!, agent, 'rebase service control', 'delivery')
    await waitFor(run.id, candidate => candidate.status === 'completed')
    const baseBranch = git(workspace, 'branch', '--show-current')
    git(workspace, 'switch', '-c', 'release')
    writeFileSync(join(workspace, 'release.txt'), 'release\n')
    git(workspace, 'add', '-A')
    git(workspace, 'commit', '-qm', 'release advance')
    const releaseHead = git(workspace, 'rev-parse', 'HEAD')
    git(workspace, 'switch', baseBranch)

    const branches = await service!.refreshBranches(agent, run.id)
    expect(branches.repositoryTargets[0]?.sourceBranches).toEqual(expect.arrayContaining([baseBranch, 'release']))
    const rebased = await service!.rebase(agent, run.id, ['release'], deliveryTokenFor(run))
    expect(rebased.integration?.status).toBe('succeeded')
    expect(git(workspace, 'branch', '--show-current')).toBe('release')
    expect(rebased.repositoryTargets[0]?.deliveryBase).toBe(releaseHead)
    await expect(service!.revalidate(agent, run.id, deliveryTokenFor(run))).rejects.toThrow(/no rebase result waiting/)
  })

  it('pauses for human approval when review defers a criterion, then completes', async () => {
    const baseline = [
      criterion('pending'),
      { id: 'AC-002', text: 'browser smoke passes', status: 'pending' as const, evidence: [] },
    ]
    const reviewed = [
      criterion('met', ['code', 'review']),
      {
        id: 'AC-002', text: 'browser smoke passes', status: 'deferred' as const,
        evidence: [
          { kind: 'code' as const, detail: 'the source change exists', reference: 'src/feature.ts' },
          { kind: 'review' as const, detail: 'needs Dev login and backend data', reference: 'manual checklist' },
        ],
      },
    ]
    setup({
      requirements: [completed(baseline)],
      design: [completed(baseline)],
      development: [completed(baseline)],
      review: [{ outcome: 'approved', summary: 'approved with manual QA', artifact: '# approved', acceptanceCriteria: reviewed }],
    })
    const started = await startTestRun(service!, agent, 'defer a manual check')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    const paused = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'review')
    expect(paused.stages.review?.status).toBe('waiting_approval')
    const approved = await approveCurrent(paused.id)
    expect(approved.status).toBe('completed')
    expect(approved.approvalHistory.at(-1)).toMatchObject({
      stage: 'review', action: 'approved', deferredCriteria: ['AC-002'],
    })
  })

  it('routes a rejection at a deferred gate to the stage rework branch', async () => {
    const baseline = [
      criterion('pending'),
      { id: 'AC-002', text: 'browser smoke passes', status: 'pending' as const, evidence: [] },
    ]
    const reviewed = [
      criterion('met', ['code', 'review']),
      {
        id: 'AC-002', text: 'browser smoke passes', status: 'deferred' as const,
        evidence: [
          { kind: 'code' as const, detail: 'the source change exists', reference: 'src/feature.ts' },
          { kind: 'review' as const, detail: 'needs Dev login and backend data', reference: 'manual checklist' },
        ],
      },
    ]
    setup({
      requirements: [completed(baseline)],
      design: [completed(baseline)],
      development: [completed(baseline)],
      review: [{ outcome: 'approved', summary: 'approved with manual QA', artifact: '# approved', acceptanceCriteria: reviewed }],
    })
    const started = await startTestRun(service!, agent, 'reject a deferred approval')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    const paused = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'review')
    const rejected = await service!.reject(agent, 'manual check is not acceptable', paused.id, approvalTokenFor(paused)!)
    expect(rejected.currentStage).toBe('development')
    expect(rejected.approvalHistory.at(-1)).toMatchObject({ stage: 'review', action: 'rejected', target: 'development' })
    await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'development')
  })

  it('pauses on a failed environment preflight before spawning development', async () => {
    writeProjectConfig('environment:\n  checks:\n    - name: broken-toolchain\n      command: [node, -e, "process.exit(1)"]\n')
    initRepository()
    setup(successfulResponses())
    const started = await startTestRun(service!, agent, 'environment preflight pause')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    const paused = await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'development')
    expect(paused.error).toContain('环境预检失败')
    expect(paused.error).toContain('broken-toolchain')
    expect(paused.error).toContain(`/helios resume --run ${started.id}`)
    expect(paused.stages.development?.history.at(-1)?.status).toBe('failed')
    expect(calls).toEqual(['requirements', 'design'])
  })

  it('pauses a blocked testing result for a human instead of routing it to development', async () => {
    initRepository()
    const responses = successfulResponses()
    responses.testing = [
      {
        outcome: 'blocked', summary: 'archive source is missing', artifact: '# blocked',
        acceptanceCriteria: [criterion('pending')],
      },
      responses.testing![0]!,
    ]
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'blocked testing')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    const blocked = await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'testing')
    expect(verificationResult(blocked).testing).toBe('blocked')
    expect(blocked.stages.testing?.visits).toBe(1)
    expect(blocked.stages.development?.visits).toBe(2)
    expect(calls.filter(item => item === 'development')).toHaveLength(2)
    expect(blocked.stages.testing?.history.at(-1)?.output?.outcome).toBe('blocked')
    await service!.resume(agent, 'environment repaired', started.id)
    const accepted = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'testing')
    expect(accepted.stages.testing?.visits).toBe(2)
    expect(accepted.stages.development?.visits).toBe(2)
    expect(verificationResult(accepted).testing).toBe('passed')
  })

  it('requires explicit review confirmation when a protected infrastructure file changes', async () => {
    initRepository()
    const responses = successfulResponses()
    responses.review = [responses.review![1]!]
    responses.development = [responses.development![0]!]
    setup(responses, true, {}, false, input => {
      if (input.id === 'development') writeFileSync(join(input.cwd, 'test-setup.js'), '// changed test runtime\n')
      return defaultChildScript(input)
    })
    const started = await startTestRun(service!, agent, 'protected test setup change')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id)
    const waiting = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'review')
    expect(waiting.protectedChanges).toContainEqual(expect.objectContaining({ path: 'test-setup.js' }))
    expect(waiting.stages.review?.history.at(-1)?.output?.findings).toContainEqual(expect.objectContaining({
      severity: 'medium', message: expect.stringContaining('test-setup.js'),
    }))
    await approveCurrent(waiting.id)
    const accepted = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'testing')
    expect(accepted.approvalHistory.at(-1)).toMatchObject({
      stage: 'review', action: 'approved',
      scopeChanges: [expect.objectContaining({ path: 'test-setup.js' })],
    })
  })

  it('pauses conflicting custom outcomes and reruns both repositories with feedback', async () => {
    const sibling = join(root, 'sibling')
    mkdirSync(sibling)
    writeProjectConfig(`repositoryRoots: [../sibling]
workflows:
  assess:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: classify}
      classify:
        agent: design
        outcomes: [ready, blocked]
        on: {ready: '@complete', blocked: '@fail'}
        maxVisits: 1
`)
    initRepository()
    initRepository(sibling)
    const ready = { ...completed(), outcome: 'ready', summary: 'ready', artifact: 'verified' }
    const blocked = { ...completed(), outcome: 'blocked', summary: 'blocked', artifact: 'unresolved issue' }
    setup({ requirements: [{ ...completed(), repositoryPaths: [workspace, sibling], repositoryRoles: changeRoles(workspace, sibling) }], design: [ready, blocked, ready, ready] })
    const run = await startTestRun(service!, agent, 'classify repositories', 'assess')
    const paused = await waitFor(run.id, r => r.status !== 'running')
    expect(paused.status).toBe('paused')
    expect(paused.currentStage).toBe('classify')
    expect(paused.error).toContain('workspace: ready')
    expect(paused.error).toContain('sibling: blocked')
    expect(paused.error).toContain(`/helios resume --run ${run.id}`)
    const first = paused.stages.classify!.history[0]!
    expect(first.output).toBeUndefined()
    expect(first.repositoryExecutions.map(r => r.output?.artifact)).toEqual(['verified', 'unresolved issue'])
    const feedback = 'Recheck both repositories against the updated acceptance criteria.'
    await service!.resume(agent, feedback, run.id)
    const done = await waitFor(run.id, r => r.status !== 'running')
    expect(done.status).toBe('completed')
    expect(done.stages.classify!.history.map(a => a.status)).toEqual(['failed', 'completed'])
    expect(done.stages.classify!.history[0]!.repositoryExecutions).toEqual(first.repositoryExecutions)
    expect(done.stages.classify!.history[1]!.output?.outcome).toBe('ready')
    expect(calls).toEqual(['requirements', 'design', 'design', 'design', 'design'])
    for (const activation of activationOptions.slice(-2)) expect(JSON.stringify(activation.prompt)).toContain(feedback)
  })

  it('does not reuse all completed repositories after an aggregate failure', async () => {
    const sibling = join(root, 'sibling')
    mkdirSync(sibling)
    writeProjectConfig(`repositoryRoots: [../sibling]
workflows:
  assess:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: classify}
      classify:
        agent: design
        outcomes: [ready, blocked]
        on: {ready: '@complete', blocked: '@fail'}
        maxVisits: 1
`)
    initRepository()
    initRepository(sibling)
    const criterion = (text: string) => [{ id: 'AC-001', text, status: 'met', evidence: [] }]
    const endpoint = (type: string) => ({ name: 'invoice', method: 'POST', path: '/invoice', auth: 'none', request: [], response: [{ name: 'code', type }], errors: [], callers: [] })
    const first = { ...completed(), outcome: 'ready', acceptanceCriteria: criterion('same'), interfaces: [endpoint('string')] }
    const second = { ...completed(), outcome: 'ready', acceptanceCriteria: criterion('same'), interfaces: [endpoint('number')] }
    const fixed = { ...completed(), outcome: 'ready', acceptanceCriteria: criterion('same'), interfaces: [endpoint('string')] }
    setup({ requirements: [{ ...completed(), repositoryPaths: [workspace, sibling], repositoryRoles: changeRoles(workspace, sibling) }], design: [first, second, fixed, fixed] })
    const run = await startTestRun(service!, agent, 'resolve aggregate conflict', 'assess')
    const paused = await waitFor(run.id, r => r.status !== 'running')
    expect(paused.status).toBe('paused')
    expect(paused.error).toContain('Conflicting interface contract')
    expect(paused.stages.classify!.history[0]!.repositoryExecutions.every(item => item.status === 'completed')).toBe(true)

    await service!.resume(agent, 'Recheck both aggregate outputs with fresh evidence.', run.id)
    const done = await waitFor(run.id, r => r.status !== 'running')
    expect(done.status).toBe('completed')
    expect(done.stages.classify!.history[1]!.repositoryExecutions.every(item => item.reusedFromAttempt === undefined)).toBe(true)
    expect(calls.filter(id => id === 'design')).toHaveLength(4)
    for (const activation of activationOptions.slice(-2)) expect(JSON.stringify(activation.prompt)).toContain('Recheck both aggregate outputs')
  })

  it('reuses a completed repository when a sibling activation fails', async () => {
    const sibling = join(root, 'sibling')
    mkdirSync(sibling)
    writeProjectConfig('repositoryRoots: [../sibling]\n')
    initRepository()
    initRepository(sibling)
    const responses = successfulResponses()
    responses.requirements = [{ ...completed(), repositoryPaths: [workspace, sibling], repositoryRoles: changeRoles(workspace, sibling) }]
    responses.design = [completed()]
    mkdirSync(process.env.DSH_HOME!, { recursive: true })
    const pricing = join(process.env.DSH_HOME!, 'helios.yml')
    writeFileSync(pricing, 'tokenPricesUsdPerMillion: [{ provider: test-provider, model: test-model, input: 1, output: 1 }]\n')
    setup(responses, false, {}, false, ({ id }) => id === 'design' ? { events: [usageEvent] } : {})
    const started = await startTestRun(service!, agent, 'resume one repository')
    const paused = await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'design')
    expect(paused.stages.design!.history.at(-1)!.repositoryExecutions.map(item => item.status)).toEqual(['completed', 'failed'])
    writeFileSync(pricing, 'tokenPricesUsdPerMillion: [{ provider: test-provider, model: test-model, input: 10, output: 10 }]\n')
    responses.design!.push(completed(), completed())

    await service!.resume(agent, undefined, started.id)
    const waiting = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    const attempt = waiting.stages.design!.history.at(-1)!
    expect(attempt.repositoryExecutions.map(item => item.status)).toEqual(['completed', 'completed'])
    expect(attempt.repositoryExecutions[0]?.reusedFromAttempt).toBe(1)
    expect(attempt.repositoryExecutions[1]?.reusedFromAttempt).toBeUndefined()
    expect(attempt.usage).toMatchObject({ activations: 1, totalTokens: 100, estimatedUsd: 0.001 })
    const page = service!.store.evidence(started.id)
    const design = page.metrics.stages.find(row => row.stage === 'design')
    const receipts = page.entries.flatMap(({ fact }) => fact.kind === 'execution' && fact.stage === 'design' ? fact.usageRoutes ?? [] : [])
    expect(receipts).toMatchObject([
      { provider: 'test-provider', model: 'test-model', ratesUsdPerMillion: { input: 10 }, pricedInput: 80, pricedOutput: 20 },
      { provider: 'test-provider', model: 'test-model', ratesUsdPerMillion: { input: 1 }, pricedInput: 80, pricedOutput: 20 },
    ])
    expect(design).toMatchObject({ agent: 'design', attempts: 2, usage: { activations: 2, measured: 2, priced: 2, totalTokens: 200 } })
    expect(design?.usage?.estimatedUsd).toBeCloseTo(0.0011, 10)
    const pilot = service!.store.pilot({ days: 1 })
    expect(pilot.total.usage).toEqual(page.metrics.usage)
    expect(pilot.byRisk[0]?.usage).toEqual(page.metrics.usage)
    expect(JSON.stringify(pilot)).not.toMatch(/test-provider|test-model/)
    expect(calls.filter(id => id === 'design')).toHaveLength(3)
    await service!.cancel(agent, started.id)
  })

  it('retries a failed stage after adding one attempt', async () => {
    writeProjectConfig(`workflows:
  assess:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: classify}
      classify:
        agent: design
        outcomes: [ready, blocked]
        on: {ready: '@complete', blocked: '@fail'}
`)
    const ready = { ...completed(), outcome: 'ready', summary: 'ready', artifact: 'verified' }
    const blocked = { ...completed(), outcome: 'blocked', summary: 'blocked', artifact: 'unresolved issue' }
    setup({ requirements: [completed()], design: [blocked, ready] })
    const run = await startTestRun(service!, agent, 'classify once', 'assess')
    const failed = await waitFor(run.id, r => r.status === 'failed')
    expect(failed.error).toContain('Workflow failed at stage classify')
    await service!.retry(agent, undefined, run.id)
    const done = await waitFor(run.id, r => r.status === 'completed')
    expect(JSON.stringify(activationOptions.at(-1)?.prompt)).toContain('Workflow failed at stage classify')
    expect(done.stages.classify?.history.map(execution => execution.output?.outcome)).toEqual(['blocked', 'ready'])
  })

  it('sends the complete acceptance baseline even when the requirements artifact is truncated', async () => {
    const criteria = [
      { id: 'AC-001', text: 'first criterion', status: 'pending' as const },
      { id: 'AC-002', text: 'second criterion', status: 'pending' as const },
    ]
    const responses = successfulResponses()
    responses.requirements = [{
      ...completed(),
      artifact: `# requirements\n${'x'.repeat(30000)}`,
      acceptanceCriteria: criteria,
    }]
    responses.design = [{ outcome: 'completed', summary: 'design', artifact: '# design', acceptanceCriteria: criteria }]
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'long requirements')
    await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    const design = activationOptions.filter(options => String(options.label).startsWith('design:')).at(-1)
    const prompt = JSON.stringify(design?.prompt)
    expect(prompt).toContain('- AC-002: second criterion')
    expect(prompt).toContain('helios-artifacts')
    expect(prompt).toContain('requirements-1.md')
    expect(prompt.length).toBeLessThan(20000)
    const artifact = stageArtifactPath(started.id, 'requirements', 1)
    expect(existsSync(artifact)).toBe(true)
    const content = readFileSync(artifact, 'utf8')
    expect(content.length).toBeGreaterThan(30000)
    expect(content).toContain('x'.repeat(30000))
  })

  it('blocks review when checks.onMismatch rejects the real diff', async () => {
    writeProjectConfig('checks:\n  onMismatch: block\n')
    initRepository()
    const responses = successfulResponses()
    responses.review = [responses.review![1]!]
    setup(responses)
    const started = await startTestRun(service!, agent, 'strict impact-map review')
    await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    started.coverage = coverageSchema.parse({ cells: [{ end: 'frontend', decision: 'change', reason: 'A frontend file must change' }] })
    service!.store.save(agent, started)
    await approveCurrent(started.id)

    const paused = await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'review')
    expect(paused.error).toContain('checks.onMismatch=block')
    expect(paused.error).toContain('frontend')
    expect(paused.stages.testing?.visits).toBe(0)
  })

  it('pins separately approved commits for both repositories', async () => {
    const sibling = join(root, 'sibling')
    mkdirSync(sibling)
    writeProjectConfig('repositoryRoots: [../sibling]\n')
    initRepository()
    initRepository(sibling)
    const responses = successfulResponses()
    responses.requirements = [{ ...completed(), repositoryPaths: [workspace, sibling], repositoryRoles: changeRoles(workspace, sibling) }]
    responses.design!.push(completed())
    responses.review = [responses.review![1]!, responses.review![1]!]
    responses.testing!.push(responses.testing![0]!)
    setup(responses, true)
    const started = await startTestRun(service!, agent, 'multi-repository delivery')
    await waitFor(started.id, r => r.status === 'waiting_approval')
    await approveCurrent(started.id)
    await waitFor(started.id, r => r.status === 'waiting_approval' && r.currentStage === 'testing')
    const approved = await approveCurrent(started.id)
    const revisions = Object.fromEntries(approved.repositoryTargets.map(target => [target.sourcePath, git(target.path, 'rev-parse', 'HEAD')]))
    expect(new Set(Object.values(revisions)).size).toBe(2)
    expect(approved.approvalHistory.at(-1)?.repositoryRevisions).toEqual(revisions)
    for (const stage of ['development', 'review', 'testing']) {
      expect(approved.stages[stage]?.history[0]?.repositoryRevisions).toEqual(revisions)
    }
    expect(calls).toEqual([
      'requirements',
      'design', 'design',
      'development', 'development',
      'review', 'review',
      'testing', 'testing',
    ])
  })

  it('escalates from the real diff, retries missing L4 evidence and binds each acknowledgement to the tested version', async () => {
    initRepository()
    const responses = successfulResponses()
    responses.review = [responses.review![1]!]
    responses.testing!.push({ ...responses.testing![0], checks: ['access', 'money'].map(reason => ({
      name: `[risk:${reason}] boundary cases`, status: 'passed', command: 'pnpm test',
    })) })
    setup(responses, true, {}, false, input => {
      if (input.id === 'development') writeFileSync(join(input.cwd, 'feature'), 'checkPermissions(paymentAmount)\n')
      return defaultChildScript(input)
    })
    const { id } = await startTestRun(service!, agent, 'improve the form')
    const design = await waitFor(id, r => r.status === 'waiting_approval')
    expect(design.risk?.level).toBe('L3')
    await approveCurrent(id)
    const paused = await waitFor(id, r => r.status === 'paused')
    expect(paused.error).toContain('[risk:access], [risk:money]')
    expect(paused.stages.testing?.history[0]?.output).toBeUndefined()
    expect(paused.stages.review?.history[0]?.risk).toEqual({ level: 'L4', reasons: ['access', 'money'] })
    expect(paused.stages.testing?.history[0]?.status).toBe('failed')
    await expect(service!.skip(agent, 'skip', id)).rejects.toThrow('L4')
    await service!.resume(agent, undefined, id)
    const waiting = await waitFor(id, r => r.status === 'waiting_approval')
    expect(calls.filter(item => item === 'testing')).toHaveLength(2)
    const token = approvalTokenFor(waiting)!
    for (const keys of [undefined, ['access'], ['money', 'money'], ['money', 'access', 'sensitive']]) {
      await expect(service!.approve(agent, id, 'looks good', token, keys)).rejects.toThrow('RISK_CONFIRMATION')
    }
    expect(waiting.approvalHistory).toHaveLength(1)
    const done = await service!.approve(agent, id, 'checked boundaries', token, ['money', 'access'])
    expect(done.status).toBe('completed')
    expect(done.approvalHistory.at(-1)?.riskAcknowledgements).toEqual(['access', 'money'])
    const activity = await service!.activity(agent, { runId: id })
    expect(activity.entries[0]?.fact).toMatchObject({ kind: 'decision', riskAcknowledgements: ['access', 'money'] })
    expect(activity.entries[2]?.fact).toMatchObject({ kind: 'execution', risk: { level: 'L4' }, attempt: 2 })
    const altered = structuredClone(done)
    altered.approvalHistory.at(-1)!.riskAcknowledgements = ['money']
    expect(verificationBlock(altered)).toBe('verificationRequired')
    const missing = structuredClone(done)
    missing.stages.testing!.history.at(-1)!.output!.checks.pop()
    expect(verificationBlock(missing)).toBe('verificationRequired')
    expect((await service!.apply(agent, id, deliveryTokenFor(done))).deliveryState).toBe('applied')
  })

  it('requires an explicit final decision even if testing was disabled in an L4 workflow', async () => {
    initRepository()
    const responses = successfulResponses()
    responses.review = [responses.review![1]!]
    setup(responses, false)
    const { id } = await startTestRun(service!, agent, 'adjust access permissions')
    await waitFor(id, r => r.status === 'waiting_approval')
    await approveCurrent(id)
    const waiting = await waitFor(id, r => r.status === 'waiting_approval' || r.status === 'completed')
    expect(waiting.currentStage).toBe('review')
    await expect(approveCurrent(id)).rejects.toThrow('RISK_CONFIRMATION')
    await service!.approve(agent, id, undefined, approvalTokenFor(waiting)!, ['access'])
    const done = await waitFor(id, r => r.status === 'completed')
    expect(verificationResult(done)).toMatchObject({ finalApproval: 'performed', testing: 'skipped' })
    expect(calls).not.toContain('testing')
  })

  it('cannot apply a skipped isolated test until review, testing and final approval finish', async () => {
    initRepository()
    const responses = successfulResponses()
    responses.review = [responses.review![1]!, responses.review![1]!]
    responses.testing!.push(responses.testing![0]!)
    setup(responses, true, {}, false, input => input.id === 'testing' && input.attempt === 1 ? {} : defaultChildScript(input))
    const { id } = await startTestRun(service!, agent, 'verify skipped delivery')
    await waitFor(id, r => r.status === 'waiting_approval' && r.currentStage === 'design')
    await approveCurrent(id)
    await waitFor(id, r => r.status === 'paused' && r.currentStage === 'testing')
    const skipped = await service!.skip(agent, 'Missing shell evidence', id)
    expect(verificationResult(skipped).testing).toBe('skipped')
    await expect(service!.apply(agent, id, deliveryTokenFor(skipped))).rejects.toThrow('/helios revalidate')
    await expect(service!.merge(agent, id, deliveryTokenFor(skipped))).rejects.toThrow('/helios revalidate')
    expect(existsSync(join(workspace, 'feature'))).toBe(false)
    await service!.revalidate(agent, id, deliveryTokenFor(skipped))
    const waiting = await waitFor(id, r => r.status === 'waiting_approval' && r.currentStage === 'testing')
    expect(waiting.approvalHistory.at(-1)?.action).toBe('skipped')
    expect(waiting.stages.testing!.skip).toBeUndefined()
    // The delivery SHA did not change, so revalidation reuses the approved
    // review instead of spending another visit on identical evidence.
    expect(waiting.stages.review!.visits).toBe(1)
    expect(verificationResult(waiting).testing).toBe('passed')
    await approveCurrent(id)
    expect((await service!.apply(agent, id, deliveryTokenFor(await service!.get(agent, id)))).deliveryState).toBe('applied')
  })

  it('reruns review, testing and final approval on the new base without rewriting any earlier evidence', async () => {
    initRepository()
    const responses = successfulResponses()
    responses.review = [responses.review![1]!, responses.review![1]!]
    responses.testing!.push(responses.testing![0]!)
    setup(responses, true)
    const { id } = await startTestRun(service!, agent, 'verify replayed delivery')
    await waitFor(id, r => r.status === 'waiting_approval' && r.currentStage === 'design')
    await approveCurrent(id)
    await waitFor(id, r => r.status === 'waiting_approval' && r.currentStage === 'testing')
    const original = await approveCurrent(id)
    const evidence = structuredClone(original.stages.testing!.history[0])
    const decision = structuredClone(original.approvalHistory.at(-1))
    const before = await service!.evidence(agent, id)
    expect(original.workflowCompletedAt).toBeDefined()
    expect(before.metrics).toMatchObject({ decisions: 2, firstAcceptance: 'approved', approvalWaitMs: expect.any(Number), reworkRequests: 0 })
    expect(before.entries[0]?.fact).toMatchObject({ kind: 'decision', stage: 'testing', action: 'approved', attempt: 1, approvalBasis: expect.stringMatching(/^[a-f0-9]{64}$/) })
    writeFileSync(join(workspace, 'upstream.txt'), 'new base\n')
    git(workspace, 'add', 'upstream.txt')
    git(workspace, 'commit', '-qm', 'advance base')
    const replay = await service!.rebase(agent, id, undefined, deliveryTokenFor(original))
    expect(verificationResult(replay)).toEqual({ testing: 'stale', finalApproval: 'stale' })
    await expect(service!.apply(agent, id, deliveryTokenFor(replay))).rejects.toThrow(/must be confirmed/)
    await service!.revalidate(agent, id, deliveryTokenFor(replay))
    const waiting = await waitFor(id, r => r.status === 'waiting_approval' && r.currentStage === 'testing')
    expect(waiting.stages.review!.visits).toBe(2)
    expect(waiting.stages.testing!.history[0]).toEqual(evidence)
    expect(waiting.approvalHistory.at(-1)).toEqual(decision)
    expect(verificationResult(waiting)).toEqual({ testing: 'passed', finalApproval: 'stale' })
    const accepted = await approveCurrent(id)
    expect(verificationResult(accepted)).toEqual({ testing: 'passed', finalApproval: 'performed' })
    expect(await service!.apply(agent, id, deliveryTokenFor(accepted))).toMatchObject({ deliveryState: 'applied', workflowCompletedAt: accepted.workflowCompletedAt })
    const after = await service!.evidence(agent, id)
    expect(after.entries.slice(-before.entries.length)).toEqual(before.entries)
    expect(after.entries.slice(0, 7).map(item => item.fact.kind)).toEqual(['delivery', 'decision', 'approval_requested', 'execution', 'execution', 'accept_rebase', 'rebase'])
    expect(after.entries[3]?.fact).toMatchObject({ stage: 'testing', attempt: 2, revision: accepted.repositoryTargets[0]!.deliveryHead })
    expect(after.entries[6]?.fact).toMatchObject({ fromHead: evidence!.revision, toHead: accepted.repositoryTargets[0]!.deliveryHead })
    const activity = await service!.activity(agent, { runId: id })
    expect(activity.entries[0]?.fact).toMatchObject({ kind: 'delivery', state: 'applied', revisions: [{ revision: accepted.repositoryTargets[0]!.deliveryHead }] })
    expect(activity.metrics).toMatchObject({ decisions: 5, firstAcceptance: 'approved', reworkRequests: 0 })
    expect(activity.entries[0]?.fact).toMatchObject({ verified: true })
    expect((await service!.pilot(agent, { days: 7 })).total).toMatchObject({
      applied: 1, verifiedApplied: 1, unratedApplied: 0, firstApproved: 1, timed: 1, decisions: 5, reworkRequests: 0,
    })
    await expect(service!.pilot({ session: { id: 'child' } } as Agent, { days: 7 })).rejects.toThrow('Nested agents')
    const childAgent = { session: { id: 'child' } } as Agent
    const create = { action: 'create', code: 'B1', days: 30 } as const
    await expect(service!.cohort(childAgent, create)).rejects.toThrow('Nested agents')
    expect((await service!.cohort(agent, create)).report?.helios.verifiedApplied).toBe(1)
    await expect(service!.quality(childAgent, { action: 'confirm', runId: id, revision: 0 })).rejects.toThrow('Nested agents')
    await expect(service!.dueReviews(childAgent)).rejects.toThrow('Nested agents')
    expect((await service!.quality(agent, { action: 'show', runId: id })).status).toBe('observing')
    expect((await service!.dueReviews(agent)).items).toHaveLength(0)
    const entry = { action: 'add', runId: id, category: 'delivery', seconds: 90, revision: 0 } as const
    await expect(service!.effort({ session: { id: 'child' } } as Agent, entry)).rejects.toThrow('Nested agents')
    const logged = await service!.effort(agent, entry)
    expect(logged.confirmed).toBe(false)
    await service!.effort(agent, { action: 'confirm', runId: id, revision: logged.revision, runVersion: logged.runVersion })
    expect((await service!.pilot(agent, { days: 7 })).total.effort).toMatchObject({ secondsPerVerifiedApply: 90, confirmedSamples: 1 })
    expect((await service!.activity(agent, { runId: id })).metrics.decisions).toBe(5)
    expect(activity.entries[3]?.fact).not.toHaveProperty('repositories')
  })

  it('pauses on verification side effects and resumes only testing after explicit cleanup', async () => {
    writeProjectConfig(`workflows:
  default:
    stages:
      review:
        approval: true
        approvalOn: [approved]
        rejectTo: development
        maxVisits: 2
`)
    initRepository()
    const responses = successfulResponses()
    responses.testing!.push(responses.testing![0]!)
    setup(responses, true, {}, false, input => {
      if (input.id === 'testing' && input.attempt === 1) {
        writeFileSync(join(input.cwd, 'build-output'), 'generated by the build\n')
      }
      return defaultChildScript(input)
    })
    const { id } = await startTestRun(service!, agent, 'preserve verified evidence during build cleanup')
    await waitFor(id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(id)
    const review = await waitFor(id, run => run.status === 'waiting_approval' && run.currentStage === 'review')
    expect(review.stages.review?.visits).toBe(2)
    await approveCurrent(id)

    const paused = await waitFor(id, run => run.status === 'paused' && run.currentStage === 'testing')
    const target = paused.repositoryTargets[0]!
    expect(paused.error).toContain('build-output')
    expect(paused.error).toContain('没有自动提交、清理或转交开发')
    expect(paused.stages.review?.visits).toBe(2)
    expect(paused.stages.development?.visits).toBe(2)
    expect(paused.stages.testing?.history[0]?.status).toBe('failed')
    expect(paused.stages.testing?.history[0]?.output).toBeUndefined()
    expect(paused.stages.testing?.history[0]?.repositoryExecutions[0]?.output?.outcome).toBe('passed')
    expect(target.deliveryHead).toBe(review.repositoryTargets[0]?.deliveryHead)
    expect(existsSync(join(target.path, 'build-output'))).toBe(true)
    expect(calls).toEqual(['requirements', 'design', 'development', 'review', 'development', 'review', 'testing'])

    // Recovery is explicit: the host never guesses whether a dirty file is a
    // generated artifact or a real source edit, and never commits it for cleanup.
    rmSync(join(target.path, 'build-output'))
    await service!.resume(agent, undefined, id)
    const testing = await waitFor(id, run => run.status === 'waiting_approval' && run.currentStage === 'testing' && run.stages.testing?.visits === 2)
    expect(testing.stages.review?.visits).toBe(2)
    expect(testing.stages.development?.visits).toBe(2)
    expect(testing.stages.testing?.history[1]?.output?.outcome).toBe('passed')
    expect(testing.approvalHistory.map(item => item.stage)).toEqual(['design', 'review'])
    expect(calls).toEqual(['requirements', 'design', 'development', 'review', 'development', 'review', 'testing', 'testing'])
    expect(existsSync(join(target.path, 'build-output'))).toBe(false)
  })

  it('reuses positive verification and its approval after a no-op cleanup at maxVisits', async () => {
    writeProjectConfig(`workflows:
  default:
    stages:
      review:
        approval: true
        approvalOn: [approved]
        rejectTo: development
        maxVisits: 2
`)
    initRepository()
    const responses = successfulResponses()
    responses.development!.push(responses.development![1]!)
    responses.testing!.push(responses.testing![0]!)
    setup(responses, true, {}, false, input => {
      if (input.id === 'development' && input.attempt === 3) {
        writeFileSync(join(input.cwd, 'feature'), '2')
        rmSync(join(input.cwd, 'build-output'), { force: true })
      }
      return defaultChildScript(input)
    })
    const { id } = await startTestRun(service!, agent, 'reuse verified evidence after a no-op cleanup')
    await waitFor(id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(id)
    await waitFor(id, run => run.status === 'waiting_approval' && run.currentStage === 'review')
    await approveCurrent(id)
    const firstTesting = await waitFor(id, run => run.status === 'waiting_approval' && run.currentStage === 'testing')
    const target = firstTesting.repositoryTargets[0]!
    const originalHead = target.deliveryHead
    const reviewEvidence = structuredClone(firstTesting.stages.review!.history)
    const reviewDecision = structuredClone(firstTesting.approvalHistory.at(-1))

    // Final-approval drift still routes through development. This cleanup does
    // not change the tree, so both prior positive verdicts remain valid.
    writeFileSync(join(target.path, 'build-output'), 'generated outside testing\n')
    await approveCurrent(id)
    const recovered = await waitFor(id, run => run.status === 'waiting_approval' && run.currentStage === 'testing' && run.stages.development?.visits === 3)
    expect(recovered.stages.development?.history[2]?.revision).toBe(originalHead)
    expect(recovered.stages.review?.visits).toBe(2)
    expect(recovered.stages.review?.history).toEqual(reviewEvidence)
    expect(recovered.approvalHistory.at(-1)).toEqual(reviewDecision)
    expect(recovered.stages.testing?.visits).toBe(2)
    expect(recovered.approvalHistory.map(item => item.stage)).toEqual(['design', 'review'])
    expect(calls).toEqual(['requirements', 'design', 'development', 'review', 'development', 'review', 'testing', 'development', 'testing'])
    expect(existsSync(join(target.path, 'build-output'))).toBe(false)
    await approveCurrent(id)
    const completed = await waitFor(id, run => run.status === 'completed')
    expect(verificationBlock(completed)).toBeUndefined()
  })

  it.each(['dirty', 'head'])('revalidates development after %s drift before final approval', async drift => {
    initRepository()
    const responses = successfulResponses()
    responses.review = [responses.review![1]!, responses.review![1]!]
    responses.testing!.push(responses.testing![0]!)
    setup(responses, true)
    const run = await startTestRun(service!, agent, 'checkpoint delivery')
    await waitFor(run.id, r => r.status === 'waiting_approval' && r.currentStage === 'design')
    await approveCurrent(run.id)
    const waiting = await waitFor(run.id, r => r.status === 'waiting_approval' && r.currentStage === 'testing')
    const target = waiting.repositoryTargets[0]!
    const initial = git(target.path, 'rev-parse', 'HEAD')
    for (const stage of ['development', 'review', 'testing']) {
      expect(waiting.stages[stage]!.history[0]!.repositoryRevisions[target.sourcePath]).toBe(initial)
    }
    writeFileSync(join(target.path, 'extra'), 'updated')
    if (drift === 'head') {
      git(target.path, 'add', 'extra')
      git(target.path, 'commit', '-qm', 'unexpected advance')
    }
    const rework = await approveCurrent(run.id)
    expect(rework.currentStage).toBe('development')
    expect(rework.approvalHistory.map(item => item.stage)).toEqual(['design'])
    if (drift === 'head') {
      const blocked = await waitFor(run.id, r => r.status === 'paused')
      expect(blocked.error).toMatch(/new commits|history changed/)
      expect(blocked.repositoryTargets[0]?.deliveryHead).toBe(initial)
      expect(blocked.approvalHistory.map(item => item.stage)).toEqual(['design'])
      return
    }
    const verified = await waitFor(run.id, r => r.status === 'waiting_approval' && r.currentStage === 'testing')
    const finalHead = git(target.path, 'rev-parse', 'HEAD')
    expect(finalHead).not.toBe(initial)
    for (const stage of ['development', 'review', 'testing']) {
      expect(verified.stages[stage]!.history.map(item => item.repositoryRevisions[target.sourcePath])).toEqual([initial, finalHead])
    }
    const approved = await approveCurrent(run.id)
    expect(approved.approvalHistory.at(-1)?.repositoryRevisions[target.sourcePath]).toBe(finalHead)
    expect(approved.status).toBe('completed')
  })

  it('runs testing and final acceptance with the built-in standard defaults', async () => {
    setup(successfulResponses(), undefined, {}, true)
    const started = await startTestRun(service!, agent, 'standard delivery with quality gates')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(design.id, 'design accepted')
    const testing = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'testing')
    expect(testing.stages.testing?.visits).toBe(1)
    await approveCurrent(testing.id, 'delivery accepted')
    const completedRun = await waitFor(started.id, run => run.status === 'completed')
    expect(completedRun.approvalHistory.map(decision => decision.stage)).toEqual(['design', 'testing'])
    expect(calls).toEqual(['requirements', 'design', 'development', 'review', 'development', 'review', 'testing'])
  })

  it('skips testing and final acceptance when testing is explicitly disabled', async () => {
    setup(successfulResponses())
    const started = await startTestRun(service!, agent, 'deliver a feature')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')

    await approveCurrent(design.id, 'design accepted')
    const completedRun = await waitFor(started.id, run => run.status === 'completed')

    expect(completedRun.stages.testing?.visits).toBe(0)
    expect(completedRun.stages.testing?.status).toBe('completed')
    expect(completedRun.stages.testing?.history).toEqual([])
    expect(completedRun.approvalHistory.map(decision => decision.stage)).toEqual(['design'])
    expect(calls).toEqual(['requirements', 'design', 'development', 'review', 'development', 'review'])
  })

  it('deletes only terminal runs without pending isolated changes', async () => {
    setup(successfulResponses())
    const started = await startTestRun(service!, agent, 'delete a delivered feature')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await expect(service!.delete(agent, started.id)).rejects.toThrow(/Cancel it first/)

    await approveCurrent(design.id, 'design accepted')
    const completedRun = await waitFor(started.id, run => run.status === 'completed')
    completedRun.deliveryState = 'pending'
    service!.store.save(agent, completedRun)
    await expect(service!.delete(agent, started.id)).rejects.toThrow(/Apply or discard/)

    completedRun.deliveryState = 'discarded'
    service!.store.save(agent, completedRun)
    const impact = await service!.deletionImpact(agent, started.id)
    const deleted = await service!.delete(agent, started.id, impact.token)
    expect(deleted.deletedAt).toBeDefined()
    await expect(service!.get(agent, started.id)).rejects.toThrow(/Unknown run/)
    expect(await service!.listRuns(agent)).toEqual([])
    expect(await service!.listAllRunItems(agent)).toEqual([])
  })

  it('uses clarification pauses instead of approval gates for design needs_clarification', async () => {
    setup({
      requirements: [
        { outcome: 'needs_clarification', summary: 'details needed', artifact: 'Which behavior is required?' },
        completed(),
      ],
      design: [
        { outcome: 'needs_clarification', summary: 'design detail needed', artifact: 'Which interface?', acceptanceCriteria: [criterion('pending')] },
        completed(),
      ],
    })
    const started = await startTestRun(service!, agent, 'clarify a feature')
    const requirementsPause = await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'requirements')
    await expect(service!.resume(agent, undefined, requirementsPause.id)).rejects.toThrow(/answer the clarification/)

    await service!.resume(agent, 'The behavior is specified.', requirementsPause.id)
    const designPause = await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'design')
    expect(designPause.feedback).toContain('Which interface?')
    expect(designPause.stages.design?.status).not.toBe('waiting_approval')

    await service!.resume(agent, 'Use the existing interface.', designPause.id)
    const designApproval = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    expect(designApproval.stages.design?.visits).toBe(2)
  })

  it('stops at review when its output drops the requirements baseline', async () => {
    const responses = successfulResponses()
    responses.review = [{ outcome: 'approved', summary: 'invalid approval', artifact: '# invalid', acceptanceCriteria: [] }]
    setup(responses)
    const started = await startTestRun(service!, agent, 'deliver a feature')
    await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(started.id)

    const blocked = await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'review')
    expect(blocked.error).toMatch(/验收标准必须沿用需求基线/)
    expect(calls).toEqual(['requirements', 'design', 'development', 'review'])
    expect(blocked.stages.testing?.visits).toBe(0)
  })

  it('resumes a custom workflow whose outcome maps to @pause', async () => {
    writeProjectConfig(`workflows:
  paused-flow:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on:
          completed: design
      design:
        agent: design
        outcomes: [completed]
        on:
          completed: "@pause"
`)
    setup({
      requirements: [completed()],
      design: [completed(), completed()],
    })
    const started = await startTestRun(service!, agent, 'pause a custom workflow', 'paused-flow')
    const paused = await waitFor(started.id, run => run.status === 'paused' && run.currentStage === 'design')
    expect(paused.stages.design?.visits).toBe(1)

    await service!.resume(agent, undefined, paused.id)
    const resumed = await waitFor(started.id, run => run.status === 'paused' && (run.stages.design?.visits ?? 0) >= 2)
    expect(resumed.stages.design?.visits).toBe(2)
  })

  it('omits agentPreset for a fork backend and keeps it for spawn', async () => {
    writeProjectConfig(`agents:
  requirements:
    backend: fork
`)
    setup(successfulResponses())
    const started = await startTestRun(service!, agent, 'fork backend')
    const design = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    expect(activationOptions[0]?.agentPreset).toBeUndefined()
    expect(activationOptions[1]?.agentPreset).toBe('helios-design')
    expect(design.preflight?.warnings.some(warning => warning.includes('backend=fork'))).toBe(true)
  })

  it('remembers start inputs per session and applies them to later runs', async () => {
    setup(successfulResponses())
    expect(service!.sessionStartOptions(agent)).toEqual({ role: null, baseBranch: null, defaultRole: null })
    const first = await startTestRun(service!, agent, 'first run sets session inputs', 'default', undefined, { role: 'frontend', baseBranch: 'main' })
    await service!.cancel(agent, first.id)
    expect(service!.sessionStartOptions(agent)).toMatchObject({ role: 'frontend', baseBranch: 'main' })

    const second = await service!.start(agent, 'second run reuses remembered inputs')
    expect(second.role).toBe('frontend')
    expect(second.baseBranch).toBe('main')
    expect(second.mode).toBe('standard')
    await service!.cancel(agent, second.id)

    expect(service!.setSessionStartOptions(agent, { role: 'backend' })).toMatchObject({ role: 'backend', baseBranch: 'main' })
    const third = await service!.start(agent, 'third run after bar role update', 'default', { baseBranch: 'main' })
    expect(third.role).toBe('backend')
    await service!.cancel(agent, third.id)
  })

  it('skips technical design when design is explicitly disabled, keeping code review and testing', async () => {
    setup(successfulResponses(), undefined, { design: false }, true)
    const started = await startTestRun(service!, agent, 'skip technical design via stage switch')
    const testing = await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'testing')
    expect(testing.stages.design?.visits).toBe(0)
    expect(testing.stages.review?.visits).toBe(2)
    expect(calls).toEqual(['requirements', 'development', 'review', 'development', 'review', 'testing'])

    const promptText = (stage: AgentId): string => {
      const activation = activationOptions.find(options => String(options.label).startsWith(`${stage}:`))
      return (activation?.prompt as Array<{ text?: string }> | undefined)?.[0]?.text ?? ''
    }
    expect(promptText('development')).toContain('本次流程未启用技术设计阶段')
    expect(promptText('review')).toContain('本次流程未启用技术设计阶段')

    await approveCurrent(started.id)
    const completed = await waitFor(started.id, run => run.status === 'completed')
    expect(completed.stages.testing?.history.at(-1)?.output?.outcome).toBe('passed')
  })

  it('keeps an explicit testing disable and completes after review approval without running testing', async () => {
    setup(successfulResponses(), undefined, { testing: false })
    const started = await startTestRun(service!, agent, 'explicit testing skip')
    await waitFor(started.id, run => run.status === 'waiting_approval' && run.currentStage === 'design')
    await approveCurrent(started.id)
    const completedRun = await waitFor(started.id, run => run.status === 'completed')
    expect(completedRun.stages.testing?.visits).toBe(0)
    expect(calls).not.toContain('testing')
  })

  it('uses in-flight discovery when a queued run acquires its slot', async () => {
    setup({ requirements: [completed(), completed()], design: [completed(), completed()] })
    const discover = repository.discoverRepositories
    const gate = () => {
      let resolve!: () => void
      const promise = new Promise<void>(done => { resolve = done })
      return { promise, resolve }
    }
    const gates = [gate(), gate()] as const
    const scan = vi.spyOn(repository, 'discoverRepositories')
    for (const gate of gates) scan.mockImplementationOnce(async (...args) => {
      await gate.promise
      return discover(...args)
    })
    const first = await startTestRun(service!, agent, 'first task')
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1))
    const second = await startTestRun(service!, agent, 'queued task')
    expect(second.status).toBe('queued')
    await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2))
    gates[0].resolve()
    await waitFor(first.id, run => run.status === 'waiting_approval')
    await waitFor(second.id, run => run.status === 'running')
    gates[1].resolve()
    const finished = await waitFor(second.id, run => run.status === 'waiting_approval')
    expect(finished.repositoryDiscovery).toBeDefined()
    expect(finished.preflight?.repositoryScanComplete).toBe(true)
    const activation = activationOptions.find(options => options.label === 'requirements: queued task')
    expect(activation?.prompt).toEqual([expect.objectContaining({ text: expect.stringContaining('候选仓库:') })])
  })

  it('finishes background preflight before the requirements prompt runs', async () => {
    setup(successfulResponses())
    const started = await startTestRun(service!, agent, 'preflight a feature')
    const run = await waitFor(started.id, candidate => candidate.preflight?.repositoryScanComplete === true)
    expect(run.repositoryDiscovery).toBeDefined()
    expect(run.preflight?.repositoryCount).toBeGreaterThanOrEqual(0)
  })

  it('refuses to delete a run whose rollback is incomplete', async () => {
    setup({})
    const run = makeRun({
      id: '00000000-0000-4000-8000-0000000000ee',
      sessionId: 'session-workflow',
      status: 'completed',
      currentStage: 'testing',
      deliveryState: 'discarded',
    })
    run.integration = {
      status: 'failed',
      attempt: 1,
      conflicts: [],
      fixAttempts: [],
      rollback: { attempted: true, complete: false, errors: ['source repository is dirty'] },
    }
    service!.store.save(agent, run)
    await expect(service!.delete(agent, run.id)).rejects.toThrow(/rollback/)
  })

  it('refuses to discard when an interrupted merge cannot be recovered', async () => {
    setup({})
    const run = makeRun({
      id: '00000000-0000-4000-8000-0000000000ff',
      sessionId: 'session-workflow',
      status: 'completed',
      currentStage: 'testing',
      deliveryState: 'pending',
    })
    run.repositoryTargets = [{ sourcePath: workspace, path: workspace, isolated: true }]
    run.integration = {
      status: 'failed',
      action: 'merge',
      attempt: 1,
      conflicts: [],
      fixAttempts: [],
      resumePoints: [{
        action: 'merge',
        sourcePath: workspace,
        worktree: workspace,
        copiedFiles: [],
        sourceStatus: 'clean',
        recordedAt: new Date().toISOString(),
      }],
    }
    service!.store.save(agent, run)
    await expect(service!.discard(agent, run.id, undefined)).rejects.toThrow(/rollback|recover/i)
  })
})
