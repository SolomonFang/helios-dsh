import type { BeforeStageHook } from '../intake/hooks.js'
import { watchRequirementPackage } from '../intake/run-intake.js'
import { runEnvironmentPreflight } from './environment-preflight.js'

/**
 * Built-in pre-execution checks: environment readiness pauses development or
 * testing before a child spawns, and PRD revision drift pauses stale runs.
 */
export function defaultBeforeStageHooks(): BeforeStageHook[] {
  return [
    {
      name: 'environment-preflight',
      run: context => runEnvironmentPreflight(context),
    },
    {
      name: 'prd-revision-watch',
      run: context => watchRequirementPackage(context.run, context.stageId, context.config.spec, context.language),
    },
  ]
}
