import { z } from 'zod'

export const effortCategories = ['clarification', 'design', 'review', 'acceptance', 'rework', 'recovery', 'delivery'] as const
export type EffortCategory = typeof effortCategories[number]
const category = z.enum(effortCategories)
const runId = z.string().uuid()
const count = z.number().int().nonnegative().safe()
const id = count.positive()
export const maxEffortSeconds = 12 * 3600
const seconds = id.max(maxEffortSeconds)
const write = { runId, revision: count }
export const effortQuerySchema = z.discriminatedUnion('action', [
  z.strictObject({ runId, action: z.literal('show'), before: id.optional() }),
  z.strictObject({ ...write, action: z.literal('start'), category }),
  z.strictObject({ ...write, action: z.literal('stop') }),
  z.strictObject({ ...write, action: z.literal('cancel') }),
  z.strictObject({ ...write, action: z.literal('add'), category, seconds }),
  z.strictObject({ ...write, action: z.literal('edit'), id, category, seconds }),
  z.strictObject({ ...write, action: z.literal('remove'), id }),
  z.strictObject({ ...write, action: z.literal('confirm'), runVersion: count }),
])
export type EffortQuery = z.infer<typeof effortQuerySchema>

const byCategory = z.record(category, count)
export function emptyEffortCategories(): Record<EffortCategory, number> {
  return { clarification: 0, design: 0, review: 0, acceptance: 0, rework: 0, recovery: 0, delivery: 0 }
}
export const effortReportSchema = z.object({
  runId, revision: count, runVersion: count, totalSeconds: count, byCategory,
  confirmed: z.boolean(), canConfirm: z.boolean(),
  active: z.object({ runId, category, startedAt: z.string().datetime() }).optional(),
  entries: z.array(z.object({ id, category, seconds, at: z.string().datetime(), source: z.enum(['timer', 'manual', 'edit']) })).max(20),
  before: id.optional(),
})
export type EffortReport = z.infer<typeof effortReportSchema>

export const pilotEffortSchema = z.object({
  seconds: count, byCategory, confirmedSamples: count, recordedSamples: count, activeTimers: count,
  secondsPerVerifiedApply: z.number().nonnegative().nullable(),
})
export type PilotEffort = z.infer<typeof pilotEffortSchema>

export function emptyPilotEffort(): PilotEffort {
  return { seconds: 0, byCategory: emptyEffortCategories(), confirmedSamples: 0, recordedSamples: 0,
    activeTimers: 0, secondsPerVerifiedApply: null }
}
