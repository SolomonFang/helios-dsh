import { describe, expect, it } from 'vitest'
import { deliveryBranchName, deliveryCommitMessage } from '../src/delivery.js'
import { makeRun } from './helpers.js'

describe('delivery Git conventions', () => {
  it('uses the requirement id and title for feature branches and commits', () => {
    const run = makeRun({
      task: 'er-123456【260100】【APP】修复支付回调重复入账',
      identity: {
        requirementId: 'er-123456',
        iterationId: '260100',
        title: '修复支付回调重复入账',
        baselineCandidates: [],
        warnings: [],
      },
    })
    expect(deliveryBranchName(run.id, run.identity?.requirementId)).toBe('helios-er-123456')
    expect(deliveryCommitMessage(run, '/workspace/pay-service')).toBe('feat(er-123456): 修复支付回调重复入账')
  })

  it('recognizes a bug id without parsed requirement identity', () => {
    const run = makeRun({ task: '修复 bug-123456 的支付异常', identity: undefined })
    expect(deliveryBranchName(run.id, 'bug-123456')).toBe('helios-bug-123456')
    expect(deliveryCommitMessage(run, '/workspace/pay-service')).toBe('fix(bug-123456): 修复 bug-123456 的支付异常')
  })

  it('falls back to the module and keeps one line within 100 characters', () => {
    const run = makeRun({ task: `${'很长标题'.repeat(40)}\nCo-Authored-By: nobody`, identity: undefined })
    const message = deliveryCommitMessage(run, '/workspace/pay-service')
    expect(message.startsWith('feat(pay-service): ')).toBe(true)
    expect(Array.from(message)).toHaveLength(100)
    expect(message.split('\n')).toHaveLength(1)
    expect(message).not.toContain('Co-Authored-By')
  })
})
