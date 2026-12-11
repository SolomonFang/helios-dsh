import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadResolvedConfig } from '../src/config.js'
import { buildDeliverySummary } from '../src/format.js'
import { detectLanguage } from '../src/i18n.js'
import { makeRun } from './helpers.js'

const tempDirs: string[] = []

function tempProfile(patch: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'helios-i18n-'))
  tempDirs.push(dir)
  writeFileSync(join(dir, 'cordis.patch.yml'), patch)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('detectLanguage', () => {
  it('honors an explicit setting', () => {
    expect(detectLanguage('zh')).toBe('zh')
    expect(detectLanguage('en')).toBe('en')
  })

  it('follows the stored DSH locale preference', () => {
    expect(detectLanguage('auto', tempProfile('- id: locale\n  config:\n    preference: en\n'))).toBe('en')
    expect(detectLanguage('auto', tempProfile('- id: locale\n  config:\n    preference: zh-CN\n'))).toBe('zh')
  })

  it('tolerates !!js expressions and falls back to Chinese', () => {
    const dir = tempProfile('- id: locale\n  config:\n    preference: fr\n- id: disabled\n  disabled: !!js process.platform === "win32"\n')
    expect(detectLanguage('auto', dir)).toBe('en')
    expect(detectLanguage('auto', tempProfile('- id: header\n  config:\n    value: 1\n'))).toBe('zh')
  })
})

describe('host language copy', () => {
  it('resolves English built-in agent instructions without changing the Chinese default', () => {
    const zh = loadResolvedConfig(process.cwd())
    const en = loadResolvedConfig(process.cwd(), undefined, 'en')
    expect(zh.agents.requirements?.description).toContain('需求分析')
    expect(en.agents.requirements?.description).toContain('Requirements analysis')
    expect(en.agents.review?.instructions).toContain('helios_git_diff')
  })

  it('renders the delivery summary in the requested language', () => {
    const run = makeRun({ status: 'completed', currentStage: 'testing' })
    const en = buildDeliverySummary(run, 'en')
    const zh = buildDeliverySummary(run, 'zh')
    expect(en).toContain('# Helios run result summary')
    expect(en).toContain('- Task:')
    expect(en).toContain('Acceptance gaps: testing was not recorded, final human acceptance was not recorded')
    expect(en).not.toContain('最终交付摘要')
    expect(zh).toContain('# Helios 运行结果摘要')
    expect(zh).toContain('验收缺口：未执行测试、未最终人工验收')
  })
})
