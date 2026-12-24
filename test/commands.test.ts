import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import type { Context } from '@deepseek-ai/cordis'
import { registerCommands } from '../src/commands.js'
import { emptyUsage } from '../src/usage.js'
import { emptyQualityData } from '../src/quality.js'
import type { HeliosService } from '../src/runner.js'
import { makeExecution, makeRun } from './helpers.js'
import { deliveryTokenFor } from '../src/delivery-confirmation.js'

type Handler = (input: { agent: Agent; rawInput: string }) => Promise<CommandResult>

function harness(cwd = '/workspace') {
  const calls: Array<{ method: string; args: unknown[] }> = []
  let handler: Handler | undefined
  const ctx = {
    commands: {
      register: (definition: { handler: Handler }) => { handler = definition.handler },
    },
  } as unknown as Context
  const agent = { session: { id: 'session-commands', header: { cwd } } } as unknown as Agent
  const method = (name: string, result?: unknown) => (...args: unknown[]) => {
    calls.push({ method: name, args })
    return Promise.resolve(result)
  }
  const completed = makeRun({ status: 'completed', currentStage: 'testing', deliveryState: 'pending' })
  completed.stages.testing!.history = [makeExecution(1, {
    output: { outcome: 'passed', summary: 'All checks passed', artifact: '# Test artifact', findings: [], checks: [], repositoryPaths: [], acceptanceCriteria: [] },
  })]
  const service = {
    start: method('start', makeRun()),
    get: method('get', completed),
    listRuns: method('listRuns', []),
    listAllRuns: method('listAllRuns', []),
    listAllRunItems: method('listAllRunItems', []),
    attentionCount: method('attentionCount', 0),
    cohort: method('cohort', { batches: [{ code: 'B1', createdAt: completed.createdAt, size: 2 }] }),
    quality: method('quality', { runId: completed.id, revision: 0, status: 'due', data: emptyQualityData() }),
    dueReviews: method('dueReviews', { items: [{ runId: completed.id, dueAt: completed.updatedAt }], after: completed.id }),
    effort: method('effort', { runId: completed.id, revision: 0, runVersion: 3, canConfirm: true, totalSeconds: 0, entries: [] }),
    pilot: method('pilot', { from: 'start', asOf: 'end', days: 30, total: { samples: 0 }, byRisk: [] }),
    inspectRun: method('inspectRun', makeRun()),
    artifactPath: method('artifactPath', '/tmp/helios/testing-1.md'),
    evidence: method('evidence', { runId: 'r', before: 7,
      metrics: { usage: emptyUsage(), stages: [{ stage: 'testing', agent: 'qa', usage: emptyUsage() }] }, entries: [{ seq: 7, fact: {
      kind: 'decision', stage: 'testing', attempt: 1, action: 'skipped', at: completed.updatedAt, revisions: [], feedback: 'no environment',
    } }] }),
    approve: method('approve', makeRun()),
    reject: method('reject', makeRun()),
    clarify: method('clarify', makeRun()),
    pause: method('pause', makeRun()),
    resume: method('resume', makeRun()),
    retry: method('retry', makeRun()),
    skip: method('skip', makeRun()),
    cancel: method('cancel', makeRun()),
    delete: method('delete', makeRun()),
    deletionImpact: method('deletionImpact', { runId: completed.id, sessionId: completed.sessionId, updatedAt: completed.updatedAt, codes: ['B01'], token: 'a'.repeat(64) }),
    apply: method('apply', makeRun()),
    discard: method('discard', makeRun()),
    rebase: method('rebase', makeRun()),
    merge: method('merge', makeRun()),
    fix: method('fix', makeRun()),
    abort: method('abort', makeRun()),
    revalidate: method('revalidate', makeRun()),
    refreshBranches: method('refreshBranches', makeRun()),
    refreshChanges: method('refreshChanges', makeRun()),
    config: (...args: unknown[]) => {
      calls.push({ method: 'config', args })
      return {
        repositoryRoots: [],
        agents: { requirements: { description: 'Requirements', preset: 'helios-requirements', backend: 'spawn' } },
        workflows: { default: { entry: 'requirements', stages: { requirements: { agent: 'requirements', enabled: true } } } },
        sources: [],
      }
    },
    language: () => 'en',
  } as unknown as HeliosService
  registerCommands(ctx, service)
  if (!handler) throw new Error('command handler was not registered')
  const run = (rawInput: string): Promise<CommandResult> => handler!({ agent, rawInput: rawInput.replace(/^\/helios\s+/, '') })
  return { run, calls, agent, completed }
}

