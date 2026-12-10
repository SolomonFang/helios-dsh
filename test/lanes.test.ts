import { describe, expect, it } from 'vitest'
import { coverageSchema, interfaceEndpointSchema } from '../src/domain.js'
import { buildLanePlan } from '../src/lanes.js'
import { buildFreeze, hashInterfaces } from '../src/publish.js'

const coverage = coverageSchema.parse({
  cells: [
    { end: 'frontend', decision: 'change', reason: '页面', repository: '/repo/front' },
    { end: 'i18n', decision: 'change', reason: '文案', repository: '/repo/front' },
    { end: 'service', decision: 'change', reason: '接口', repository: '/repo/back' },
    { end: 'config', decision: 'no-change', reason: '复用现有配置', repository: '/repo/back' },
  ],
})

describe('lane planning', () => {
  it('groups changed ends into one lane per repository', () => {
    const plan = buildLanePlan(coverage)
    expect(plan.lanes).toEqual([
      { id: 'lane-1', repository: '/repo/back', ends: ['service'], owner: '' },
      { id: 'lane-2', repository: '/repo/front', ends: ['frontend', 'i18n'], owner: '' },
    ])
  })

  it('resolves owners by end first and repository second', () => {
    const plan = buildLanePlan(coverage, { frontend: '测试用户A', '/repo/back': '测试用户B' })
    expect(plan.lanes[0]?.owner).toBe('测试用户B')
    expect(plan.lanes[1]?.owner).toBe('测试用户A')
  })

  it('returns no lanes when nothing changes', () => {
    const plan = buildLanePlan(coverageSchema.parse({ cells: [{ end: 'frontend', decision: 'no-change', reason: '无改动' }] }))
    expect(plan.lanes).toEqual([])
  })
})

describe('contract freeze', () => {
  const endpoint = interfaceEndpointSchema.parse({ name: '查询', method: 'POST', path: '/api/x' })

  it('stores the contract hash and document revision', () => {
    const freeze = buildFreeze([endpoint], '7')
    expect(freeze.hash).toBe(hashInterfaces([endpoint]))
    expect(freeze.revision).toBe('7')
    expect(freeze.endpoints).toHaveLength(1)
    expect(freeze.approvedAt).toMatch(/^\d{4}-/u)
  })

  it('changes the hash when the contract changes', () => {
    const other = interfaceEndpointSchema.parse({ name: '查询', method: 'POST', path: '/api/y' })
    expect(buildFreeze([endpoint], '').hash).not.toBe(buildFreeze([other], '').hash)
  })
})
