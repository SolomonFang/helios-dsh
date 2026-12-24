import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunSnapshot } from '../src/domain.js'
import { HeliosService } from '../src/runner.js'
import { buildDeliverySummary, publicRun, renderRun } from '../src/format.js'
import { startTestRun } from './helpers.js'

type Script = {
  structured?: unknown
  startError?: Error
}

const criterion = (status: 'pending' | 'unmet') => ({ id: 'AC-001', text: 'the delivered behavior works', status, evidence: [] })

const output = (outcome: string, summary = outcome, acceptanceCriteria = [criterion('pending')]) => ({
  outcome,
  summary,
  artifact: `# ${outcome}`,
  findings: [],
  checks: [],
  repositoryPaths: [],
  acceptanceCriteria,
})

const failedOutput = () => output('failed', 'the tests failed', [criterion('unmet')])

/** A workflow whose testing stage loops back into itself and exhausts maxVisits. */
const LOOP_WORKFLOW = `workflows:
  loop:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: testing}
      testing:
        agent: testing
        skipTo: '@complete'
        outcomes: [passed, failed]
        on: {passed: '@complete', failed: testing}
        maxVisits: 1
`

/** A workflow where failed testing is itself an approval gate. */
const GATED_TESTING_WORKFLOW = `workflows:
  gated:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: testing}
      testing:
        agent: testing
        approval: true
        approvalOn: [failed]
        rejectTo: requirements
        outcomes: [failed]
        on: {failed: '@complete'}
`

/** A workflow whose gated stage is design, not testing. */
const DESIGN_GATE_WORKFLOW = `workflows:
  gated-design:
    entry: requirements
    stages:
      requirements:
        agent: requirements
        outcomes: [completed]
        on: {completed: design}
      design:
        agent: design
        approval: true
        rejectTo: requirements
        outcomes: [completed]
        on: {completed: '@complete'}
`

