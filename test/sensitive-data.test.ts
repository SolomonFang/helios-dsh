import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const roots = ['src', 'test', 'docs', 'locale', 'README.en.md', 'readme.md', 'helios.example.yml']
const extensions = new Set(['.ts', '.tsx', '.md', '.json', '.yml', '.yaml'])
const self = 'test/sensitive-data.test.ts'
const forbidden = [
  /er-210985/i,
  /er-210857/i,
  /er-210907/i,
  /er-210908/i,
  /er-212158/i,
  /er-212281/i,
  /270115/,
  /270116/,
  /丁浩/,
  /马永康/,
  /李娜娜/,
  /huilianyi/i,
  /blxv28dmue/i,
  /api\/receipt\/deduction\/description\/v2/i,
]

function files(path: string): string[] {
  if (statSync(path).isFile()) return extensions.has(path.slice(path.lastIndexOf('.'))) ? [path] : []
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    const child = join(path, entry.name)
    return entry.isDirectory() ? files(child) : extensions.has(child.slice(child.lastIndexOf('.'))) ? [child] : []
  })
}

describe('sensitive fixture hygiene', () => {
  it('keeps known internal identifiers and personal data out of source, tests and documentation', () => {
    const violations = roots.flatMap(root => files(root))
      .filter(path => relative(process.cwd(), path).replaceAll('\\', '/') !== self)
      .flatMap(path => forbidden.filter(pattern => pattern.test(readFileSync(path, 'utf8'))).map(pattern => `${path}: ${pattern}`))
    expect(violations).toEqual([])
  })
})
