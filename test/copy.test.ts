import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatDateTime, getActiveLocale, setActiveLocale, type HeliosTranslate } from '../src/client/copy.js'
import { en, type HeliosKey } from '../src/client/locales/index.js'

const t = ((key: HeliosKey) => en[key]) as HeliosTranslate
const previousLocale = getActiveLocale()
afterEach(() => {
  setActiveLocale(previousLocale)
  vi.restoreAllMocks()
})

describe('date formatting', () => {
  it('reuses a formatter per locale and keeps the invalid-locale fallback', () => {
    const constructor = vi.spyOn(Intl, 'DateTimeFormat')
    setActiveLocale('en-GB')
    constructor.mockClear()
    const first = formatDateTime(t, '2026-12-01T00:00:00.000Z')
    const second = formatDateTime(t, '2026-12-02T00:00:00.000Z')
    expect(first).not.toBe(second)
    expect(constructor).toHaveBeenCalledTimes(1)
    setActiveLocale('zh-CN')
    formatDateTime(t, '2026-12-01T00:00:00.000Z')
    expect(constructor).toHaveBeenCalledTimes(2)
    setActiveLocale('not-a-locale')
    constructor.mockImplementationOnce(function () { throw new RangeError('invalid locale') })
    expect(formatDateTime(t, '2026-12-01T00:00:00.000Z')).toBe('2026-12-01T00:00:00.000Z')
  })
})
