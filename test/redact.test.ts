import { afterEach, describe, expect, it } from 'vitest'
import { redactSecrets, secretValues } from '../src/redact.js'
import { runProcess } from '../src/exec.js'

const envKeys = ['HELIOS_TEST_TOKEN', 'HELIOS_TEST_PASSWORD', 'HELIOS_TEST_SHORT'] as const
afterEach(() => {
  for (const key of envKeys) delete process.env[key]
})

describe('secret redaction', () => {
  it('collects matching values from the merged host and command environment', () => {
    process.env.HELIOS_TEST_TOKEN = 'host-token-123'
    process.env.HELIOS_TEST_PASSWORD = 'pw-1234'
    process.env.HELIOS_TEST_SHORT = 'pw'
    const values = secretValues({ ...process.env, SpecSecret: 'command-secret' })
    expect(values).toContain('host-token-123')
    expect(values).toContain('pw-1234')
    expect(values).toContain('command-secret')
    expect(values).not.toContain('pw')
  })

  it('redacts host secrets that a repository script prints', () => {
    process.env.HELIOS_TEST_TOKEN = 'host-token-123'
    const text = 'token=host-token-123 profile=command-secret ok'
    expect(redactSecrets(text, { SpecSecret: 'command-secret' })).toBe('token=*** profile=*** ok')
  })

  it('leaves non-secret environment values intact', () => {
    expect(redactSecrets('workspace=/tmp/project', { ProjectName: 'helios' })).toBe('workspace=/tmp/project')
  })

  it('redacts host credentials at the external process boundary', async () => {
    process.env.HELIOS_TEST_TOKEN = 'host-token-123'
    const successful = await runProcess(process.execPath, ['-e', 'console.log(JSON.stringify({ value: process.env.HELIOS_TEST_TOKEN }))'], 10_000)
    expect(successful.ok).toBe(true)
    expect(JSON.parse(successful.stdout)).toEqual({ value: '***' })

    const failed = await runProcess(process.execPath, ['-e', 'console.log(process.env.HELIOS_TEST_TOKEN); console.error(process.env.HELIOS_TEST_TOKEN); process.exit(2)'], 10_000)
    expect(failed.ok).toBe(false)
    expect(failed.stdout).not.toContain('host-token-123')
    expect(failed.stderr).not.toContain('host-token-123')
    expect(failed.error).not.toContain('host-token-123')
  })
})
