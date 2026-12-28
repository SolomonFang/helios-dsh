import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HeliosService } from '../src/runner.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { specConfigSchema } from '../src/domain.js'
import { approveProjectConfig, stageReply, startTestRun } from './helpers.js'
import { collectSpec, countDecisionTables, extractRequirementLinks, looksEmptyInterfaceDocument, parseDocument } from '../src/spec.js'

const PRD = [
  '# er-1002 需求',
  '## 背景',
  '老账本的消费账单挂在国内 tab 下。',
  '## 功能逻辑',
  '| 情况 | 显示 |',
  '|---|---|',
  '| 仅国内入口 | 不显示 tab |',
  '## 多语言翻译',
  '未填写',
  '## 交互',
  '未填写。',
  '## 配置迁移',
  '未填写',
  '## 基础信息',
  '<sheet sheet-id="S1" token="T1"></sheet>',
  '接口设计：https://example.feishu.cn/docx/iface',
].join('\n')

describe('spec parsing', () => {
  it('recognises PRD and interface links', () => {
    const links = extractRequirementLinks('需求：https://a.feishu.cn/docx/prd\n接口设计：https://a.feishu.cn/docx/iface')
    expect(links.prd).toBe('https://a.feishu.cn/docx/prd')
    expect(links.interfaceDoc).toBe('https://a.feishu.cn/docx/iface')
  })

  it('finds headings, blank sections and embedded sheets', () => {
    const parsed = parseDocument(PRD)
    expect(parsed.sections).toContain('背景')
    expect(parsed.sections).toContain('多语言翻译')
    expect(parsed.blankSections).toEqual(['多语言翻译', '交互', '配置迁移'])
    expect(parsed.sheets).toEqual([{ token: 'T1', sheetId: 'S1' }])
  })

  it('counts decision tables only when the header names a condition', () => {
    const content = [
      '| 情况 | 显示 |',
      '|---|---|',
      '| 仅国内入口 | 不显示 tab |',
      '| 国内+国外 | 显示两个 tab |',
      '| 国内+国外+通用 | 显示两个 tab |',
      '',
      '| 字段 | 说明 |',
      '|---|---|',
      '| a | b |',
      '| c | d |',
    ].join('\n')
    expect(countDecisionTables(content)).toBe(1)
    expect(countDecisionTables('| 字段 | 说明 |\n|---|---|\n| a | b |\n| c | d |')).toBe(0)
  })

  it('treats a template-only interface document as empty', () => {
    expect(looksEmptyInterfaceDocument('<title>接口设计</title>\n\n## 接口名称（例）\n')).toBe(true)
    expect(looksEmptyInterfaceDocument('<title>接口设计</title>\n/api/invoice/settlement/push\n请求方式 POST')).toBe(false)
  })
})

