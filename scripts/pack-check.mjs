#!/usr/bin/env node
/**
 * Assert that the published tarball is self-contained and does not ship source
 * maps. Run after `pnpm build`; `--ignore-scripts` keeps `prepare` from
 * rebuilding while the check inspects the current dist.
 */
import { execFileSync } from 'node:child_process'

const output = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
})
const files = JSON.parse(output)[0].files.map(file => file.path)
const required = [
  'dist/index.mjs',
  'dist/index.d.mts',
  'dist/client.js',
  'dist/remote.mjs',
  'dist/typert.mjs',
  'cordis.patch.yml',
  'helios.example.yml',
  'locale/en.json',
  'locale/zh.json',
  'src/client/public.d.ts',
  'icon.svg',
  'docs/pilot.md',
  'README.en.md',
]
const missing = required.filter(path => !files.includes(path))
if (missing.length) throw new Error(`npm package is missing required files:\n- ${missing.join('\n- ')}`)
const maps = files.filter(path => path.endsWith('.map'))
if (maps.length) throw new Error(`npm package must not ship source maps:\n- ${maps.join('\n- ')}`)
console.log(`valid package: ${files.length} files, no source maps`)
