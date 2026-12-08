import { describe, expect, it } from 'vitest'
import { isSensitivePath } from '../src/revision.js'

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
