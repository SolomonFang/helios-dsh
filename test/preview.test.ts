import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PreviewManager } from '../src/preview.js'
import { repositoryRecordSchema } from '../src/project-schema.js'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helios-preview-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function repository(preview?: Record<string, unknown>) {
  return repositoryRecordSchema.parse({
    id: 'repo-preview',
    name: 'web',
    path: root,
    kind: 'git',
    profile: preview ? { preview } : {},
    createdAt: '2026-12-21T00:00:00.000Z',
    updatedAt: '2026-12-21T00:00:00.000Z',
  })
}

describe('preview manager', () => {
  it('starts a local process, probes readiness, exposes logs and stops it', async () => {
    const manager = new PreviewManager()
    const script = [
      'const http = require("node:http")',
      'const server = http.createServer((req, res) => { res.writeHead(200); res.end("ok") })',
      'server.listen(Number(process.env.PORT), "127.0.0.1", () => console.log("listening"))',
    ].join(';')
    try {
      const started = await manager.start(repository({
        command: [process.execPath, '-e', script],
        readyUrl: 'http://127.0.0.1:{port}/',
        readyTimeoutMs: 10_000,
        timeoutMs: 10_000,
      }))
      expect(started.status).toBe('running')
      expect(started.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
      expect(started.port).toBeGreaterThan(0)
      expect(started.pid).toBeGreaterThan(0)
      expect(started.logs).toContain('listening')
      expect(manager.list('repo-preview')).toHaveLength(1)

      const stopped = manager.stop(started.id)
      expect(stopped?.status).toBe('stopped')
      expect(manager.stop('missing')).toBeUndefined()
    } finally {
      manager.stopAll()
    }
  })

  it('refuses a repository without a preview command', async () => {
    const manager = new PreviewManager()
    await expect(manager.start(repository())).rejects.toThrow(/没有配置预览命令/)
  })

  it('redacts secret-like environment values from preview logs', async () => {
    const manager = new PreviewManager()
    try {
      const preview = await manager.start(repository({
        command: [process.execPath, '-e', 'process.stdout.write(process.env.API_TOKEN ?? "")'],
        env: { API_TOKEN: 'preview-secret-value' },
        readyTimeoutMs: 1000,
      }))
      expect(preview.logs).toBe('***')
      expect(preview.logs).not.toContain('preview-secret-value')
    } finally {
      manager.stopAll()
    }
  })
})
