import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const clientRoot = join(process.cwd(), 'src', 'client')

function collect(directory: string, extension: RegExp): Array<{ path: string; text: string }> {
  const files: Array<{ path: string; text: string }> = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...collect(path, extension))
      continue
    }
    if (extension.test(entry.name)) files.push({ path, text: readFileSync(path, 'utf8') })
  }
  return files
}

describe('client CSS usage', () => {
  it('does not keep rules for classes the client never renders', () => {
    const css = collect(join(clientRoot, 'styles'), /\.ts$/)
    const code = [...collect(clientRoot, /\.tsx$/), ...collect(clientRoot, /\.ts$/)]
      .filter(file => !file.path.includes(`${join('client', 'styles')}`))
    const cssClasses = new Set(css.flatMap(file => [...file.text.matchAll(/\.(helios-[a-zA-Z0-9_-]+)/g)].map(match => match[1]!)))
    const used = new Set(code.flatMap(file => [...file.text.matchAll(/helios-[a-zA-Z0-9_-]+/g)].map(match => match[0])))
    expect([...cssClasses].filter(name => !used.has(name)).sort()).toEqual([])
  })
})