describe('manual testing skip', () => {
  let root = ''
  let workspace = ''
  let previousHome: string | undefined
  let service: HeliosService | undefined
  let agent: Agent
  let scripts: Record<string, Script[]>

  const setup = (scripted: Record<string, Script[]>): void => {
    scripts = scripted
    const attempts = new Map<string, number>()
    agent = { session: { id: 'session-skip', header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('subagents', {
      rootOf: () => agent,
      startActivation: async (options: { label: string } & Record<string, unknown>) => {
        const id = String(options.label).split(':')[0] ?? ''
        const attempt = (attempts.get(id) ?? 0) + 1
        attempts.set(id, attempt)
        const script = scripts[id]?.[attempt - 1]
        if (!script) throw new Error(`No fake response for ${id} attempt ${attempt}`)
        if (script.startError) throw script.startError
        return {
          childId: `child-${id}-${attempt}`,
          result: Promise.resolve({ stopReason: 'completed', output: [], structured: script.structured }),
          dispose: async () => {},
        }
      },
    } as unknown as Context['subagents'])
    service = new HeliosService(ctx, { isolationEnabled: () => false })
  }

  const waitFor = async (runId: string, predicate: (run: RunSnapshot) => boolean): Promise<RunSnapshot> => {
    if (!service) throw new Error('Service is not initialized')
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const run = await service.get(agent, runId)
      if (predicate(run)) return run
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const run = await service.get(agent, runId)
    throw new Error(`Timed out at ${run.status}/${run.currentStage}: ${run.error ?? 'no error'}`)
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-skip-'))
    workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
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

  it('finishes a run whose testing stage exhausted maxVisits and records the decision', async () => {
    writeFileSync(join(workspace, '.helios.yml'), LOOP_WORKFLOW)
    setup({ requirements: [{ structured: output('completed') }], testing: [{ structured: failedOutput() }] })
    const started = await startTestRun(service!, agent, 'skip a looping test', 'loop')
    const failed = await waitFor(started.id, run => run.status === 'failed')
    expect(failed.currentStage).toBe('testing')
    expect(failed.error).toContain('maxVisits=1')
    expect(failed.error).toContain('/helios skip')

    const completed = await service!.skip(agent, 'the test environment is unavailable', failed.id)
    expect(completed.status).toBe('completed')
    expect(completed.error).toBeUndefined()
    expect(completed.stages.testing?.status).toBe('completed')
    expect(completed.stages.testing?.skip).toMatchObject({
      target: '@complete',
      reason: 'the test environment is unavailable',
    })
    expect(completed.approvalHistory.at(-1)).toMatchObject({
      stage: 'testing',
      action: 'skipped',
      outcome: 'failed',
      target: '@complete',
      feedback: 'the test environment is unavailable',
    })
    // The historical failure does not supersede the latest explicit skip.
    expect(renderRun(completed)).toContain('Verification result: testing stage skipped, final human approval skipped')
    expect(renderRun(completed)).toContain('Skipped stages: testing')
    expect(publicRun(completed).skippedStages).toEqual(['testing'])
    const summary = buildDeliverySummary(completed, 'zh')
    expect(summary).toContain('人工跳过')
    expect(summary).toContain('the test environment is unavailable')
    expect(summary).toContain('最终人工验收：已跳过')
    await expect(service!.skip(agent, 'again', completed.id)).rejects.toThrow('completed run')
  })

  it('skips testing after its agent crashes and keeps the failed attempt as evidence', async () => {
    writeFileSync(join(workspace, '.helios.yml'), LOOP_WORKFLOW)
    setup({ requirements: [{ structured: output('completed') }], testing: [{ startError: new Error('provider exploded') }] })
    const started = await startTestRun(service!, agent, 'crashed testing agent', 'loop')
    const paused = await waitFor(started.id, run => run.status === 'paused')
    expect(paused.currentStage).toBe('testing')
    expect(paused.error).toContain('Could not start stage agent')
    expect(paused.stages.testing?.history.at(-1)?.status).toBe('failed')
    await expect(service!.skip(agent, 'x'.repeat(4001), paused.id)).rejects.toThrow('4,000 characters')

    const completed = await service!.skip(agent, undefined, paused.id)
    expect(completed.status).toBe('completed')
    expect(completed.stages.testing?.history.at(-1)?.status).toBe('failed')
    expect(completed.approvalHistory.at(-1)).toMatchObject({
      action: 'skipped',
      outcome: 'failed',
      feedback: 'The human skipped the testing stage.',
    })
    expect(buildDeliverySummary(completed, 'en')).toContain('skipped by a human')
  })

  it('rejects a direct retry after the hard attempt limit', async () => {
    writeFileSync(join(workspace, '.helios.yml'), LOOP_WORKFLOW)
    setup({ requirements: [{ structured: output('completed') }], testing: [{ structured: failedOutput() }] })
    const started = await startTestRun(service!, agent, 'exhausted test retries', 'loop')
    const failed = await waitFor(started.id, run => run.status === 'failed')
    failed.stages.testing!.visits = 100
    service!.store.save(agent, failed)
    await expect(service!.retry(agent, undefined, failed.id)).rejects.toThrow('cannot be retried after limit')
    expect(renderRun(failed)).not.toContain('/helios retry')
    expect(failed.status).toBe('failed')
  })

  it('refuses to skip a gate that is waiting for a decision', async () => {
    writeFileSync(join(workspace, '.helios.yml'), GATED_TESTING_WORKFLOW)
    setup({ requirements: [{ structured: output('completed') }], testing: [{ structured: failedOutput() }] })
    const started = await startTestRun(service!, agent, 'gated failing test', 'gated')
    const waiting = await waitFor(started.id, run => run.status === 'waiting_approval')
    expect(waiting.currentStage).toBe('testing')
    await expect(service!.skip(agent, undefined, waiting.id)).rejects.toThrow('waiting for a human decision')
    expect(waiting.status).toBe('waiting_approval')
  })

  it('refuses to skip a stage that is not testing', async () => {
    writeFileSync(join(workspace, '.helios.yml'), DESIGN_GATE_WORKFLOW)
    setup({ requirements: [{ structured: output('completed') }], design: [{ structured: output('completed') }] })
    const started = await startTestRun(service!, agent, 'design gate is not testing', 'gated-design')
    const waiting = await waitFor(started.id, run => run.status === 'waiting_approval')
    expect(waiting.currentStage).toBe('design')
    await expect(service!.skip(agent, 'not applicable', waiting.id)).rejects.toThrow('Only the testing stage can be skipped')
  })
})
