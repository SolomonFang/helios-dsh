import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureWorkspaceDiff, isSensitivePath } from '../src/revision.js'

it('omits modified, staged, and untracked sensitive contents while preserving ordinary changes', async () => {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'helios-review-'))
  try {
    const cwd = temp.path
    const git = (...args: string[]) => execFileSync('git', args, { cwd })
    git('init', '-q')
    writeFileSync(join(cwd, '.env'), 'original-secret\n')
    git('add', '-f', '.env')
    git('-c', 'user.name=Helios', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline')
    writeFileSync(join(cwd, '.env'), 'modified-secret\n')
    mkdirSync(join(cwd, 'Credentials'))
    writeFileSync(join(cwd, 'Credentials', 'service.txt'), 'staged-secret\n')
    writeFileSync(join(cwd, 'app.txt'), 'ordinary change\n')
    git('add', '-f', 'Credentials', 'app.txt')
    writeFileSync(join(cwd, 'signing.KEY'), 'untracked-secret\n')
    const result = await captureWorkspaceDiff(cwd)
    expect(result.diff).toContain('ordinary change')
    expect(result.diff).not.toContain('secret')
    expect(result.complete).toBe(false)
    expect(result.warnings.join(' ')).toContain('3 sensitive file(s)')
    const base = git('rev-parse', 'HEAD').toString().trim()
    git('-c', 'user.name=Helios', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'checkpoint')
    const head = git('rev-parse', 'HEAD').toString().trim()
    writeFileSync(join(cwd, 'app.txt'), 'later edit\n')
    const committed = await captureWorkspaceDiff(cwd, { base, head })
    expect(committed.head).toBe(head)
    expect(committed.diff).toContain('+ordinary change')
    expect(committed.diff).not.toMatch(/later edit|secret/)
    expect(committed.complete).toBe(false)
  } finally {
    temp.remove()
  }
})

describe('isSensitivePath', () => {
  it('skips common credential and key files', () => {
    expect(isSensitivePath('.env')).toBe(true)
    expect(isSensitivePath('config/.env.local')).toBe(true)
    expect(isSensitivePath('.npmrc')).toBe(true)
    expect(isSensitivePath('deploy/id_rsa')).toBe(true)
    expect(isSensitivePath('certs/server.pem')).toBe(true)
    expect(isSensitivePath('secrets/prod.json')).toBe(true)
    expect(isSensitivePath('credentials/aws')).toBe(true)
    expect(isSensitivePath('vault.p12')).toBe(true)
  })

  it('keeps ordinary source files reviewable', () => {
    expect(isSensitivePath('src/credentials.ts')).toBe(false)
    expect(isSensitivePath('src/env.ts')).toBe(false)
    expect(isSensitivePath('docs/secret-handling.md')).toBe(false)
    expect(isSensitivePath('package.json')).toBe(false)
  })
})