describe('/helios command parsing', () => {
  it('limits cohort commands to a list or a redacted snapshot, never hourly rates or control details', async () => {
    const { run, calls, agent } = harness()
    for (const args of ['--json', 'B01 --json', 'B01 --rate 20', 'B01 --csv more', 'private', 'B01 --profile x']) {
      expect((await run(`/helios cohort ${args}`)).kind).toBe('error')
    }
    expect(calls).toHaveLength(0)
    expect((await run('/helios cohort')).text).toContain('/helios cohort B1')
    await run('/helios cohort B1 --csv')
    expect(calls.at(-1)).toEqual({ method: 'cohort', args: [agent, { action: 'show', code: 'B1' }] })
  })

  it('lists due reviews, accepts full snapshots only and keeps confirmation separate', async () => {
    const { run, calls, completed, agent } = harness()
    const runId = completed.id
    const cmd = `/helios quality ${runId}`
    for (const arg of ['--due --after bad', '--due --profile private', 'bad', `${runId} confirm`, `${runId} save --rev 0 {bad}`,
      `${runId} save --rev 0 {}`, `${runId} confirm --rev 1 {}`, `${runId} confirm --rev -1`]) {
      expect((await run(`/helios quality ${arg}`)).kind).toBe('error')
    }
    expect(calls).toEqual([])
    expect((await run('/helios quality --due')).text).toContain(`--after ${runId}`)
    expect(JSON.parse((await run(`/helios quality --due --after ${runId} --json`)).text!).items[0].runId).toBe(runId)
    expect((await run(cmd)).text).toContain('Confirm only if defect-free')
    const data = emptyQualityData()
    data.byCause.testing = 1
    expect((await run(`${cmd} save --rev 0 ${JSON.stringify(data, null, 2)}`)).kind).toBe('success')
    expect(calls.at(-1)).toEqual({ method: 'quality', args: [agent, { action: 'save', runId, data, revision: 0 }] })
    expect((await run(`${cmd} confirm --rev 1 --json`)).kind).toBe('success')
    expect(calls.at(-1)).toEqual({ method: 'quality', args: [agent, { action: 'confirm', runId, revision: 1 }] })
  })

  it('requires explicit effort revisions and refuses extra or malformed values before dispatch', async () => {
    const { run, calls, agent, completed } = harness()
    const runId = completed.id
    const command = `/helios effort ${runId}`
    for (const args of ['start review', 'add review 0 --rev 0', 'stop --rev 0 --rev 1', 'cancel --rev -1', 'edit 1 review 1.5 --rev 2',
      'confirm --rev 1', 'remove 1 2 --rev 0', '--before 0', '--profile other', 'start other --rev 1', 'stop --rev 1e3']) {
      expect((await run(`${command} ${args}`)).kind).toBe('error')
    }
    expect(calls).toEqual([])
    expect((await run(command)).text).toContain(`confirm 3 --rev 0`)
    expect(JSON.parse((await run(`${command} add acceptance 120 --rev 0 --json`)).text!).revision).toBe(0)
    expect(calls).toEqual([
      { method: 'effort', args: [agent, { runId, action: 'show' }] },
      { method: 'effort', args: [agent, { runId, action: 'add', category: 'acceptance', seconds: 120, revision: 0 }] },
    ])
  })

  it('accepts only a bounded pilot window and an exact workspace, never an arbitrary profile', async () => {
    const { run, calls, agent } = harness()
    for (const args of ['--days 0', '--days 366', '--days -2', '--days 1.9', '--workspace --json', '--workspace " "', '--profile other', '--json --json', '--days 7 --days 3']) {
      expect((await run(`/helios pilot ${args}`)).kind).toBe('error')
    }
    expect((await run('/helios pilot')).text).toContain('No matching samples')
    expect(JSON.parse((await run('/helios pilot --json --workspace "/project x" --days 7')).text!).total.samples).toBe(0)
    expect(calls).toEqual([{ method: 'pilot', args: [agent, { days: 30 }] }, { method: 'pilot', args: [agent, { workspace: '/project x', days: 7 }] }])
  })

  it('pages the evidence journal with a strict cursor and an explicit run', async () => {
    const { run, calls, agent } = harness()
    for (const invalid of ['', '--json', 'r --before 0', 'r --before 1.5', 'r --before 9007199254740992', 'r --other']) {
      expect((await run(`/helios evidence ${invalid}`)).kind).toBe('error')
    }
    const result = await run('/helios evidence r')
    expect(result.text).toContain('testing #1 · skipped')
    expect(result.text).toContain('testing (qa) · Stage tokens —')
    expect(result.text).toContain('/helios evidence r --before 7')
    expect(JSON.parse((await run('/helios evidence r --before 7 --json')).text!).entries[0].fact.feedback).toBe('no environment')
    expect(calls).toEqual([{ method: 'evidence', args: [agent, 'r', undefined] }, { method: 'evidence', args: [agent, 'r', 7] }])
  })

  it.each(['approve', 'reject'])('previews %s without dispatching an unversioned decision', async action => {
    const { run, calls, completed } = harness()
    completed.status = 'waiting_approval'
    completed.stages.testing!.status = 'waiting_approval'
    const preview = await run(`/helios ${action} please check`)
    expect(preview.text).toContain('testing #1')
    expect(preview.text).toContain('All checks passed')
    const command = preview.text!.split('\n').at(-1)!
    expect(command).toMatch(new RegExp(`^/helios ${action} --run ${completed.id} --confirm [a-f0-9]{64} please check$`))
    expect(calls.map(call => call.method)).toEqual(['get'])
    await run(command)
    expect(calls.map(call => call.method)).toEqual(['get', action])
  })

  it('separates explicit L4 confirmation from free-form feedback and rejection', async () => {
    const { run, calls, completed, agent } = harness()
    completed.status = 'waiting_approval'
    completed.risk = { level: 'L4', reasons: ['access', 'money'] }
    completed.stages.testing!.status = 'waiting_approval'
    const preview = await run('/helios approve verified')
    expect(preview.text).toContain('L4')
    const command = preview.text!.split('\n').at(-1)!
    expect(command).toContain('--ack-risk access,money --confirm')
    await run(command)
    expect(calls[1]).toEqual({ method: 'approve', args: [agent, completed.id, 'verified', expect.any(String), ['access', 'money']] })
    await run('/helios approve --run r --confirm t --ack-risk money')
    expect(calls[2]?.args).toEqual([agent, 'r', '--ack-risk money', 't', undefined])
    for (const malformed of ['reject --run r --ack-risk money --confirm t', 'approve --run r --ack-risk money', 'approve --ack-risk money --confirm t']) {
      expect((await run(`/helios ${malformed}`)).kind).toBe('error')
    }
    expect(calls).toHaveLength(3)
  })

  it('previews clarification answers and preserves whitespace inside JSON choices on confirmation', async () => {
    const { run, calls, completed, agent } = harness()
    completed.status = 'waiting_approval'
    completed.stages.testing!.status = 'waiting_approval'
    completed.clarifications = [{ id: 'Q', question: 'Which?', options: ['a  b'], default: 'a  b', status: 'assumed', answer: '' }]
    const preview = await run('/helios clarify {"Q":"a  b"}')
    expect(preview.text).toContain('Which? → a  b')
    expect(completed.clarifications[0]!.status).toBe('assumed')
    expect(calls.map(call => call.method)).toEqual(['get'])
    await run(preview.text!.split('\n').at(-1)!)
    expect(calls[1]).toEqual({ method: 'clarify', args: [agent, '{"Q":"a  b"}', completed.id, expect.stringMatching(/^[a-f0-9]{64}$/), false] })
  })

  it('pins the current run and forwards feedback', async () => {
    const { run, calls, agent } = harness()
    expect((await run('/helios approve --confirm key')).kind).toBe('error')
    await run('/helios approve --run run-2 --confirm key looks good')
    await run('/helios reject --run run-3 --confirm key please revert the --run flag')
    await run('/helios resume --run run-3 --allow-original block-1')
    await run('/helios skip --run run-5 the test environment is unavailable')
    await run('/helios cancel run-4')
    expect(calls).toEqual([
      { method: 'approve', args: [agent, 'run-2', 'looks good', 'key', undefined] },
      { method: 'reject', args: [agent, 'please revert the --run flag', 'run-3', 'key'] },
      { method: 'resume', args: [agent, '--allow-original block-1', 'run-3'] },
      { method: 'skip', args: [agent, 'the test environment is unavailable', 'run-5'] },
      { method: 'cancel', args: [agent, 'run-4'] },
    ])
  })

  it('parses run options before the task and allows omission for session fallback', async () => {
    const { run, calls, agent } = harness()
    await run('/helios run --role frontend --branch release/260100 add login')
    await run('/helios run --workflow secure-delivery --base-branch main --role backend harden auth')
    await run('/helios run --branch main no role flag')
    expect(calls).toEqual([
      { method: 'start', args: [agent, 'add login', 'default', { role: 'frontend', baseBranch: 'release/260100' }] },
      { method: 'start', args: [agent, 'harden auth', 'secure-delivery', { role: 'backend', baseBranch: 'main' }] },
      { method: 'start', args: [agent, 'no role flag', 'default', { baseBranch: 'main' }] },
    ])
  })

  it('rejects removed delivery modes and unknown preview actions with a clear error', async () => {
    const { run, calls, completed } = harness()
    const fast = await run('/helios run --role frontend --branch main --mode fast add login')
    const strict = await run('/helios run --mode strict add login')
    expect(fast.kind).toBe('error')
    expect(strict.kind).toBe('error')
    expect(fast.text).toContain('removed')
    expect(calls.filter(call => call.method === 'start')).toEqual([])
    const preview = await run('/helios preview list')
    expect(preview.kind).toBe('error')
    expect(preview.text).toContain('Unknown action: preview')
  })

  it('validates list filters and renders JSON', async () => {
    const { run, calls } = harness()
    const result = await run('/helios runs --all --attention --status paused --mode strict --json')
    expect(result.kind).toBe('success')
    expect(JSON.parse(result.kind === 'success' ? (result.text ?? '{}') : '{}')).toEqual({ runs: [], attentionCount: 0 })
    expect(calls[0]?.method).toBe('listAllRunItems')
    expect(calls[0]?.args[1]).toEqual({ status: 'paused', mode: 'strict', attention: true })
    const invalid = await run('/helios runs --all --status nope')
    expect(invalid.kind).toBe('error')
  })

  it('rejects unknown actions with help', async () => {
    const { run } = harness()
    const result = await run('/helios nope')
    expect(result.kind).toBe('error')
    expect(result.kind === 'error' ? result.text : '').toContain('Unknown action: nope')
  })

  it('routes every delivery control to its service method', async () => {
    const { run, calls, completed } = harness()
    const actions = [
      ['approve --run run-1 --confirm version', 'approve'],
      ['reject --run run-1 --confirm version revise', 'reject'],
      ['clarify --run run-1 --confirm version {"CL-1":"default"}', 'clarify'],
      ['pause run-1', 'pause'],
      ['resume --run run-1 continue', 'resume'],
      ['retry --run run-1 retry', 'retry'],
      ['skip --run run-1 environment is broken', 'skip'],
      ['cancel run-1', 'cancel'],
      ['apply run-1', 'apply'],
      ['discard run-1', 'discard'],
      ['rebase run-1', 'rebase'],
      ['merge run-1', 'merge'],
      ['fix run-1', 'fix'],
      ['abort run-1', 'abort'],
      ['revalidate run-1', 'revalidate'],
      ['branches run-1', 'refreshBranches'],
      ['changes run-1', 'refreshChanges'],
    ] as const
    for (const [input, method] of actions) {
      const result = await run(`/helios ${input}`)
      expect(result.kind, `${input}: ${result.kind === 'error' ? result.text : ''}`).toBe('success')
      if (['apply', 'discard', 'rebase', 'merge', 'fix', 'abort', 'revalidate'].includes(method)) {
        const command = result.text?.split('\n').find(line => line.startsWith(`/helios ${input.split(' ')[0]} --run`))
        expect(command).toBeDefined()
        await run(command!)
      }
      expect(calls.at(-1)?.method).toBe(method)
      const args = calls.at(-1)?.args ?? []
      const runId = method === 'approve' || method === 'rebase' ? args[1] : method === 'reject' || method === 'clarify' ? args[2]
        : ['apply', 'discard', 'merge', 'fix', 'abort', 'revalidate'].includes(method) ? args[1] : args.at(-1)
      expect(runId).toBe(['apply', 'discard', 'rebase', 'merge', 'fix', 'abort', 'revalidate'].includes(method) ? completed.id : 'run-1')
      if (['apply', 'discard', 'rebase', 'merge', 'fix', 'abort', 'revalidate'].includes(method)) expect(args.at(-1)).toBe(deliveryTokenFor(completed))
    }
  })

  it('previews the exact deletion impact before accepting its bound confirmation', async () => {
    const { run, calls, agent, completed } = harness()
    const preview = await run('/helios delete run-1')
    expect(preview.kind).toBe('success')
    expect(preview.text).toContain('B01')
    expect(preview.text).toContain('Nothing deleted')
    expect(calls.map(call => call.method)).toEqual(['get', 'deletionImpact'])
    const command = preview.text!.split('\n').find(line => line.startsWith('/helios delete --run'))!
    expect((await run(command)).kind).toBe('success')
    expect(calls.at(-1)).toEqual({ method: 'delete', args: [agent, completed.id, 'a'.repeat(64)] })
  })

  it('forwards selected rebase branches', async () => {
    const { run, calls, agent } = harness()
    const preview = await run('/helios rebase --run run-1 main release')
    expect(calls.at(-1)?.method).toBe('get')
    const command = preview.text!.split('\n').find(line => line.startsWith('/helios rebase --run'))!
    await run(command)
    expect(calls.at(-1)).toEqual({ method: 'rebase', args: [agent, '00000000-0000-4000-8000-000000000001', ['main', 'release'], command.split(' ').at(-1)] })
  })

  it('renders status, run lists, configuration, artifacts and the result summary', async () => {
    const { run, calls } = harness()
    for (const input of [
      'status run-1',
      'runs',
      'runs --all',
      'attention',
      'inspect run-1 --json',
      'agents',
      'workflows',
      'artifact testing',
      'summary run-1',
    ]) {
      const result = await run(`/helios ${input}`)
      expect(result.kind, `${input}: ${result.kind === 'error' ? result.text : ''}`).toBe('success')
      expect(result.kind === 'success' ? result.text : '').toBeTruthy()
    }
    expect(calls.map(call => call.method)).toEqual([
      'get', 'listRuns', 'listAllRuns', 'listAllRunItems', 'attentionCount',
      'inspectRun', 'config', 'config', 'get', 'get',
    ])
  })

  it('returns native artifact paths through the existing command channel', async () => {
    const { run, calls, agent, completed } = harness()
    const result = await run(`/helios artifact --run ${completed.id} testing --path 1`)
    expect(result).toEqual({ kind: 'success', text: '/tmp/helios/testing-1.md' })
    expect(calls.map(call => call.method)).toEqual(['get', 'artifactPath'])
    expect(calls[0]).toEqual({ method: 'get', args: [agent, completed.id] })
    expect(calls[1]).toEqual({ method: 'artifactPath', args: [agent, { runId: completed.id, stage: 'testing', attempt: 1 }] })
    expect((await run('/helios artifact testing --path nope')).kind).toBe('error')
    expect((await run('/helios artifact testing --path 2')).kind).toBe('error')
  })
})

