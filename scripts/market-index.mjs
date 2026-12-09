#!/usr/bin/env node
/**
 * Generate the DSH plugin-market index (format 1) from this package.
 *
 * Usage: node scripts/market-index.mjs [output]
 * Default output: market/index.json (icons are written beside it).
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const root = process.cwd()
const output = process.argv[2] ?? join(root, 'market', 'index.json')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const en = JSON.parse(readFileSync(join(root, 'locale', 'en.json'), 'utf8')).meta
const zh = JSON.parse(readFileSync(join(root, 'locale', 'zh.json'), 'utf8')).meta
const icon = readFileSync(join(root, 'icon.svg'))

/** Stable publish-time proxy: the commit that introduced this package version. */
function versionTimestamp() {
  try {
    const seconds = Number(execFileSync('git', ['log', '-1', '--format=%ct', '--', 'package.json'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim())
    if (Number.isFinite(seconds) && seconds > 0) return seconds
  } catch {
    // Not a Git checkout: fall back to generation time.
  }
  return Math.floor(Date.now() / 1000)
}

const iconName = `${pkg.name.replace(/^@/, '').replace('/', '-')}.svg`
const iconDir = join(dirname(output), 'icons')
mkdirSync(iconDir, { recursive: true })
writeFileSync(join(iconDir, iconName), icon)

const index = {
  format: 1,
  title: { en: "SolomonFang's DSH plugins", zh: 'SolomonFang 的 DSH 插件' },
  description: {
    en: 'Multi-agent delivery workflows and related extensions for DeepSeek Harness.',
    zh: '面向 DeepSeek Harness 的多 Agent 交付流程与相关扩展。',
  },
  plugins: [
    {
      name: pkg.name,
      title: { en: en.title, zh: zh.title },
      description: { en: en.description, zh: zh.description },
      icon: `icons/${iconName}`,
      author: typeof pkg.author === 'string' ? pkg.author : 'SolomonFang',
      homepage: pkg.homepage,
      repository: { url: pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, '') },
      versions: [
        {
          version: pkg.version,
          // Unix seconds; discover sorts by this value.
          publishTimestamp: versionTimestamp(),
          source: { type: 'npm' },
          engines: { dsh: pkg.engines.dsh },
        },
      ],
    },
  ],
}

mkdirSync(dirname(output), { recursive: true })
writeFileSync(output, JSON.stringify(index, null, 2) + '\n')
console.log(`wrote ${output} (${pkg.name}@${pkg.version}, dsh ${pkg.engines.dsh})`)
