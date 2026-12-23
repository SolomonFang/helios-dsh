import { z } from 'zod'
import { usageSchema } from './usage.js'
import { pilotEffortSchema } from './effort.js'
import { pilotQualitySchema } from './quality.js'

// Aggregate-only wire contract. No task, repository, requirement, session or
// evidence identifiers leave the Host in a pilot report.
const count = z.number().int().nonnegative().safe()
const days = z.number().int().min(1).max(365)
export const pilotQuerySchema = z.object({
  days,
  workspace: z.string().min(1).max(4096).regex(/\S/).optional(),
}).strict()

export const pilotRisks = ['L1', 'L2', 'L3', 'L4', 'unknown'] as const
export const pilotRowSchema = z.object({
  risk: z.enum(['all', ...pilotRisks]),
  samples: count, runs: count, standalone: count,
  meteredRuns: count.optional(),
  unfinishedRuns: count.optional(),
  usage: usageSchema.optional(),
  effort: pilotEffortSchema.optional(),
  quality: pilotQualitySchema.optional(),
  verifiedApplied: count, unratedApplied: count,
  applied: count, discarded: count, failed: count, cancelled: count, completed: count, open: count,
  firstApproved: count, firstRejected: count, firstPending: count, firstInterrupted: count,
  decisions: count, reworkRequests: count, medianApplyMs: z.number().nonnegative().nullable(), timed: count,
})
export const pilotReportSchema = z.object({
  days, from: z.string().datetime(), asOf: z.string().datetime(), total: pilotRowSchema, byRisk: z.array(pilotRowSchema).max(pilotRisks.length),
})

export type PilotQuery = z.infer<typeof pilotQuerySchema>
export type PilotRow = z.infer<typeof pilotRowSchema>
export type PilotReport = z.infer<typeof pilotReportSchema>

export function firstSubmissions(row: PilotRow) {
  return row.firstApproved + row.firstRejected + row.firstPending + row.firstInterrupted
}

export function pricedUsage(row: PilotRow) {
  const u = row.usage
  return u?.attempts && row.meteredRuns === row.runs && !u.unobserved && !u.missingExecutions
    && u.measured === u.attempts && u.priced === u.attempts ? u : null
}
