#!/usr/bin/env node
/** Validate a generated plugin-market index with the official DSH format validator. */
import { readFileSync } from 'node:fs'
import { parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index'

const file = process.argv[2] ?? 'market/index.json'
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const indexUrl = process.env.MARKET_INDEX_URL ?? 'https://solomonfang.github.io/helios-dsh/index.json'
const index = parseMarketIndex(JSON.parse(readFileSync(file, 'utf8')), indexUrl)

for (const plugin of index.plugins) {
  if (plugin.name !== pkg.name) throw new Error(`index lists ${plugin.name}, package is ${pkg.name}`)
  const version = plugin.versions[0]
  if (!version || version.version !== pkg.version) {
    throw new Error(`index version ${version?.version ?? '(none)'} does not match package.json ${pkg.version}`)
  }
}
console.log(`valid ${file}: ${index.plugins.map(plugin => `${plugin.name}@${plugin.versions[0].version}`).join(', ')}`)
