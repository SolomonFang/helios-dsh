import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { interfaceEndpointSchema, publishConfigSchema } from '../src/domain.js'
import { PUBLISH_MARKER, hashInterfaces, hashPublishContent, publishInterfaces, recoverPublishIntent, renderInterfaces } from '../src/publish.js'

const endpoint = interfaceEndpointSchema.parse({
  name: '查询待交票设置',
  method: 'POST',
  path: '/api/invoice/settlement/push',
  auth: 'token',
  request: [{ name: 'isEnable', type: 'boolean', required: true, description: '是否开启待交票', example: 'true' }],
  response: [{ name: 'code', type: 'string' }],
  errors: [{ code: '6047053', message: '无权限' }],
  callers: ['artemis'],
})

describe('interface rendering', () => {
  it('renders the template with request, response and errors', () => {
    const markdown = renderInterfaces([endpoint], undefined, 'abcdef123456', 'zh')
    expect(markdown).toContain(PUBLISH_MARKER)
    expect(markdown).toContain('POST /api/invoice/settlement/push')
    expect(markdown).toContain('请求参数')
    expect(markdown).toContain('isEnable')
    expect(markdown).toContain('6047053')
    expect(markdown).toContain('artemis')
  })

  it('hashes the endpoint list', () => {
    expect(hashInterfaces([endpoint])).toBe(hashInterfaces([endpoint]))
    expect(hashInterfaces([endpoint])).not.toBe(hashInterfaces([]))
  })
})

