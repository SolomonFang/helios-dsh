import { describe, expect, it } from 'vitest'
import { clarificationItems, runCardAttention } from '../src/client/run-card-attention.js'
import { en, type HeliosKey } from '../src/client/locales/index.js'
import type { HeliosTranslate } from '../src/client/copy.js'
import { makeExecution, makeRun } from './helpers.js'

const t = ((key: HeliosKey, params: Record<string, unknown> = {}) =>
  en[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]))) as HeliosTranslate

describe('main card attention', () => {
  it('prefers concise actionable summary items over artifact diagnostics', () => {
    const summary = '请确认是否授权修改提交说明。\n请选择需要保留的基线。'
    const artifact = '# GAP-001\n\n- 执行 `git log -1 --format=%s` 后发现缺少编号。'
    expect(clarificationItems(summary, artifact)).toEqual([
      '请确认是否授权修改提交说明。',
      '请选择需要保留的基线。',
    ])
  })

  it('extracts the real authorization from the reported legacy artifact', () => {
    const artifact = [
      '### GAP-001 处理结果',
      '- 评审指出的问题仍然存在：`git log -1 --format=%s` 返回 `feat(er-210985): 发票抵扣说明样式调整-丁浩`，其中没有迭代号 `270115`。',
      '- 当前返工存在授权阻断，需要用户明确授权有权限的交付负责人将提交说明改为同时包含两个编号，例如 `feat(er-210985): 【270115】发票抵扣说明样式调整-丁浩`。修正后必须重新记录交付哈希并复核差异。',
      '- 除该交付元数据问题外，评审没有要求修改 T001～T004 的代码实现。',
    ].join('\n')
    expect(clarificationItems('', artifact)).toEqual([
      '当前返工存在授权阻断，需要用户明确授权有权限的交付负责人将提交说明改为同时包含两个编号，例如 feat(er-210985): 【270115】发票抵扣说明样式调整-丁浩。',
    ])
  })

  it('ignores fenced commands and tables when finding questions', () => {
    const artifact = '```sh\nWhich command should run?\n```\n| Please choose | value |\n\n1. Which repository owns this change?\n- What must stay compatible?'
    expect(clarificationItems('', artifact)).toEqual([
      'Which repository owns this change?',
      'What must stay compatible?',
    ])
  })

  it('combines unique questions for the expanded view without treating diagnostic headings as requests', () => {
    const summary = '请确认是否授权修改提交说明。'
    const artifact = '## What changed\n\n## Approval evidence\n\n请确认是否授权修改提交说明。\n请选择需要保留的基线。'
    expect(clarificationItems(summary, artifact)).toEqual([
      '请确认是否授权修改提交说明。',
      '请选择需要保留的基线。',
    ])
  })

  it('keeps a normal running card free of issue noise', () => {
    expect(runCardAttention(makeRun(), t)).toEqual([])
  })

  it('shows the actual failure reason before a retry', () => {
    const run = makeRun({ status: 'failed', currentStage: 'review', error: 'Provider rejected the request.\nStack trace' })
    run.stages.review!.visits = 1
    run.stages.review!.history = [makeExecution(1, { status: 'failed' })]
    expect(runCardAttention(run, t)).toEqual([{ id: 'retry-reason', text: 'Provider rejected the request. Stack trace', tone: 'error' }])
  })

  it('shows only severe current findings at an approval gate', () => {
    const run = makeRun({ status: 'waiting_approval', currentStage: 'review', approvalToken: 'v1' })
    run.stages.review!.history = [makeExecution(1, { output: {
      outcome: 'changes_requested', summary: 'Needs work', artifact: '# Review', repositoryPaths: [], acceptanceCriteria: [], checks: [],
      findings: [
        { severity: 'info', message: 'Informational note' },
        { severity: 'high', message: 'Unsafe request', file: 'src/api.ts', line: 7, code: 'fetch(url)' },
      ],
    } })]
    expect(runCardAttention(run, t)).toEqual([{ id: 'finding-0', text: 'Unsafe request', tone: 'error' }])
  })

  it('prioritizes critical findings and reports hidden remainder', () => {
    const run = makeRun({ status: 'waiting_approval', currentStage: 'review', approvalToken: 'v1' })
    const finding = (severity: 'high' | 'critical', message: string) => ({ severity, message, file: 'src/a.ts', line: 1, code: 'x' })
    run.stages.review!.history = [makeExecution(1, { output: {
      outcome: 'changes_requested', summary: 'Needs work', artifact: '# Review', repositoryPaths: [], acceptanceCriteria: [], checks: [],
      findings: [finding('high', 'high 1'), finding('high', 'high 2'), finding('high', 'high 3'), finding('critical', 'critical 1'), finding('critical', 'critical 2')],
    } })]
    expect(runCardAttention(run, t)).toEqual([
      { id: 'finding-0', text: 'critical 1', tone: 'error' },
      { id: 'finding-1', text: 'critical 2', tone: 'error' },
      { id: 'finding-2', text: 'high 1', tone: 'error' },
      { id: 'more-findings', text: t('card.attention.more', { count: 2 }), tone: 'info' },
    ])
  })
})
