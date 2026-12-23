import { z } from 'zod'
import { pilotQuerySchema, pilotRowSchema } from './pilot.js'

export const cohortCode = z.string().regex(/^B[0-9]{1,8}$/)
export const deletionImpactSchema = z.strictObject({
  runId: z.string().uuid(), sessionId: z.string().min(1), updatedAt: z.string().datetime(),
  codes: z.array(cohortCode), token: z.string().regex(/^[0-9a-f]{64}$/),
})
export type DeletionImpact = z.infer<typeof deletionImpactSchema>
const slot = z.number().int().min(1).max(500)
const revision = z.number().int().nonnegative().safe()
const seconds = z.number().int().min(0).max(31_536_000).nullable()
const usd = z.number().min(0).max(1_000_000).refine(n => Number(n.toFixed(6)) === n).nullable()
export const controlSchema = z.strictObject({
  outcome: z.enum(['open', 'notApplied', 'applied', 'verified']),
  first: z.enum(['unknown', 'none', 'approved', 'rejected', 'pending', 'interrupted']),
  quality: z.enum(['unknown', 'clean', 'affected']), seconds, modelUsd: usd, repairSeconds: seconds, repairUsd: usd,
}).refine(d => d.outcome !== 'verified' || (d.first !== 'none' && d.first !== 'unknown'), 'Verified delivery requires a recorded first submission')
  .refine(d => d.quality === 'unknown' || d.outcome === 'verified' || d.outcome === 'applied', 'Review requires application')
  .refine(d => d.quality === 'affected' || (d.repairSeconds === null && d.repairUsd === null), 'Only affected controls have repair fields')
export type ControlData = z.infer<typeof controlSchema>
export function emptyControl(): ControlData {
  return { outcome: 'open', first: 'unknown', quality: 'unknown', seconds: null, modelUsd: null, repairSeconds: null, repairUsd: null }
}

export const cohortQuerySchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('create'), code: cohortCode, ...pilotQuerySchema.shape }),
  z.strictObject({ action: z.literal('show'), code: cohortCode }),
  z.strictObject({ action: z.literal('record'), code: cohortCode, revision, slot, data: controlSchema.nullable() }),
])
const summary = z.object({ code: cohortCode, createdAt: z.string().datetime(), size: slot })
const report = summary.extend({
  revision, days: pilotQuerySchema.shape.days, asOf: z.string().datetime(), helios: pilotRowSchema,
  slots: z.array(z.object({ slot, runId: z.string().uuid().nullable(), missing: z.boolean(), data: controlSchema.nullable() })).min(1).max(500),
})
export const cohortResultSchema = z.object({ batches: z.array(summary), report: report.optional() })
export type CohortQuery = z.infer<typeof cohortQuerySchema>
export type CohortReport = z.infer<typeof report>
export type CohortResult = z.infer<typeof cohortResultSchema>
