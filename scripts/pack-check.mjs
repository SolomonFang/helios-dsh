#!/usr/bin/env node
/**
 * Assert that the published tarball is self-contained, does not ship source
 * maps and exposes compilable Client types. Run after `pnpm build`;
 * `--ignore-scripts` keeps `prepare` from rebuilding the current dist.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const directory = mkdtempSync(join(tmpdir(), 'helios-pack-check-'))
try {
  const output = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', directory], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const result = JSON.parse(output)[0]
  const files = result.files.map(file => file.path)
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

  const packageDirectory = join(directory, 'package')
  mkdirSync(packageDirectory)
  execFileSync('tar', ['-xzf', join(directory, result.filename), '-C', packageDirectory, '--strip-components=1'], { stdio: 'inherit' })
  mkdirSync(join(directory, 'types'))
  writeFileSync(join(directory, 'consumer.ts'), [
    "import type { HeliosRunCard, HeliosSettings, RecentRepository } from 'helios-dsh/client'",
    'export type CardProps = Parameters<typeof HeliosRunCard>[0]',
    'export type SettingsProps = Parameters<typeof HeliosSettings>[0]',
    "export const repository: RecentRepository = { name: 'demo', path: '/repo', primary: false }",
    '',
  ].join('\n'))
  writeFileSync(join(directory, 'types', 'host.d.ts'), [
    "declare module '@deepseek-ai/cordis' { export type Context = unknown }",
    "declare module 'react' { export type ReactElement = unknown }",
    "declare module '@deepseek-ai/dsh-client-ui-chat/client' {",
    '  export interface ChatNodeDataMap {}',
    '  export type ChatNodeViewProps<K extends keyof ChatNodeDataMap> = { data: ChatNodeDataMap[K] }',
    '}',
    "declare module '@deepseek-ai/dsh-client-ui-conversation/client' { export type ConversationNodeDefinition<T> = { kind: string } }",
    "declare module '@deepseek-ai/dsh-client-ui-settings/client' { export type ConfigForm<T> = unknown }",
    "declare module '@deepseek-ai/dsh-client-ui-slots/client' { export type RenderFactorySlot = (...args: unknown[]) => unknown }",
    '',
  ].join('\n'))
  writeFileSync(join(directory, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true,
      exactOptionalPropertyTypes: true, skipLibCheck: false, noEmit: true,
      paths: { 'helios-dsh/client': [`${packageDirectory}/src/client/public.d.ts`] },
    },
    files: [join(directory, 'consumer.ts'), join(directory, 'types', 'host.d.ts')],
  }, null, 2))
  const require = createRequire(import.meta.url)
  execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', join(directory, 'tsconfig.json')], {
    cwd: directory,
    stdio: 'inherit',
  })
  console.log(`valid package: ${files.length} files, no source maps, public Client types compile`)
} finally {
  rmSync(directory, { recursive: true, force: true })
}
