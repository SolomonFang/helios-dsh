import { describe, expect, it } from 'vitest'
import { dictionaries, en, zh } from '../src/client/locales/index.js'

describe('client dictionaries', () => {
  it('ship the same keys in English and Chinese', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  })

  it('have no empty translations', () => {
    for (const [key, value] of Object.entries(dictionaries.en)) expect(value.trim(), key).not.toBe('')
    for (const [key, value] of Object.entries(dictionaries.zh)) expect(value.trim(), key).not.toBe('')
  })

  it('keep placeholders consistent across languages', () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      expect(placeholders(zh[key]), key).toEqual(placeholders(en[key]))
    }
  })
})
