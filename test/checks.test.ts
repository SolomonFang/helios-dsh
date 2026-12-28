import { describe, expect, it } from 'vitest'
import {
  coverageMismatchProblem,
  crossCheckCoverage,
  findProtectedChanges,
  protectedChangeFindings,
  reviewChangeSetProblem,
} from '../src/checks.js'
import { changeListSchema, coverageSchema, repositoryChangeSetSchema, stageOutputSchema } from '../src/domain.js'
import { globToRegExp, matchesAny } from '../src/glob.js'

describe('glob matching', () => {
  it('matches basenames and nested paths', () => {
    expect(globToRegExp('**/*.tsx').test('a.tsx')).toBe(true)
    expect(globToRegExp('**/*.tsx').test('src/pages/a.tsx')).toBe(true)
    expect(globToRegExp('**/*.tsx').test('src/a.ts')).toBe(false)
    expect(globToRegExp('**/locales/**').test('locales/zh.json')).toBe(true)
    expect(globToRegExp('**/locales/**').test('src/locales/zh.json')).toBe(true)
    expect(globToRegExp('**/locales/**').test('src/i18n/zh.json')).toBe(false)
  })

  it('supports single-character wildcards and escaping', () => {
    expect(globToRegExp('a?.ts').test('ab.ts')).toBe(true)
    expect(globToRegExp('a?.ts').test('abc.ts')).toBe(false)
    expect(globToRegExp('a+b.ts').test('a+b.ts')).toBe(true)
    expect(matchesAny('src/app.yml', ['**/*.yml'])).toBe(true)
  })
})

describe('coverage cross-check', () => {
  const coverage = coverageSchema.parse({
    cells: [
      { end: 'frontend', decision: 'change', reason: '页面改造' },
      { end: 'service', decision: 'change', reason: '接口改造' },
      { end: 'config', decision: 'no-change', reason: '复用现有配置' },
      { end: 'custom', decision: 'change', reason: '未知端' },
    ],
  })

  it('accepts matching files and reports contradictions', () => {
    const findings = crossCheckCoverage(coverage, ['src/pages/a.tsx', 'src/app.yml'], {}, 'zh')
    expect(findings).toHaveLength(2)
    expect(findings.some(finding => finding.message.includes('service'))).toBe(true)
    expect(findings.some(finding => finding.message.includes('config'))).toBe(true)
    const missing = findings.find(finding => finding.message.includes('service'))
    expect(missing?.file).toBe('coverage.cells.service')
    expect(missing?.code).toContain('"end": "service"')
    const unexpected = findings.find(finding => finding.message.includes('config'))
    expect(unexpected?.file).toBe('src/app.yml')
    expect(unexpected?.code).toContain('"end": "config"')
  })

  it('stays quiet when every claim matches the diff', () => {
    const findings = crossCheckCoverage(coverage, ['src/pages/a.tsx', 'src/service/Order.java'], {}, 'zh')
    expect(findings.some(finding => finding.message.includes('frontend'))).toBe(false)
    expect(findings.some(finding => finding.message.includes('service'))).toBe(false)
  })

  it('matches changed files within the same repository only', () => {
    const multiRepository = coverageSchema.parse({ cells: [
      { end: 'frontend', decision: 'change', reason: 'A 需要修改', repository: '/repo/a' },
      { end: 'frontend', decision: 'no-change', reason: 'B 明确不改', repository: '/repo/b' },
    ] })
    const findings = crossCheckCoverage(multiRepository, [{ path: 'src/pages/only-b.tsx', repository: '/repo/b' }])
    expect(findings).toHaveLength(2)
    expect(findings.some(finding => finding.message.includes('需要改动'))).toBe(true)
    expect(findings.some(finding => finding.message.includes('不改动'))).toBe(true)
  })

  it('skips unknown ends and accepts pattern overrides', () => {
    const findings = crossCheckCoverage(coverage, ['src/pages/a.tsx', 'src/service/Order.java'], { config: ['src/app.yml'] }, 'zh')
    expect(findings.some(finding => finding.message.includes('custom'))).toBe(false)
    expect(findings.some(finding => finding.message.includes('config'))).toBe(false)
  })

  it('can turn mismatches into a blocking review failure', () => {
    const findings = crossCheckCoverage(coverage, ['src/pages/a.tsx', 'src/app.yml'], {}, 'zh')
    expect(coverageMismatchProblem(findings, 'warn')).toBeUndefined()
    expect(coverageMismatchProblem([], 'block')).toBeUndefined()
    expect(coverageMismatchProblem(findings, 'block')).toMatch(/onMismatch=block.*service/)
  })

  it('bounds long changed paths to the persisted finding schema', () => {
    const directory = 'a/'.repeat(350)
    const findings = crossCheckCoverage(coverage, ['src/pages/a.tsx', `${directory}a.yml`, `${directory}b.yml`, `${directory}c.yml`], {}, 'zh')
    const unexpected = findings.find(finding => finding.message.includes('config'))
    expect(unexpected?.file).toBe('coverage.cells.config')
    expect(unexpected?.message.length).toBeLessThanOrEqual(2000)
    expect(() => stageOutputSchema.parse({ outcome: 'completed', summary: 'review', artifact: '# review', findings })).not.toThrow()
  })
})

