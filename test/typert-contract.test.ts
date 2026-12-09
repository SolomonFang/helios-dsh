import { describe, expect, it } from 'vitest'
import { validateTypertManifest } from '@deepseek-ai/dsh-typert-loader'
import { TYPERT_REMOTE } from '../src/remote.js'
import { TYPERT } from '../src/typert.js'

describe('typert host artifact', () => {
  it('passes the Host manifest validator', () => {
    const manifest = validateTypertManifest('helios-dsh', TYPERT)
    expect(manifest.package).toBe('helios-dsh')
    expect(manifest.face).toBe('host')
    expect(manifest.invocations).toEqual(TYPERT_REMOTE.descriptors)
  })

  it('keeps the generated descriptor set stable', () => {
    const invocations = TYPERT_REMOTE.descriptors as unknown as Array<{ namespace: string; method: string; service: string }>
    expect(invocations.map(invocation => `${invocation.namespace}/${invocation.method}`).sort()).toEqual([
      'helios/attentionCount',
      'helios/fileDiff',
      'helios/inspectRun',
      'helios/listAllRunItems',
    ])
    expect(new Set(invocations.map(invocation => invocation.service))).toEqual(new Set(['helios']))
  })
})
