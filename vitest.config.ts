import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    environment: 'node',
    testTimeout: 20000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/client/public.d.ts', 'src/client/styles/**'],
      reporter: ['text', 'json-summary'],
      reportsDirectory: '.tmp/coverage',
      reportOnFailure: true,
      thresholds: {
        '**/src/*.ts': { statements: 84, branches: 73, functions: 87, lines: 88 },
        '**/src/tools.ts': { statements: 81, branches: 50, functions: 84, lines: 82 },
        '**/src/runner.ts': { statements: 73, branches: 66, functions: 71, lines: 77 },
        '**/src/approval.ts': { statements: 85, branches: 68, functions: 100, lines: 91 },
        '**/src/stage-gates.ts': { statements: 75, branches: 58, functions: 100, lines: 81 },
        '**/src/workflow-helpers.ts': { statements: 90, branches: 84, functions: 90, lines: 100 },
        '**/src/integration.ts': { statements: 84, branches: 70, functions: 87, lines: 86 },
        '**/src/isolation.ts': { statements: 80, branches: 67, functions: 90, lines: 84 },
        '**/src/run-store.ts': { statements: 85, branches: 77, functions: 94, lines: 89 },
        '**/src/run-projection.ts': { statements: 99, branches: 89, functions: 100, lines: 100 },
        '**/src/target-preparation.ts': { statements: 90, branches: 87, functions: 86, lines: 93 },
        '**/src/client/**': { statements: 59, branches: 49, functions: 51, lines: 63 },
      },
    },
  },
})
