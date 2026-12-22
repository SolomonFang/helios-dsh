import type { BeforeStageHook } from '../intake/hooks.js'
import { watchRequirementPackage } from '../intake/run-intake.js'

/** Built-in pre-execution checks: PRD revision drift pauses stale runs before spawning child agents. */
export function defaultBeforeStageHooks(): BeforeStageHook[] {
  return [
    {
      name: 'prd-revision-watch',
      run: context => watchRequirementPackage(context.run, context.stageId, context.config.spec, context.language),
    },
  ]
}
