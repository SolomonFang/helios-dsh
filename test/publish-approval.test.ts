import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REQUIRED_ENDS } from '../src/coverage.js'
import { hashInterfaces, hashPublishContent, renderInterfaces } from '../src/publish.js'
import { HeliosService } from '../src/runner.js'
import { approveProjectConfig, stageReply, startTestRun } from './helpers.js'

const criterion = { id: 'AC-001', text: 'the interface works', status: 'pending', evidence: [] }
const endpoint = {
  name: 'Invoice',
  method: 'POST',
  path: '/api/invoice',
  request: [{ name: 'id', type: 'string', required: true }],
  response: [{ name: 'code', type: 'string' }],
}

interface FakeDocumentState {
  content: string
  revision: number
  updates: number
  failUpdate: boolean
  deferUpdate?: boolean
}

describe('design approval publishing', () => {
  let root = ''
  let workspace = ''
  let statePath = ''
  let previousHome: string | undefined
  let service: HeliosService
  let agent: Agent

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-publish-approval-'))
    workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
    statePath = join(root, 'state.json')
    const initial: FakeDocumentState = { content: '# Interface document', revision: 1, updates: 0, failUpdate: false }
    writeFileSync(statePath, JSON.stringify(initial))
    const cli = join(root, 'fake-cli')
    writeFileSync(join(root, 'fake.mjs'), [
      'import fs from "node:fs"',
      'const args = process.argv.slice(2)',
      'const statePath = process.env.FAKE_STATE',
      'const read = () => JSON.parse(fs.readFileSync(statePath, "utf8"))',
      'const write = value => fs.writeFileSync(statePath, JSON.stringify(value))',
      'const emit = value => console.log(JSON.stringify(value))',
      'if (args[0] === "docs" && args[1] === "+fetch") {',
      '  const state = read()',
      '  const url = args[args.indexOf("--doc") + 1]',
      '  if (String(url).includes("iface")) emit({ ok: true, data: { document: { content: state.content, revision_id: state.revision } } })',
      '  else emit({ ok: true, data: { document: { content: "# PRD\\n\\n接口设计：https://example.feishu.cn/docx/iface", revision_id: 10 } } })',
      '} else if (args[0] === "docs" && args[1] === "+update") {',
      '  const state = read()',
      '  if (state.failUpdate) { emit({ ok: false, message: "write rejected" }); process.exit(1) }',
      '  if (state.deferUpdate) { fs.writeFileSync(process.env.FAKE_STARTED, "started"); while (!fs.existsSync(process.env.FAKE_RELEASE)) await new Promise(resolve => setTimeout(resolve, 10)) }',
      '  state.content += "\\n" + args[args.indexOf("--content") + 1]',
      '  state.revision += 1',
      '  state.updates += 1',
      '  write(state)',
      '  emit({ ok: true, data: { document: { revision_id: state.revision } } })',
      '} else { emit({ ok: false, message: "unknown command" }) }',
    ].join('\n'))
    writeFileSync(cli, '#!/bin/sh\nexec "' + process.execPath + '" "' + join(root, 'fake.mjs') + '" "$@"\n')
    chmodSync(cli, 0o755)
    process.env.FAKE_STATE = statePath
    process.env.FAKE_STARTED = join(root, 'publish-started')
    process.env.FAKE_RELEASE = join(root, 'publish-release')
    writeFileSync(join(workspace, '.helios.yml'), [
      'spec:',
      '  enabled: true',
      '  cli: ' + cli,
      'publish:',
      '  mode: append',
      '  cli: ' + cli,
    ].join('\n'))
    approveProjectConfig(workspace)
    agent = { session: { id: 'publish-approval-session', header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('subagents', {
      rootOf: () => agent,
      startActivation: async (options: { label: string }) => {
        const stage = options.label.split(':')[0]
        const reply = stage === 'requirements'
          ? { outcome: 'completed', summary: 'requirements', artifact: '# requirements', acceptanceCriteria: [criterion] }
          : stage === 'design'
            ? {
                outcome: 'completed', summary: 'design', artifact: '# design', acceptanceCriteria: [criterion],
                coverage: { cells: REQUIRED_ENDS.map(end => ({ end, decision: 'not-applicable', reason: 'no change in this test' })) },
                interfaces: [endpoint],
              }
            : { outcome: 'needs_clarification', summary: 'pause', artifact: 'pause after approval', acceptanceCriteria: [criterion] }
        return { childId: `child-${stage}`, result: Promise.resolve({ stopReason: 'completed', output: stageReply(reply) }), dispose: async () => {} }
      },
    } as unknown as Context['subagents'])
    service = new HeliosService(ctx, { isolationEnabled: () => false })
  })

  afterEach(async () => {
    await service.close()
    delete process.env.FAKE_STATE
    delete process.env.FAKE_STARTED
    delete process.env.FAKE_RELEASE
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(root, { recursive: true, force: true })
  })

  function state(): FakeDocumentState {
    return JSON.parse(readFileSync(statePath, 'utf8')) as FakeDocumentState
  }

  async function waitForDesign(runId: string) {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const run = await service.get(agent, runId)
      if (run.status === 'waiting_approval' && run.currentStage === 'design') return run
      if (run.status === 'paused' || run.status === 'failed') throw new Error(run.error)
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw new Error('Timed out waiting for design approval')
  }

  it.skipIf(process.platform === 'win32')('writes only after approval and freezes the published revision', async () => {
    const started = await startTestRun(service, agent, '需求：https://example.feishu.cn/docx/prd')
    const waiting = await waitForDesign(started.id)
    expect(waiting.publish?.status).toBe('preview')
    expect(state().updates).toBe(0)

    const token = (await service.inspectRun(agent, started.id)).approvalToken!
    await expect(service.approve(agent, started.id, undefined, 'stale')).rejects.toThrow(/STALE_APPROVAL/)
    expect(state().updates).toBe(0)
    const approved = await service.approve(agent, started.id, undefined, token)
    expect(approved.publish?.status).toBe('written')
    expect(approved.publish?.revisionAfter).toBe('2')
    expect(approved.contractFreeze?.revision).toBe('2')
    expect(approved.approvalHistory.map(decision => decision.stage)).toEqual(['design'])
    expect(state().updates).toBe(1)
    expect(state().content).toContain('/api/invoice')
  })

  it.skipIf(process.platform === 'win32')('keeps approval open when the write fails', async () => {
    const started = await startTestRun(service, agent, '需求：https://example.feishu.cn/docx/prd')
    await waitForDesign(started.id)
    writeFileSync(statePath, JSON.stringify({ ...state(), failUpdate: true }))
    const token = (await service.inspectRun(agent, started.id)).approvalToken!
    await expect(service.approve(agent, started.id, undefined, token)).rejects.toThrow(/接口文档回写失败/)
    const waiting = await service.get(agent, started.id)
    expect(waiting.status).toBe('waiting_approval')
    expect(waiting.publish?.status).toBe('failed')
    expect(waiting.approvalHistory).toEqual([])
    expect(waiting.contractFreeze).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')('recovers a post-write interruption by read-back without approving or publishing twice', async () => {
    const started = await startTestRun(service, agent, '需求：https://example.feishu.cn/docx/prd')
    const waiting = await waitForDesign(started.id)
    const output = waiting.stages.design!.history.at(-1)!.output!
    const markdown = renderInterfaces(output.interfaces!, waiting.identity, hashInterfaces(output.interfaces!), 'zh', '2026-12-01T00:00:00.000Z')
    const before = state()
    const operationId = '00000000-0000-4000-8000-000000000097'
    waiting.publish = {
      status: 'publishing', operationId, target: 'https://example.feishu.cn/docx/iface',
      beforeContentHash: hashPublishContent(before.content), revisionBefore: String(before.revision), revisionAfter: '',
      hash: hashInterfaces(output.interfaces!), endpoints: output.interfaces!.length, markdown, previous: '', replaced: false,
      reason: '', checkedAt: '2020-01-01T00:00:00.000Z',
    }
    service.store.save(agent, waiting)
    writeFileSync(statePath, JSON.stringify({ ...before, content: `${before.content}\n${markdown}`, revision: before.revision + 1, updates: before.updates + 1 }))

    const recovered = await service.inspectRun(agent, started.id)
    expect(recovered.publish).toMatchObject({ status: 'already-written', operationId, revisionAfter: '2' })
    expect(recovered.approvalHistory).toEqual([])
    expect(recovered.contractFreeze).toBeUndefined()
    expect(state().updates).toBe(1)
    const token = (await service.inspectRun(agent, started.id)).approvalToken!
    const approved = await service.approve(agent, started.id, undefined, token)
    expect(approved.approvalHistory.map(decision => decision.stage)).toEqual(['design'])
    expect(approved.publish?.status).toBe('already-written')
    expect(state().updates).toBe(1)
  })

  it.skipIf(process.platform === 'win32')('blocks competing controls until publishing and approval commit together', async () => {
    const started = await startTestRun(service, agent, '需求：https://example.feishu.cn/docx/prd')
    await waitForDesign(started.id)
    writeFileSync(statePath, JSON.stringify({ ...state(), deferUpdate: true }))
    const peerContext = new Context()
    peerContext.provide('subagents', { rootOf: () => agent } as unknown as Context['subagents'])
    const peer = new HeliosService(peerContext, { isolationEnabled: () => false })
    const token = (await service.inspectRun(agent, started.id)).approvalToken!
    const approval = service.approve(agent, started.id, undefined, token)
    try {
      for (let attempt = 0; attempt < 1000 && !existsSync(process.env.FAKE_STARTED!); attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      expect(existsSync(process.env.FAKE_STARTED!)).toBe(true)
      expect((await peer.get(agent, started.id)).publish?.status).toBe('publishing')
      await expect(peer.reject(agent, 'competing rejection', started.id, token)).rejects.toThrow(/publishing is in progress/)
      await expect(peer.cancel(agent, started.id)).rejects.toThrow(/publishing is in progress/)
      writeFileSync(process.env.FAKE_RELEASE!, 'release')
      const approved = await approval
      expect(approved.approvalHistory.map(decision => decision.stage)).toEqual(['design'])
      expect(approved.publish?.status).toBe('written')
    } finally {
      writeFileSync(process.env.FAKE_RELEASE!, 'release')
      await approval
      await peer.close()
    }
  })
})
