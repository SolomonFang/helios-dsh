import { describe, expect, it } from 'vitest'
import { invalidRepositoryRoots, sameSettingsDraftBaseline, settingsDraftKey, settingsDraftScope } from '../src/client/settings-logic.js'

describe('repository root validation', () => {
  it('accepts empty values and supported absolute path forms', () => {
    expect(invalidRepositoryRoots('')).toEqual([])
    expect(invalidRepositoryRoots('/Users/you/code\n~/work/projects\nC:\\code\nD:/work\n\\\\server\\share')).toEqual([])
  })

  it('rejects relative, bare-home and drive-relative paths before saving', () => {
    expect(invalidRepositoryRoots('./project\n../project\n~\nC:project')).toEqual(['./project', '../project', '~', 'C:project'])
  })

  it('trims entries and reports each invalid path once', () => {
    expect(invalidRepositoryRoots(' project \n\n/project\nproject')).toEqual(['project'])
  })
})

describe('settings drafts', () => {
  it('uses separate storage keys for different page scopes', () => {
    const first = settingsDraftScope({ pathname: '/profile-a', search: '?workspace=one' })
    const second = settingsDraftScope({ pathname: '/profile-b', search: '?workspace=one' })
    expect(settingsDraftKey(first)).not.toBe(settingsDraftKey(second))
  })

  it('restores a draft only when its configuration baseline still matches', () => {
    const baseline = { prompts: { design: 'original', review: '' }, repositoryRoots: '/repo' }
    expect(sameSettingsDraftBaseline(baseline, { prompts: { design: 'original' }, repositoryRoots: '/repo' })).toBe(true)
    expect(sameSettingsDraftBaseline(baseline, { prompts: { design: 'changed', review: '' }, repositoryRoots: '/repo' })).toBe(false)
    expect(sameSettingsDraftBaseline(baseline, { prompts: { design: 'original', review: '' }, repositoryRoots: '/other' })).toBe(false)
  })
})
