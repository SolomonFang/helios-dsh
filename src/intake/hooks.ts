import type { HeliosLanguage } from '../language.js'
import type { ExternalContext, ResolvedConfig, RunIdentity, RunSnapshot, SpecBundle } from '../domain.js'
import type { RequirementIdentityInput } from '../identity.js'

/**
 * Inputs and accumulated outputs of startup intake hooks. Hooks run in order and
 * pass handoff data through this object (for example `cardText` from identity to
 * the requirement package, or `identity` to external-fact lookup).
 */
export interface IntakeHookContext {
  task: string
  baseBranch: string
  workspace: string
  config: ResolvedConfig
  language: HeliosLanguage
  intake: RequirementIdentityInput | undefined
  identity?: RunIdentity
  cardText?: string
  spec?: SpecBundle
  /** Unreadable-package reason deferred to post-pipeline policy handling. */
  specError?: string
  externalContext?: ExternalContext
}

/** A host-side startup input provider. Throwing rejects the run before it is created. */
export interface IntakeHook {
  readonly name: string
  run(context: IntakeHookContext): void | Promise<void>
}

export async function runIntakeHooks(hooks: readonly IntakeHook[], context: IntakeHookContext): Promise<void> {
  for (const hook of hooks) {
    await hook.run(context)
  }
}

/** Everything a pre-execution stage check needs. */
export interface BeforeStageHookContext {
  run: RunSnapshot
  stageId: string
  config: ResolvedConfig
  language: HeliosLanguage
}

/** A deterministic host check run before a stage spawns child agents; throwing rejects the attempt. */
export interface BeforeStageHook {
  readonly name: string
  run(context: BeforeStageHookContext): void | Promise<void>
}

export async function runBeforeStageHooks(hooks: readonly BeforeStageHook[], context: BeforeStageHookContext): Promise<void> {
  for (const hook of hooks) {
    await hook.run(context)
  }
}
