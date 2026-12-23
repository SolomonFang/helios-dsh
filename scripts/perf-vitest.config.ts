import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['scripts/perf-check.test.ts'],
    environment: 'node',
    testTimeout: 120000,
    reporters: ['default'],
  },
})
