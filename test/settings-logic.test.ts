import { describe, expect, it } from 'vitest'
import { invalidRepositoryRoots } from '../src/client/settings-logic.js'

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
