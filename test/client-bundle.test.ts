import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const SEED_WORDS = new Set(['react', 'react-dom', 'react/jsx-runtime', 'zod'])
const CLIENT_BUNDLE = new URL('../dist/client.js', import.meta.url)

describe('client bundle', () => {
  it('is built and only requires browser platform seed words', () => {
    if (!existsSync(CLIENT_BUNDLE)) throw new Error('dist/client.js is missing; run `pnpm build` before `pnpm test`.')
    const source = readFileSync(CLIENT_BUNDLE, 'utf8')
    const requires = [...source.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1] ?? '')
    const external = [...new Set(requires.filter(spec => !SEED_WORDS.has(spec)))]
    // Requiring a Host package fails at runtime with "missed the module table"
    // and silently removes every Helios slot from the page.
    expect(external).toEqual([])
  })

  it('registers the client through the ModuleLoader factory contract', () => {
    const source = readFileSync(CLIENT_BUNDLE, 'utf8')
    const code = source.replace(/^\/\/# sourceMappingURL=.*$/m, '').trimEnd()
    expect(code.startsWith('window.__ModuleLoader__.load({')).toBe(true)
    expect(code).toContain('id: `helios-dsh`')
    expect(code).toContain('factory: (require) => {')
    expect(code.endsWith('});')).toBe(true)
  })
})
