import { z } from 'zod'
import type { RunSnapshot } from './domain.js'

export const stageKinds = ['requirements', 'design', 'development', 'review', 'testing'] as const
export const stageKindSchema = z.enum(stageKinds)
export type StageKind = z.infer<typeof stageKindSchema>

const legacyPresets: Record<StageKind, string> = {
  requirements: 'helios-requirements',
  design: 'helios-design',
  development: 'helios-development',
  review: 'helios-review',
  testing: 'helios-testing',
}

function matchKind(stageId: string, preset: string | undefined, kind: StageKind | undefined, expected: StageKind): boolean {
  if (kind !== undefined) return kind === expected
  return stageId === expected || preset === legacyPresets[expected]
}

/** Declared `kind` wins; without it, stage id or agent preset keeps legacy behavior. */
export function stageKindOf(stageId: string, preset?: string, kind?: StageKind): StageKind | undefined {
  return kind ?? stageKinds.find(candidate => matchKind(stageId, preset, undefined, candidate))
}

export function runStageKind(run: Pick<RunSnapshot, 'workflow' | 'agents'>, stageId: string): StageKind | undefined {
  const definition = run.workflow.stages[stageId]
  if (!definition) return undefined
  return stageKindOf(stageId, run.agents[definition.agent]?.preset, definition.kind)
}

/** Resolve a transition through disabled stages without looping on a bad graph. */
export function nextEnabled(run: RunSnapshot, target: string): string {
  const seen = new Set<string>()
  while (!target.startsWith('@') && !seen.has(target)) {
    const stage = run.workflow.stages[target]
    if (!stage || stage.enabled) break
    seen.add(target)
    target = stage.skipTo ?? '@pause'
  }
  return target
}

export function isRequirementsStage(stageId: string, preset?: string, kind?: StageKind): boolean {
  return matchKind(stageId, preset, kind, 'requirements')
}

export function isDesignStage(stageId: string, preset?: string, kind?: StageKind): boolean {
  return matchKind(stageId, preset, kind, 'design')
}

export function isDevelopmentStage(stageId: string, preset?: string, kind?: StageKind): boolean {
  return matchKind(stageId, preset, kind, 'development')
}

export function isReviewStage(stageId: string, preset?: string, kind?: StageKind): boolean {
  return matchKind(stageId, preset, kind, 'review')
}

export function isTestingStage(stageId: string, preset?: string, kind?: StageKind): boolean {
  return matchKind(stageId, preset, kind, 'testing')
}

/** Stages that verify a delivery and must revalidate when the code version moves. */
export function isDeliveryCheckStage(stageId: string, preset?: string, kind?: StageKind): boolean {
  return isReviewStage(stageId, preset, kind) || isTestingStage(stageId, preset, kind)
}