describe('publishing', () => {
  let root = ''
  let cli = ''
  let statePath = ''
  const settings = (mode: 'preview' | 'append' | 'update' | 'off') => publishConfigSchema.parse({ mode, cli, timeoutMs: 20000 })

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'helios-publish-'))
    statePath = join(root, 'state.json')
    writeFileSync(statePath, JSON.stringify({ content: '# 接口设计\n\n模板', revision: 1, updateFails: false, fetchFails: false }))
    writeFileSync(join(root, 'fake.mjs'), [
      'import fs from "node:fs"',
      'const args = process.argv.slice(2)',
      'const statePath = process.env.FAKE_STATE',
      'const read = () => JSON.parse(fs.readFileSync(statePath, "utf8"))',
      'const write = value => fs.writeFileSync(statePath, JSON.stringify(value))',
      'if (args[0] === "docs" && args[1] === "+fetch") {',
      '  const state = read()',
      '  if (state.fetchFails) { console.log(JSON.stringify({ ok: false, message: "denied" })); process.exit(1) }',
      '  const content = state.corruptReadback ? "# wrong readback" : state.content',
      '  state.corruptReadback = false',
      '  write(state)',
      '  console.log(JSON.stringify({ ok: true, data: { document: { content, revision_id: state.revision } } }))',
      '} else if (args[0] === "docs" && args[1] === "+update") {',
      '  const state = read()',
      '  if (state.updateFails) { console.log(JSON.stringify({ ok: false, message: "revision conflict" })); process.exit(1) }',
      '  const command = args[args.indexOf("--command") + 1]',
      '  if (state.failRollbackAfter === state.revision && command === "str_replace") { console.log(JSON.stringify({ ok: false, message: "rollback conflict" })); process.exit(1) }',
      '  const contentIndex = args.indexOf("--content")',
      '  if (command === "str_replace") {',
      '    const pattern = args[args.indexOf("--pattern") + 1]',
      '    if (!state.content.includes(pattern)) { console.log(JSON.stringify({ ok: false, message: "pattern not found" })); process.exit(1) }',
      '    state.content = state.content.replace(pattern, args[contentIndex + 1])',
      '  } else {',
      '    state.content = state.content + "\\n" + args[contentIndex + 1]',
      '  }',
      '  state.revision += 1',
      '  if (state.corruptAfterUpdate) { state.corruptReadback = true; state.corruptAfterUpdate = false }',
      '  write(state)',
      '  console.log(JSON.stringify({ ok: true, data: { document: { revision_id: state.revision }, result: "success" } }))',
      '} else { console.log(JSON.stringify({ ok: false, message: "unknown command" })) }',
    ].join('\n'))
    cli = join(root, 'fake-cli')
    writeFileSync(cli, '#!/bin/sh\nexec "' + process.execPath + '" "' + join(root, 'fake.mjs') + '" "$@"\n')
    chmodSync(cli, 0o755)
    process.env.FAKE_STATE = statePath
  })
  afterEach(() => {
    delete process.env.FAKE_STATE
    rmSync(root, { recursive: true, force: true })
  })

  const input = (mode: 'preview' | 'append' | 'update' | 'off') => ({ endpoints: [endpoint], target: 'https://x.feishu.cn/docx/iface', settings: settings(mode), language: 'zh' as const })
  const intent = (beforeContent: string) => {
    const markdown = renderInterfaces([endpoint], undefined, hashInterfaces([endpoint]), 'zh', '2026-12-01T00:00:00.000Z')
    return {
      status: 'publishing' as const,
      operationId: '00000000-0000-4000-8000-000000000099',
      target: 'https://x.feishu.cn/docx/iface',
      beforeContentHash: hashPublishContent(beforeContent),
      revisionBefore: '1', revisionAfter: '', hash: hashInterfaces([endpoint]), endpoints: 1,
      markdown, previous: '', replaced: false, reason: '', checkedAt: '2026-12-01T00:00:00.000Z',
    }
  }

  it.skipIf(process.platform === 'win32')('previews without touching the document', async () => {
    const result = await publishInterfaces(input('preview'))
    expect(result.status).toBe('preview')
    expect(result.markdown).toContain(PUBLISH_MARKER)
    expect(JSON.parse(readFileSync(statePath, 'utf8')).content).toBe('# 接口设计\n\n模板')
  })

  it.skipIf(process.platform === 'win32')('appends once and verifies the read-back', async () => {
    const result = await publishInterfaces(input('append'))
    expect(result.status).toBe('written')
    expect(result.revisionBefore).toBe('1')
    expect(result.revisionAfter).toBe('2')
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    expect(state.content).toContain(PUBLISH_MARKER)
    expect(state.content).toContain('/api/invoice/settlement/push')
  })

  it.skipIf(process.platform === 'win32')('persists the complete operation intent before the external write', async () => {
    const operationId = '00000000-0000-4000-8000-000000000098'
    const intents: unknown[] = []
    const result = await publishInterfaces({ ...input('append'), operationId, onIntent: value => { intents.push(value) } })
    expect(result.status).toBe('written')
    expect(result.operationId).toBe(operationId)
    expect(result.beforeContentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(intents).toHaveLength(1)
    expect(intents[0]).toMatchObject({
      operationId, previous: '', replaced: false, revisionBefore: '1',
      beforeContentHash: result.beforeContentHash, markdown: result.markdown,
    })
  })

  it.skipIf(process.platform === 'win32')('refuses to write twice', async () => {
    await publishInterfaces(input('append'))
    const second = await publishInterfaces(input('append'))
    expect(second.status).toBe('already-written')
    expect(JSON.parse(readFileSync(statePath, 'utf8')).revision).toBe(2)
  })

  it.skipIf(process.platform === 'win32')('reports a failed write and an unreadable target', async () => {
    writeFileSync(statePath, JSON.stringify({ content: 'x', revision: 1, updateFails: true, fetchFails: false }))
    expect((await publishInterfaces(input('append'))).status).toBe('failed')
    writeFileSync(statePath, JSON.stringify({ content: '', revision: 1, updateFails: false, fetchFails: true }))
    expect((await publishInterfaces(input('append'))).status).toBe('failed')
  })


  it.skipIf(process.platform === 'win32')('fails when the read-back does not contain the written contract', async () => {
    writeFileSync(statePath, JSON.stringify({ content: '# 接口设计', revision: 1, updateFails: false, fetchFails: false, corruptAfterUpdate: true }))
    const result = await publishInterfaces(input('append'))
    expect(result.status).toBe('failed')
    expect(result.reason).toContain('读回文档中找不到契约段')
    expect(result.reason).toContain('/api/invoice/settlement/push')
    expect(result.rollback).toMatchObject({ status: 'succeeded', revisionBefore: '2', revisionAfter: '3' })
    expect(JSON.parse(readFileSync(statePath, 'utf8')).content).toBe('# 接口设计\n')
  })

  it.skipIf(process.platform === 'win32')('replaces an older section in place', async () => {
    const oldEndpoint = interfaceEndpointSchema.parse({ name: '旧接口', method: 'GET', path: '/api/old' })
    const oldSection = renderInterfaces([oldEndpoint], undefined, hashInterfaces([oldEndpoint]), 'zh')
    writeFileSync(statePath, JSON.stringify({ content: '# 接口设计\n\n' + oldSection, revision: 3, updateFails: false, fetchFails: false }))
    const result = await publishInterfaces(input('update'))
    expect(result.status).toBe('written')
    expect(result.replaced).toBe(true)
    expect(result.previous).toContain('/api/old')
    expect(result.revisionBefore).toBe('3')
    expect(result.revisionAfter).toBe('4')
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    expect(state.content).not.toContain('/api/old')
    expect(state.content).toContain('/api/invoice/settlement/push')
    expect(state.content.split(PUBLISH_MARKER).length - 1).toBe(1)
  })

  it.skipIf(process.platform === 'win32')('restores the old section when replacement read-back fails', async () => {
    const oldEndpoint = interfaceEndpointSchema.parse({ name: '旧接口', method: 'GET', path: '/api/old' })
    const oldSection = renderInterfaces([oldEndpoint], undefined, hashInterfaces([oldEndpoint]), 'zh')
    const original = '# 接口设计\n\n' + oldSection
    writeFileSync(statePath, JSON.stringify({ content: original, revision: 3, updateFails: false, fetchFails: false, corruptAfterUpdate: true }))
    const result = await publishInterfaces(input('update'))
    expect(result.status).toBe('failed')
    expect(result.rollback?.reason).toBe('旧内容已读回确认')
    expect(result.rollback).toMatchObject({ status: 'succeeded', revisionBefore: '4', revisionAfter: '5' })
    expect(result.reason).toContain('已自动恢复写前内容')
    expect(JSON.parse(readFileSync(statePath, 'utf8')).content).toBe(original)
  })

  it.skipIf(process.platform === 'win32')('surfaces a failed automatic rollback without hiding the new content', async () => {
    const oldEndpoint = interfaceEndpointSchema.parse({ name: '旧接口', method: 'GET', path: '/api/old' })
    const oldSection = renderInterfaces([oldEndpoint], undefined, hashInterfaces([oldEndpoint]), 'zh')
    writeFileSync(statePath, JSON.stringify({ content: '# 接口设计\n\n' + oldSection, revision: 1, updateFails: false, fetchFails: false, corruptAfterUpdate: true, failRollbackAfter: 2 }))
    const result = await publishInterfaces(input('update'))
    expect(result.status).toBe('failed')
    expect(result.rollback).toMatchObject({ status: 'failed', reason: 'rollback conflict' })
    expect(result.reason).toContain('自动恢复失败')
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    expect(state.content).toContain('/api/invoice/settlement/push')
    expect(state.content).not.toContain('/api/old')
  })

  it.skipIf(process.platform === 'win32')('recognises an up-to-date section without writing', async () => {
    const section = renderInterfaces([endpoint], undefined, hashInterfaces([endpoint]), 'zh')
    writeFileSync(statePath, JSON.stringify({ content: '# 接口设计\n\n' + section, revision: 2, updateFails: false, fetchFails: false }))
    const result = await publishInterfaces(input('update'))
    expect(result.status).toBe('already-written')
    expect(JSON.parse(readFileSync(statePath, 'utf8')).revision).toBe(2)
  })

  it.skipIf(process.platform === 'win32')('blocks approval instead of accepting an old section in append mode', async () => {
    const oldEndpoint = interfaceEndpointSchema.parse({ name: '旧接口', method: 'GET', path: '/api/old' })
    const oldSection = renderInterfaces([oldEndpoint], undefined, hashInterfaces([oldEndpoint]), 'zh')
    writeFileSync(statePath, JSON.stringify({ content: '# 接口设计\n\n' + oldSection, revision: 1, updateFails: false, fetchFails: false }))
    const result = await publishInterfaces(input('append'))
    expect(result.status).toBe('failed')
    expect(result.reason).toContain('update')
    expect(JSON.parse(readFileSync(statePath, 'utf8')).content).toContain('/api/old')
  })

  it.skipIf(process.platform === 'win32')('keeps the document intact when replacement is rejected', async () => {
    const oldEndpoint = interfaceEndpointSchema.parse({ name: '旧接口', method: 'GET', path: '/api/old' })
    const oldSection = renderInterfaces([oldEndpoint], undefined, hashInterfaces([oldEndpoint]), 'zh')
    const original = '# 接口设计\n\n' + oldSection
    writeFileSync(statePath, JSON.stringify({ content: original, revision: 1, updateFails: true, fetchFails: false }))
    const result = await publishInterfaces(input('update'))
    expect(result.status).toBe('failed')
    expect(JSON.parse(readFileSync(statePath, 'utf8')).content).toBe(original)
  })

  it.skipIf(process.platform === 'win32')('reuses a verified write after an interrupted publish without writing twice', async () => {
    const before = '# 接口设计\n\n模板'
    const pending = intent(before)
    writeFileSync(statePath, JSON.stringify({ content: `${before}\n${pending.markdown}`, revision: 2, updateFails: false, fetchFails: false }))
    const result = await recoverPublishIntent(pending, settings('append'), 'zh')
    expect(result).toMatchObject({ status: 'already-written', operationId: pending.operationId, revisionAfter: '2' })
    expect(JSON.parse(readFileSync(statePath, 'utf8')).revision).toBe(2)
  })

  it.skipIf(process.platform === 'win32')('allows a human retry only when read-back proves no write occurred', async () => {
    const before = '# 接口设计\n\n模板'
    const result = await recoverPublishIntent(intent(before), settings('append'), 'zh')
    expect(result.status).toBe('failed')
    expect(result.reason).toContain('尚未写入')
    expect(JSON.parse(readFileSync(statePath, 'utf8')).revision).toBe(1)
  })

  it.skipIf(process.platform === 'win32')('blocks changed or unreadable documents without retry or rollback', async () => {
    const before = '# 接口设计\n\n模板'
    writeFileSync(statePath, JSON.stringify({ content: '# third-party edit', revision: 9, updateFails: false, fetchFails: false }))
    expect((await recoverPublishIntent(intent(before), settings('append'), 'zh')).reason).toContain('未自动重试、覆盖或回滚')
    expect(JSON.parse(readFileSync(statePath, 'utf8')).revision).toBe(9)
    writeFileSync(statePath, JSON.stringify({ content: before, revision: 1, updateFails: false, fetchFails: true }))
    expect((await recoverPublishIntent(intent(before), settings('append'), 'zh')).reason).toContain('无法读回目标文档')
    expect(JSON.parse(readFileSync(statePath, 'utf8')).revision).toBe(1)
  })

  it('skips when disabled or when there is nothing to publish', async () => {
    expect((await publishInterfaces(input('off'))).status).toBe('skipped')
    expect((await publishInterfaces({ endpoints: [], target: 'https://x/docx/a', settings: settings('preview'), language: 'zh' })).status).toBe('skipped')
  })
})