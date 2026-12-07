import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIST = new URL('../dist/', import.meta.url)

function hostBundles(): string[] {
  if (!existsSync(DIST)) throw new Error('dist/ is missing; run `pnpm build` before `pnpm test`.')
  return readdirSync(DIST)
    .filter(file => file.endsWith('.mjs'))
    .map(file => join(DIST.pathname, file))
}

describe('host bundle', () => {
  it('inlines every @deepseek-ai package so a packed install resolves without peers', () => {
    for (const file of hostBundles()) {
      const source = readFileSync(file, 'utf8')
      const specifiers = [...source.matchAll(/from "([^"]+)"/g)].map(match => match[1] ?? '')
      expect(specifiers.filter(spec => spec.startsWith('@deepseek-ai/')), `${file} still imports a DSH package`).toEqual([])
    }
  })

  it('never bundles the Host session module', () => {
    // `appendPluginRecord` reaches Session's private `#appendRecord`; a bundled
    // copy cannot serve a Session created by the Host's class copy.
    for (const file of hostBundles()) {
      // `commitPluginRecord` only exists inside a bundled dsh-session; the
      // runtime require of the Host copy is intentional and stays external.
      expect(readFileSync(file, 'utf8').includes('commitPluginRecord'), `${file} bundles dsh-session`).toBe(false)
    }
  })

  it('only imports Node builtins and declared runtime dependencies', () => {
    const allowed = new Set(['zod', 'js-yaml'])
    for (const file of hostBundles()) {
      const source = readFileSync(file, 'utf8')
      const specifiers = [...source.matchAll(/from "([^"]+)"/g)].map(match => match[1] ?? '')
      const external = specifiers.filter(spec => !spec.startsWith('node:') && !spec.startsWith('./') && !allowed.has(spec))
      expect(external, file).toEqual([])
    }
  })
})
