import { defineConfig } from 'tsdown'

export default defineConfig([
  {
    entry: { index: 'src/index.ts', remote: 'src/remote.ts', typert: 'src/typert.ts' },
    format: ['esm'],
    dts: true,
    platform: 'node',
    target: 'node22',
    outDir: 'dist',
    deps: {
      // DSH packages are bundled: a Profile does not install the plugin's peers,
      // so leaving them external makes every packed install fail at import time.
      neverBundle: ['zod', 'js-yaml'],
      alwaysBundle: [/^@deepseek-ai\//],
    },
    sourcemap: true,
    clean: true,
  },
  {
    entry: { client: 'src/client/index.ts' },
    format: ['cjs'],
    dts: false,
    platform: 'browser',
    target: 'es2020',
    outDir: 'dist',
    sourcemap: true,
    clean: false,
    deps: {
      // Only platform seed words may stay external: the browser module table
      // provides react/zod, while DSH Host packages are not client modules.
      neverBundle: ['react', 'react-dom', 'react/jsx-runtime'],
      // remote-info is a pure helper with no runtime imports; inline it instead
      // of requiring a package that has no client module row.
      alwaysBundle: [/^@deepseek-ai\/dsh-typert-protocol/],
    },
    outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
    outputOptions: {
      banner: 'window.__ModuleLoader__.load({id:`helios-dsh`,factory:require=>{var module={exports:{}};var exports=module.exports;',
      footer: 'return module.exports}});',
    },
  },
])