describe('spec intake', () => {
  let root = ''
  let cli = ''
  const settings = () => specConfigSchema.parse({ enabled: true, cli, timeoutMs: 20000 })

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-spec-'))
    cli = join(root, 'fake-cli')
    writeFileSync(join(root, 'fake.mjs'), [
      'const args = process.argv.slice(2)',
      'const emit = value => console.log(JSON.stringify(value))',
      'if (args[0] === "docs") {',
      '  const url = args[args.indexOf("--doc") + 1]',
      '  if (String(url).includes("iface")) emit({ ok: true, data: { document: { content: "<title>接口设计</title>", revision_id: 1 } } })',
      '  else if (String(url).includes("prd")) emit({ ok: true, data: { document: { content: process.env.FAKE_PRD, revision_id: 490 } } })',
      '  else emit({ ok: false, message: "document not found" })',
      '} else if (args[0] === "sheets") {',
      '  emit({ ok: true, data: { annotated_csv: "[row=1] 是否出海/国际化,是\\n[row=2] 设计已就绪,是\\n[row=3] 是否影响老租户,否\\n" } })',
      '} else emit({ ok: false, message: "unknown command" })',
    ].join('\n'))
    writeFileSync(cli, '#!/bin/sh\nexec "' + process.execPath + '" "' + join(root, 'fake.mjs') + '" "$@"\n')
    chmodSync(cli, 0o755)
    process.env.FAKE_PRD = PRD
  })
  afterEach(() => {
    delete process.env.FAKE_PRD
    rmSync(root, { recursive: true, force: true })
  })

  it.skipIf(process.platform === 'win32')('reads the package and applies metadata rules', async () => {
    const intake = await collectSpec({ task: '需求：https://a.feishu.cn/docx/prd', settings: settings(), language: 'zh' })
    expect(intake.error).toBeUndefined()
    expect(intake.bundle.sources.map(source => source.kind)).toEqual(['prd', 'interface-doc', 'meta-sheet'])
    expect(intake.bundle.sources.find(source => source.kind === 'interface-doc')?.status).toBe('empty')
    expect(intake.bundle.metadata['是否出海/国际化']).toBe('是')
    expect(intake.bundle.content).toBe(PRD)
    expect(intake.bundle.interfaceContent).toBe('<title>接口设计</title>')
    expect(intake.bundle.blankSections).toEqual(['多语言翻译', '交互', '配置迁移'])
    const codes = intake.bundle.findings.map(finding => finding.code)
    expect(codes).toContain('spec.i18n.blank')
    expect(codes).toContain('spec.interaction.blank')
    expect(codes).toContain('spec.interface.empty')
    expect(codes).toContain('spec.metadata.contradiction')
  })

  it.skipIf(process.platform === 'win32')('reports an unreadable PRD without throwing', async () => {
    const intake = await collectSpec({ task: '需求：https://a.feishu.cn/docx/missing', settings: settings(), language: 'zh' })
    expect(intake.error).toContain('document not found')
    expect(intake.bundle.sources[0]?.status).toBe('unreadable')
    expect(intake.bundle.findings[0]?.code).toBe('spec.prd.unreadable')
  })

  it.skipIf(process.platform === 'win32')('records an informational finding when no actor link exists', async () => {
    const intake = await collectSpec({ task: '普通任务，没有链接', settings: settings(), language: 'zh' })
    expect(intake.error).toBeUndefined()
    expect(intake.bundle.sources).toEqual([])
    expect(intake.bundle.findings[0]?.code).toBe('spec.no-prd')
  })
})
describe('spec prompt injection', () => {
  it.skipIf(process.platform === 'win32')('gives the read-only requirements agent the PRD and metadata', async () => {
    const root = mkdtempSync(join(tmpdir(), 'helios-spec-prompt-'))
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
    const workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const cli = join(root, 'fake-cli')
    writeFileSync(join(root, 'fake.mjs'), [
      'const args = process.argv.slice(2)',
      'const emit = value => console.log(JSON.stringify(value))',
      'if (args[0] === "docs") {',
      '  const url = args[args.indexOf("--doc") + 1]',
      '  if (String(url).includes("iface")) emit({ ok: true, data: { document: { content: "POST /api/existing", revision_id: 1 } } })',
      '  else emit({ ok: true, data: { document: { content: process.env.FAKE_PRD, revision_id: 490 } } })',
      '} else if (args[0] === "sheets") {',
      '  emit({ ok: true, data: { annotated_csv: "[row=1] 是否出海/国际化,是\\n" } })',
      '} else emit({ ok: false, message: "unknown command" })',
    ].join('\n'))
    writeFileSync(cli, '#!/bin/sh\nexec "' + process.execPath + '" "' + join(root, 'fake.mjs') + '" "$@"\n')
    chmodSync(cli, 0o755)
    process.env.FAKE_PRD = PRD
    writeFileSync(join(workspace, '.helios.yml'), ['spec:', '  enabled: true', '  cli: ' + cli].join('\n'))
    approveProjectConfig(workspace)
    const agent = { session: { id: 'session-spec-prompt', header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    const prompts: string[] = []
    ctx.provide('subagents', {
      rootOf: () => agent,
      startActivation: async (options: { prompt: Array<{ text: string }> }) => {
        prompts.push(options.prompt.map(part => part.text).join('\n'))
        return {
          childId: 'child-spec',
          result: Promise.resolve({ stopReason: 'completed', output: stageReply({ outcome: 'needs_clarification', summary: 'confirm', artifact: 'confirm' }) }),
          dispose: async () => {},
        }
      },
    } as unknown as Context['subagents'])
    const service = new HeliosService(ctx, { isolationEnabled: () => false })
    try {
      const started = await startTestRun(service, agent, '需求：https://a.feishu.cn/docx/prd')
      for (let attempt = 0; attempt < 1000 && !prompts.length; attempt += 1) await new Promise(resolve => setTimeout(resolve, 5))
      expect(prompts[0]).toContain('老账本的消费账单挂在国内 tab 下')
      expect(prompts[0]).toContain('| 仅国内入口 | 不显示 tab |')
      expect(prompts[0]).toContain('是否出海/国际化：是')
      expect(prompts[0]).toContain('POST /api/existing')
      for (let attempt = 0; attempt < 1000; attempt++) {
        if ((await service.get(agent, started.id)).status === 'paused') break
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      expect((await service.get(agent, started.id)).status).toBe('paused')
    } finally {
      await service.close()
      delete process.env.FAKE_PRD
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('spec start gate', () => {
  it.skipIf(process.platform === 'win32')('blocks the run when the PRD cannot be read', async () => {
    const root = mkdtempSync(join(tmpdir(), 'helios-spec-start-'))
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = join(root, 'home')
    const workspace = join(root, 'workspace')
    mkdirSync(workspace, { recursive: true })
    writeFileSync(join(root, 'empty.mjs'), 'console.log(JSON.stringify({ ok: false, message: "document not found" }))')
    const script = join(root, 'empty-cli')
    writeFileSync(script, '#!/bin/sh\nexec "' + process.execPath + '" "' + join(root, 'empty.mjs') + '" "$@"\n')
    chmodSync(script, 0o755)
    writeFileSync(join(workspace, '.helios.yml'), ['spec:', '  enabled: true', '  cli: ' + script].join('\n'))
    approveProjectConfig(workspace)
    const agent = { session: { id: 'session-spec', header: { cwd: workspace }, snapshotEvents: () => [] } } as unknown as Agent
    const ctx = new Context()
    ctx.provide('subagents', { rootOf: () => agent, startActivation: async () => { throw new Error('not expected') } } as unknown as Context['subagents'])
    const service = new HeliosService(ctx, { isolationEnabled: () => false })
    try {
      await expect(startTestRun(service, agent, '需求：https://a.feishu.cn/docx/missing')).rejects.toThrow(/需求包读取失败/)
    } finally {
      await service.close()
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      rmSync(root, { recursive: true, force: true })
    }
  })
})
describe('PRD revision', () => {
  it('reads the revision from the PRD source', async () => {
    const { prdRevision } = await import('../src/spec.js')
    const { specBundleSchema } = await import('../src/domain.js')
    const bundle = specBundleSchema.parse({
      sources: [
        { kind: 'prd', ref: 'https://a/docx/prd', status: 'ok', revision: '490' },
        { kind: 'meta-sheet', ref: 't/s', status: 'ok' },
      ],
      checkedAt: '2026-12-01T00:00:00.000Z',
    })
    expect(prdRevision(bundle)).toBe('490')
    const empty = specBundleSchema.parse({ sources: [], checkedAt: '2026-12-01T00:00:00.000Z' })
    expect(prdRevision(empty)).toBe('')
  })
})