describe('review change-set availability', () => {
  const changes = () => changeListSchema.parse({ capturedAt: '2026-12-01T00:00:00.000Z', sets: [] })

  it('fails closed when the diff is missing, unreadable, or truncated', () => {
    expect(reviewChangeSetProblem(undefined)).toMatch(/尚未采集/)
    expect(reviewChangeSetProblem({ ...changes(), truncated: true })).toMatch(/截断/)
    const unreadable = changes()
    unreadable.sets = [repositoryChangeSetSchema.parse({ sourcePath: '/repo', path: '/repo', isolated: false, base: 'HEAD', error: 'git failed' })]
    expect(reviewChangeSetProblem(unreadable)).toMatch(/git failed/)
  })

  it('fails closed when sensitive file content was withheld from review', () => {
    const withheld = changes()
    withheld.sets = [repositoryChangeSetSchema.parse({
      sourcePath: '/repo',
      path: '/repo',
      isolated: false,
      base: 'HEAD',
      files: [{ path: '.env', changeType: 'modified', diffPreview: { reason: 'sensitive' } }],
    })]
    expect(reviewChangeSetProblem(withheld)).toMatch(/敏感文件/)
    expect(reviewChangeSetProblem(withheld, 'en')).toMatch(/Sensitive files/)
  })

  it('accepts a complete readable change set', () => {
    expect(reviewChangeSetProblem(changes())).toBeUndefined()
  })
})

describe('protected infrastructure changes', () => {
  const changes = changeListSchema.parse({
    capturedAt: '2026-12-01T00:00:00.000Z',
    sets: [{
      sourcePath: '/repo', path: '/repo', isolated: true, base: 'base', head: 'head',
      files: [
        { path: 'test-setup.js', changeType: 'modified' },
        { path: 'package.json', changeType: 'modified' },
        { path: 'src/service.js', changeType: 'modified' },
      ],
    }],
  })

  it('finds shared test, build and CI files without flagging ordinary product files', () => {
    expect(findProtectedChanges(changes)).toEqual([
      { path: 'test-setup.js', repository: '/repo' },
      { path: 'package.json', repository: '/repo' },
    ])
    expect(findProtectedChanges(changes, ['src/service.js'])).toContainEqual({ path: 'src/service.js', repository: '/repo' })
    const findings = protectedChangeFindings(changes, [])
    expect(findings).toHaveLength(1)
    expect(findings[0]?.message).toContain('test-setup.js')
    expect(findings[0]?.message).toContain('package.json')
    expect(findings[0]?.message).not.toContain('src/service.js')
  })
})
