import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { interfaceEndpointSchema, publishConfigSchema } from '../src/domain.js'
import { PUBLISH_MARKER, hashInterfaces, publishInterfaces, renderInterfaces } from '../src/publish.js'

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
  const settings = (mode: 'preview' | 'append' | 'off') => publishConfigSchema.parse({ mode, cli, timeoutMs: 20000 })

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
      '  console.log(JSON.stringify({ ok: true, data: { document: { content: state.content, revision_id: state.revision } } }))',
      '} else if (args[0] === "docs" && args[1] === "+update") {',
      '  const state = read()',
      '  if (state.updateFails) { console.log(JSON.stringify({ ok: false, message: "revision conflict" })); process.exit(1) }',
      '  const index = args.indexOf("--content")',
      '  state.content = state.content + "\\n" + args[index + 1]',
      '  state.revision += 1',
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

  const input = (mode: 'preview' | 'append' | 'off') => ({ endpoints: [endpoint], target: 'https://x.feishu.cn/docx/iface', settings: settings(mode), language: 'zh' as const })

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

  it('skips when disabled or when there is nothing to publish', async () => {
    expect((await publishInterfaces(input('off'))).status).toBe('skipped')
    expect((await publishInterfaces({ endpoints: [], target: 'https://x/docx/a', settings: settings('preview'), language: 'zh' })).status).toBe('skipped')
  })
})
