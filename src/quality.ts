import { z } from 'zod'

export const causes = ['requirements', 'design', 'implementation', 'testing', 'integration', 'unknown'] as const
export type Cause = typeof causes[number]
const count = z.number().int().nonnegative().safe()
const runId = z.string().uuid()
const date = z.string().datetime()
const usd = z.number().min(0).max(1_000_000).refine(n => Number(n.toFixed(6)) === n)

export function defectCount(data: { byCause: Record<Cause, number> }) {
  return causes.reduce((n, cause) => n + data.byCause[cause], 0)
}

// A cumulative seven-day snapshot, not a delta. No free-form incident data.
export const qualityDataSchema = z.strictObject({
  byCause: z.record(z.enum(causes), count.max(999)),
  severe: count, repairSeconds: count.max(31_536_000).nullable(), repairUsd: usd.nullable(),
}).refine(data => data.severe <= defectCount(data), 'Severe defects exceed total defects')
export type QualityData = z.infer<typeof qualityDataSchema>
export function emptyQualityData(): QualityData {
  return { byCause: { requirements: 0, design: 0, implementation: 0, testing: 0, integration: 0, unknown: 0 },
    severe: 0, repairSeconds: null, repairUsd: null }
}

export const qualityQuerySchema = z.discriminatedUnion('action', [
  z.strictObject({ runId, action: z.literal('show') }),
  z.strictObject({ runId, action: z.literal('save'), revision: count, data: qualityDataSchema }),
  z.strictObject({ runId, action: z.literal('confirm'), revision: count }),
])
export type QualityQuery = z.infer<typeof qualityQuerySchema>
export const qualityReportSchema = z.object({
  runId, revision: count, status: z.enum(['unknown', 'observing', 'due', 'reviewed']),
  appliedAt: date.optional(), dueAt: date.optional(), updatedAt: date.optional(), data: qualityDataSchema,
})
export type QualityReport = z.infer<typeof qualityReportSchema>

export const reviewCursor = runId.optional()
export const dueReviewPageSchema = z.strictObject({
  items: z.array(z.strictObject({ runId, dueAt: date })).max(20), after: reviewCursor,
})
export type DueReviewPage = z.infer<typeof dueReviewPageSchema>

export const pilotQualitySchema = z.object({
  unknown: count, observing: count, due: count, reviewed: count,
  affected: count, severeSamples: count, lowRiskSevere: count, unratedSevere: count, cleanVerified: count,
  byCause: z.record(z.enum(causes), count), severe: count,
  repairSeconds: count, repairUsd: z.number().nonnegative(), missingSeconds: count, missingUsd: count,
  knownSeconds: count, knownUsd: count,
})
export type PilotQuality = z.infer<typeof pilotQualitySchema>
export function emptyPilotQuality(): PilotQuality {
  return { unknown: 0, observing: 0, due: 0, reviewed: 0, affected: 0, severeSamples: 0, lowRiskSevere: 0, unratedSevere: 0,
    cleanVerified: 0, byCause: emptyQualityData().byCause, severe: 0,
    repairSeconds: 0, repairUsd: 0, missingSeconds: 0, missingUsd: 0, knownSeconds: 0, knownUsd: 0 }
}
