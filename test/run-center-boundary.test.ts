import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RunStore } from '../src/run-store.js'
import { makeRun } from './helpers.js'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('run center attention projection boundaries', () => {
  it.each([499, 501, 502])('matches direct attention queries with %i attention rows', async count => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const directory = mkdtempSync(join(tmpdir(), 'helios-attention-boundary-'))
    directories.push(directory)
    const file = join(directory, 'runs.sqlite')
    const store = new RunStore(file, 'boundary')
    const agent = { session: { id: 'boundary-session' } } as Agent
    try {
      for (let index = 0; index < count; index++) {
        const run = makeRun({ id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
          sessionId: 'boundary-session', task: `Attention ${index}`, status: 'failed',
          createdAt: new Date(Date.now() - index * 1000).toISOString() })
        store.save(agent, run)
      }
      const running = makeRun({ id: '00000000-0000-4000-8000-000000009999', sessionId: 'boundary-session', task: 'Not attention', status: 'running',
        preflight: { workspace: '/outside', stages: [], repositoryCount: 1, repositoryScanComplete: true, hasGitBaseline: true, warnings: [], checkedAt: '2026-12-01T00:00:00.000Z' },
        repositoryTargets: [{ sourcePath: '/outside-repo', path: '/outside-repo', isolated: false }] })
      store.save(agent, running)
      const deleted = makeRun({ id: '00000000-0000-4000-8000-000000009998', sessionId: 'boundary-session', task: 'Tombstone', status: 'failed', deletedAt: new Date().toISOString() })
      store.save(agent, deleted)
      const other = new RunStore(file, 'other')
      try {
        other.save(agent, makeRun({ id: '00000000-0000-4000-8000-000000009997', sessionId: 'boundary-session', task: 'Other profile', status: 'failed' }))
      } finally {
        other.close()
      }
      const direct = store.listAllItems({ attention: true })
      const reused = store.listAllItems().filter(item => item.attentionKind)
      expect(direct.length).toBe(Math.min(500, count))
      expect(reused).toEqual(direct)
      const page = store.runCenterPage()
      expect(page.total).toBe(count + 1)
      expect(page.runs).toHaveLength(500)
      expect(page.truncated).toBe(page.total > page.runs.length)
      expect(page.workspaces).toContain('/outside')
      expect(page.repositories).toContain('/outside-repo')
      expect(store.runCenterPage({ search: 'Attention 0' })).toMatchObject({ total: 1, truncated: false, runs: [{ task: 'Attention 0' }] })
    } finally {
      store.close()
    }
  })
})
