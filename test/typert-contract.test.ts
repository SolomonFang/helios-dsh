import { describe, expect, it } from 'vitest'
import { validateTypertManifest } from '@deepseek-ai/dsh-typert-loader'
import { TYPERT_REMOTE } from '../src/remote.js'
import { TYPERT } from '../src/typert.js'
import { emptyQualityData } from '../src/quality.js'
import { emptyControl } from '../src/cohort.js'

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
      'helios/activity',
      'helios/attentionCount',
      'helios/cohort',
      'helios/deletionImpact',
      'helios/discoverRepositories',
      'helios/dueReviews',
      'helios/effort',
      'helios/fileDiff',
      'helios/inspectRun',
      'helios/listAllRunItems',
      'helios/pilot',
      'helios/quality',
      'helios/runCenterPage',
      'helios/sessionStartOptions',
      'helios/setSessionStartOptions',
      'helios/workspaceBranches',
    ])
    expect(new Set(invocations.map(invocation => invocation.service))).toEqual(new Set(['helios']))
  })

  it('only accepts an optional run cursor for the profile-wide follow-up queue', () => {
    const descriptors = TYPERT_REMOTE.descriptors as unknown as Array<{
      method: string; input: (options: { strict: boolean }) => { create: () => { parse: (value: unknown) => unknown } }
    }>
    const codec = descriptors.find(d => d.method === 'dueReviews')!.input({ strict: true }).create()
    const after = '00000000-0000-4000-8000-000000000001'
    expect(() => codec.parse({ agentId: 'root' })).not.toThrow()
    expect(codec.parse({ agentId: 'root', after })).toHaveProperty('after', after)
    expect(() => codec.parse({ agentId: 'root', after: '/private' })).toThrow()
  })

  it('refuses profile overrides, unstructured controls and impossible cohort outcomes', () => {
    const descriptors = TYPERT_REMOTE.descriptors as unknown as Array<{
      method: string; input: (options: { strict: boolean }) => { create: () => { parse: (value: unknown) => unknown } }
    }>
    const codec = descriptors.find(d => d.method === 'cohort')!.input({ strict: true }).create()
    const parse = (query: unknown) => codec.parse({ agentId: 'root', query })
    const data = emptyControl()
    const q = { action: 'record', revision: 0, code: 'B01', slot: 1, data }
    expect(parse(q)).toHaveProperty('query', q)
    for (const patch of [{ profile: 'x' }, { slot: 0 }, { slot: 501 }, { revision: -1 }, { revision: undefined }, { code: '=cmd' }, { code: 'B012345678' }]) {
      expect(() => parse({ ...q, ...patch })).toThrow()
    }
    for (const patch of [{ notes: 'private' }, { seconds: -1 }, { seconds: 0.25 }, { modelUsd: 0.0000001 }, { outcome: 'verified' },
      { first: 'none', outcome: 'verified' }, { quality: 'clean' }, { repairSeconds: 1 }, { repairUsd: 0 }]) {
      expect(() => parse({ ...q, data: { ...data, ...patch } })).toThrow()
    }
    expect(() => parse({ action: 'create', code: 'B01', days: 0 })).toThrow()
  })

  it('validates every defect category, amount, revision and review boundary on the wire', () => {
    const descriptors = TYPERT_REMOTE.descriptors as unknown as Array<{
      method: string; input: (options: { strict: boolean }) => { create: () => { parse: (value: unknown) => unknown } }
    }>
    const codec = descriptors.find(d => d.method === 'quality')!.input({ strict: true }).create()
    const runId = '00000000-0000-4000-8000-000000000001'
    const data = emptyQualityData()
    const save = { action: 'save', runId, data, revision: 0 }
    const parse = (query: unknown) => codec.parse({ agentId: 'root', query })
    expect(parse(save)).toHaveProperty('query', save)
    for (const patch of [{ profile: 'other' }, { revision: undefined }, { revision: 1.5 }, { action: 'confirm' }, { appliedAt: 'now' },
      { status: 'reviewed' }, { dueAt: 'now' }, { runId: 'bad' }]) expect(() => parse({ ...save, ...patch })).toThrow()
    for (const patch of [{ severe: 1 }, { byCause: {} }, { byCause: { ...data.byCause, design: 1000 } }, { byCause: { ...data.byCause, unknown: -1 } },
      { repairSeconds: 31536001 }, { repairSeconds: -1 }, { repairUsd: 0.0000001 }, { repairUsd: 1000001 }, { repairUsd: -1 }, { text: 'private' }]) {
      expect(() => parse({ ...save, data: { ...data, ...patch } })).toThrow()
    }
  })

  it('requires a revision for time changes and refuses forged clocks, profile overrides and bad durations', () => {
    const descriptors = TYPERT_REMOTE.descriptors as unknown as Array<{
      method: string; input: (options: { strict: boolean }) => { create: () => { parse: (value: unknown) => unknown } }
    }>
    const codec = descriptors.find(d => d.method === 'effort')!.input({ strict: true }).create()
    const runId = '00000000-0000-4000-8000-000000000001'
    const query = { runId, action: 'add', category: 'review', seconds: 1, revision: 0 }
    const parse = (value: unknown) => codec.parse({ agentId: 'root', query: value })
    expect(parse(query)).toHaveProperty('query', query)
    for (const patch of [{ revision: undefined }, { category: 'code' }, { profile: 'other' }, { seconds: 0 }, { seconds: 43201 },
      { seconds: 1.2 }, { startedAt: 'now' }, { runId: 'invalid' }, { action: 'stop' }]) expect(() => parse({ ...query, ...patch })).toThrow()
    expect(() => parse({ runId, action: 'confirm', revision: 1 })).toThrow()
  })

  it('limits pilot lookback and rejects profile overrides before lookup', () => {
    const descriptors = TYPERT_REMOTE.descriptors as unknown as Array<{
      method: string; input: (options: { strict: boolean }) => { create: () => { parse: (value: unknown) => unknown } }
    }>
    const codec = descriptors.find(d => d.method === 'pilot')!.input({ strict: true }).create()
    const payload = { agentId: 'session-1', query: { days: 7, workspace: '/a/b' } }
    expect(codec.parse(payload)).toEqual(payload)
    for (const query of [{ days: 0 }, { days: 1.5 }, { days: 366 }, { days: 30, profile: 'other' }, { days: 7, workspace: ' ' }]) {
      expect(() => codec.parse({ ...payload, query })).toThrow()
    }
  })

  it('rejects invalid history cursors and non-UUID run IDs before lookup', () => {
    const descriptors = TYPERT_REMOTE.descriptors as unknown as Array<{
      method: string; input: (options: { strict: boolean }) => { create: () => { parse: (value: unknown) => unknown } }
    }>
    const codec = descriptors.find(d => d.method === 'activity')!.input({ strict: true }).create()
    const payload = { agentId: 'session-1', query: { runId: '00000000-0000-4000-8000-000000000001', before: 12 } }
    expect(codec.parse(payload)).toEqual(payload)
    for (const before of [0, 1.2, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => codec.parse({ ...payload, query: { ...payload.query, before } })).toThrow()
    }
    expect(() => codec.parse({ ...payload, query: { runId: 'bad' } })).toThrow()
  })

  it('validates per-session start option patches', () => {
    const descriptors = TYPERT_REMOTE.descriptors as unknown as Array<{
      method: string
      input: (options?: { strict?: boolean }) => { create: () => { parse: (value: unknown) => unknown } }
    }>
    const update = descriptors.find(descriptor => descriptor.method === 'setSessionStartOptions')!
    const input = update.input({ strict: true }).create()
    expect(input.parse({ agentId: 'session-1', patch: { role: 'backend' } })).toEqual({ agentId: 'session-1', patch: { role: 'backend' } })
    expect(input.parse({ agentId: 'session-1', patch: { role: null, baseBranch: null } })).toEqual({ agentId: 'session-1', patch: { role: null, baseBranch: null } })
    expect(() => input.parse({ agentId: 'session-1', patch: { role: 'qa' } })).toThrow()
  })

  it('rejects nested unknown fields only in strict input mode', () => {
    const descriptors = TYPERT_REMOTE.descriptors as unknown as Array<{
      method: string
      input: (options?: { strict?: boolean }) => { create: () => { parse: (value: unknown) => unknown } }
    }>
    const update = descriptors.find(descriptor => descriptor.method === 'setSessionStartOptions')!
    const strictPatch = { role: 'backend', unexpected: { nested: true } }
    expect(update.input({ strict: false }).create().parse({ agentId: 'session-1', patch: strictPatch }))
      .toEqual({ agentId: 'session-1', patch: { role: 'backend' } })
    expect(() => update.input({ strict: true }).create().parse({ agentId: 'session-1', patch: strictPatch })).toThrow()

    const page = descriptors.find(descriptor => descriptor.method === 'runCenterPage')!
    expect(() => page.input({ strict: true }).create().parse({ agentId: 'session-1', query: { search: 'x', unexpected: true } })).toThrow()
    const activity = descriptors.find(descriptor => descriptor.method === 'activity')!
    expect(() => activity.input({ strict: true }).create().parse({
      agentId: 'session-1', query: { runId: '00000000-0000-4000-8000-000000000001', unexpected: true },
    })).toThrow()
  })
})