describe('/helios trust', () => {
  let root = ''
  const previousHome = process.env.DSH_HOME

  afterEach(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (root) rmSync(root, { recursive: true, force: true })
    root = ''
  })

  function project(yaml?: string): string {
    root = mkdtempSync(join(tmpdir(), 'helios-trust-command-'))
    process.env.DSH_HOME = join(root, 'home')
    const workdir = join(root, 'project')
    mkdirSync(workdir, { recursive: true })
    if (yaml !== undefined) writeFileSync(join(workdir, '.helios.yml'), yaml)
    return workdir
  }

  it('reports when the project has no config', async () => {
    const { run } = harness(project())
    const result = await run('/helios trust')
    expect(result.kind).toBe('success')
    expect(result.text).toContain('no .helios.yml')
  })

  it('lists declared settings as pending, then approved, then revoked', async () => {
    const workdir = project('context:\n  enabled: true\n  command: [python3, lookup.py]\n')
    const { run } = harness(workdir)

    const pending = await run('/helios trust')
    expect(pending.text).toContain('pending')
    expect(pending.text).toContain('context.command: python3 lookup.py')

    const accepted = await run('/helios trust --accept')
    expect(accepted.text).toContain('Approved these project settings')

    const listed = await run('/helios trust')
    expect(listed.text).toContain('approved')
    expect(listed.text).not.toContain('pending')

    await run('/helios trust --revoke')
    const revoked = await run('/helios trust')
    expect(revoked.text).toContain('pending')
  })

  it('reports agent definitions the project overrides', async () => {
    const workdir = project('spec:\n  cli: custom-cli\nagents:\n  development:\n    instructions: 按项目约定实现\n')
    const { run } = harness(workdir)
    const listed = await run('/helios trust')
    // The harness runs in English.
    expect(listed.text).toContain('not gated by approval')
    expect(listed.text).toContain('development: instructions')
  })

  it('rejects an unknown flag', async () => {
    const { run } = harness(project('spec:\n  cli: custom-cli\n'))
    const result = await run('/helios trust --frobnicate')
    expect(result.kind).toBe('error')
    expect(result.text).toContain('Usage: /helios trust')
  })
})
