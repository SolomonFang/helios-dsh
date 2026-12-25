import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it, vi } from 'vitest'
import { ApprovalOperations } from '../src/approval-operations.js'
import { approvalTokenFor } from '../src/approval-token.js'
import { publishRecordSchema, type ResolvedConfig } from '../src/domain.js'
import { makeExecution, makeRun } from './helpers.js'

function harness() {
  const run = makeRun({ status: 'waiting_approval', currentStage: 'design' })
  const agent = { session: { id: run.sessionId } } as Agent
  run.workflow.stages.design!.approval = true
  run.workflow.stages.design!.rejectTo = 'design'
  run.stages.design = { status: 'waiting_approval', visits: 1, history: [makeExecution(1, {
    output: { outcome: 'completed', summary: 'proposal', artifact: 'design', checks: [], findings: [], acceptanceCriteria: [], repositoryPaths: [] },
  })] }
  run.clarifications = [{ id: 'CL-1', question: 'What next?', options: ['keep', 'change'], default: 'keep', status: 'assumed', answer: '' }]
  run.repositoryTargets = [{ sourcePath: '/repo', path: '/tree', checkpointed: true, isolated: true }]
  const events: string[] = []
  const save = vi.fn(() => { events.push('save') })
  const drive = vi.fn(() => { events.push('drive') })
  let queue = Promise.resolve()
  const service = new ApprovalOperations({
    serialized(caller, operation) {
      expect(caller).toBe(agent)
      const pending = queue.then(async () => {
        events.push('enter')
        try { return await operation() } finally { events.push('leave') }
      })
      queue = pending.then(() => {}, () => {})
      return pending
    },
    async read(caller, id) {
      expect(caller).toBe(agent)
      expect(id).toBe(run.id)
      events.push('read')
      return run
    },
    context: (agent, run) => ({
      agent, run, save, drive, language: 'en',
      workspace: () => '/repo', primaryTarget: () => run.repositoryTargets[0]!,
      config: () => ({ publish: { timeoutMs: 10000 } } as ResolvedConfig),
      applyTarget: target => {
        events.push(`target:${target}:${run.clarifications[0]!.answer}`)
        run.currentStage = target
        run.status = 'running'
        save()
      },
    }),
  })
  return { agent, run, service, token: approvalTokenFor(run)!, events, save, drive }
}

describe('ApprovalOperations', () => {
  it('never follows an L4 rejection route through a disabled stage to completion', async () => {
    const { agent, run, service } = harness()
    run.risk = { level: 'L4', reasons: ['money'] }
    run.workflow.stages.design!.rejectTo = 'testing'
    run.workflow.stages.testing!.enabled = false
    run.workflow.stages.testing!.skipTo = '@complete'
    await service.reject(agent, 'rework', run.id, approvalTokenFor(run)!)
    expect(run.approvalHistory.at(-1)).toMatchObject({ action: 'rejected', target: 'design' })
  })

  it('restarts testing without granting approval when the risk list grew after tests', async () => {
    const { agent, run, service, drive } = harness()
    run.repositoryTargets = []
    run.risk = { level: 'L4', reasons: ['money'] }
    run.workflow.stages.design!.on.completed = '@complete'
    run.workflow.stages.testing!.enabled = true
    run.stages.testing = { status: 'completed', visits: 1, history: [makeExecution(1, {
      output: { outcome: 'passed', summary: 'passed', artifact: 'test', checks: [], findings: [], acceptanceCriteria: [], repositoryPaths: [] },
    })] }
    await service.approve(agent, run.id, undefined, approvalTokenFor(run)!, ['money'])
    expect(run.currentStage).toBe('testing')
    expect(run.approvalHistory).toEqual([])
    expect(drive).toHaveBeenCalledOnce()
  })

  it('rechecks approval against answers recorded earlier in the same queue', async () => {
    const { agent, run, service, token, events } = harness()
    const answer = service.clarify(agent, '{"CL-1":"keep"}', run.id, token)
    const approval = service.approve(agent, run.id, undefined, token)
    await answer
    await expect(approval).rejects.toThrow('STALE_APPROVAL')
    expect(events).toEqual(['enter', 'read', 'save', 'leave', 'enter', 'read', 'leave'])
    expect(run.approvalHistory).toEqual([])
    expect(run.status).toBe('waiting_approval')
  })

  it('transitions and drives rework once, with answers and rejection in a single save', async () => {
    const { agent, run, service, token, events } = harness()
    expect(await service.clarify(agent, '{"CL-1":"change"}', run.id, token, true)).toBe(run)
    expect(events).toEqual(['enter', 'read', 'target:design:change', 'save', 'drive', 'leave'])
    expect(run.approvalHistory).toMatchObject([{ action: 'rejected', attempt: 1, feedback: 'Clarification decisions:\nCL-1: change' }])
  })

  it('does not change the cached approval basis on a stale request or invalid rejection route', async () => {
    const { agent, run, service, token, save, drive } = harness()
    delete run.workflow.stages.design!.rejectTo
    const answers = '{"CL-1":"change"}'
    await expect(service.clarify(agent, answers, run.id, '')).rejects.toThrow('STALE_APPROVAL')
    await expect(service.clarify(agent, answers, run.id, 'stale', true)).rejects.toThrow('STALE_APPROVAL')
    await expect(service.clarify(agent, answers, run.id, token, true)).rejects.toThrow('no rejection target')
    expect(approvalTokenFor(run)).toBe(token)
    expect(run.feedback).toBeUndefined()
    expect(save).not.toHaveBeenCalled()
    expect(drive).not.toHaveBeenCalled()
  })

  it('locks all decisions during publishing and records an interrupted write only once', async () => {
    const { agent, run, service, token, save, drive } = harness()
    run.publish = publishRecordSchema.parse({ status: 'publishing', checkedAt: new Date().toISOString() })
    await service.recoverInterruptedPublish(agent, run)
    await expect(service.approve(agent, run.id, undefined, token)).rejects.toThrow('publishing is in progress')
    await expect(service.reject(agent, 'no', run.id, token)).rejects.toThrow('publishing is in progress')
    await expect(service.skip(agent, 'skip', run.id)).rejects.toThrow('publishing is in progress')
    await expect(service.clarify(agent, '{}', run.id, token)).rejects.toThrow('publishing is in progress')
    expect(save).not.toHaveBeenCalled()
    run.publish.checkedAt = new Date(0).toISOString()
    await service.recoverInterruptedPublish(agent, run)
    await service.recoverInterruptedPublish(agent, run)
    expect(run.publish.status).toBe('failed')
    expect(save).toHaveBeenCalledOnce()
    expect(drive).not.toHaveBeenCalled()
  })
})
