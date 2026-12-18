import { describe, expect, it } from 'vitest'
import { principleRuleSchema } from '../src/domain.js'
import { describePrinciples, evaluatePrinciples } from '../src/principles.js'

const files = [
  { path: 'src/login.ts', repository: '/repo/app' },
  { path: 'package.json', repository: '/repo/app' },
]

describe('principles', () => {
  it('reports files a forbidden-paths rule rules out', () => {
    const rule = principleRuleSchema.parse({ id: 'no-dependency-changes', kind: 'forbidden-paths', paths: ['**/package.json'] })
    const findings = evaluatePrinciples({ rules: [rule], files, interfaceRequired: false })
    expect(findings).toHaveLength(1)
    expect(findings[0]?.severity).toBe('high')
    expect(findings[0]?.message).toContain('no-dependency-changes')
    expect(findings[0]?.message).toContain('package.json')
  })

  it('stays silent when nothing matches', () => {
    const rule = principleRuleSchema.parse({ id: 'no-lockfile', kind: 'forbidden-paths', paths: ['**/pnpm-lock.yaml'] })
    expect(evaluatePrinciples({ rules: [rule], files, interfaceRequired: false })).toEqual([])
  })

  it('enforces the changed-file budget', () => {
    const rule = principleRuleSchema.parse({ id: 'small-change', kind: 'max-changed-files', limit: 1 })
    const findings = evaluatePrinciples({ rules: [rule], files, interfaceRequired: false })
    expect(findings[0]?.severity).toBe('medium')
    expect(findings[0]?.message).toContain('2 个文件')
    expect(findings[0]?.message).toContain('1')
  })

  it('accepts a change that stays inside the budget', () => {
    const rule = principleRuleSchema.parse({ id: 'small-change', kind: 'max-changed-files', limit: 5 })
    expect(evaluatePrinciples({ rules: [rule], files, interfaceRequired: false })).toEqual([])
  })

  it('requires the interface contract to be written back when the requirement links one', () => {
    const rule = principleRuleSchema.parse({ id: 'interfaces-must-be-published', kind: 'publish-required' })
    const missing = evaluatePrinciples({ rules: [rule], files, interfaceRequired: true, publish: { status: 'preview' } })
    expect(missing[0]?.severity).toBe('high')
    expect(missing[0]?.message).toContain('preview')

    expect(evaluatePrinciples({ rules: [rule], files, interfaceRequired: true, publish: { status: 'written' } })).toEqual([])
    expect(evaluatePrinciples({ rules: [rule], files, interfaceRequired: true })).toHaveLength(1)
  })

  it('does not require publishing when no interface document is linked', () => {
    const rule = principleRuleSchema.parse({ id: 'interfaces-must-be-published', kind: 'publish-required' })
    expect(evaluatePrinciples({ rules: [rule], files, interfaceRequired: false, publish: { status: 'skipped' } })).toEqual([])
  })

  it('describes the frozen rules for a prompt', () => {
    const rules = [
      principleRuleSchema.parse({ id: 'no-deps', kind: 'forbidden-paths', paths: ['**/package.json'], description: '不新增依赖' }),
      principleRuleSchema.parse({ id: 'small', kind: 'max-changed-files', limit: 20 }),
      principleRuleSchema.parse({ id: 'publish', kind: 'publish-required' }),
    ]
    const lines = describePrinciples(rules, 'zh')
    expect(lines[0]).toContain('不新增依赖')
    expect(lines[1]).toContain('20')
    expect(lines[2]).toContain('接口文档')
  })
})
