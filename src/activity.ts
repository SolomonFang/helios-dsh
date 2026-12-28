import { z } from 'zod'
import { riskAssessmentSchema } from './domain.js'
import { usageSchema } from './usage.js'

// Read-only projection shared by the Host and the run center. Do not expose the
// complete snapshot, child output or Git journal to a timeline request.
const seq = z.number().int().positive().safe()
const at = z.string().datetime()
const stage = { at, stage: z.string(), attempt: z.number().int().positive() }
const preview = { clipped: z.boolean().optional(), revision: z.string().optional() }
const revisions = z.array(z.object({ repository: z.string(), revision: z.string() }))
const check = z.object({
  name: z.string(), status: z.enum(['passed', 'failed', 'warning', 'skipped']), repository: z.string().optional(),
  verification: z.object({ tool: z.string(), callId: z.string(), outputHash: z.string().optional() }).optional(),
})
const criterion = z.object({
  id: z.string(), status: z.string(), references: z.array(z.object({
    kind: z.string(), repository: z.string().optional(), reference: z.string().optional(),
  })),
})
const fact = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('execution'), ...stage, ...preview, startedAt: at, endedAt: at.optional(), status: z.enum(['completed', 'failed']),
    risk: riskAssessmentSchema.optional(),
    usage: usageSchema.optional(), agent: z.string().optional(),
    outcome: z.string().optional(), summary: z.string().optional(), error: z.string().optional(),
    outputHash: z.string().optional(), revisions, checks: z.array(check).optional(), criteria: z.array(criterion).optional(),
  }),
  z.object({
    kind: z.literal('decision'), ...stage, ...preview, action: z.enum(['approved', 'rejected', 'skipped']),
    riskAcknowledgements: z.array(z.string()).optional(),
    deferredCriteria: z.array(z.string()).optional(),
    scopeChanges: z.array(z.object({ path: z.string(), repository: z.string() })).optional(),
    outcome: z.string(), feedback: z.string().optional(), target: z.string(), approvalBasis: z.string().optional(), revisions,
  }),
  z.object({ kind: z.literal('baseline'), at, sourcePath: z.string(), requested: z.string(), branch: z.string(), head: z.string() }),
  z.object({ kind: z.literal('rebase'), at, repository: z.string(), fromHead: z.string(), toHead: z.string(), contentChanged: z.boolean(), requiresChecks: z.boolean() }),
  z.object({ kind: z.literal('accept_rebase'), at, repository: z.string(), head: z.string() }),
  z.object({ kind: z.literal('approval_requested'), ...stage, final: z.boolean() }),
  z.object({ kind: z.literal('approval_interrupted'), ...stage }),
  z.object({ kind: z.literal('delivery'), at, state: z.enum(['applied', 'discarded']), verified: z.boolean().optional(),
    appliedRisk: z.enum(['L1', 'L2', 'L3', 'L4']).optional(), revisions }),
])

const count = z.number().int().nonnegative()
const metrics = z.object({
  executionMs: count.nullable(), approvalWaitMs: count.nullable(), waitingSince: at.optional(),
  decisions: count, reworkRequests: count,
  firstAcceptance: z.enum(['approved', 'rejected', 'pending', 'interrupted', 'unknown']),
  usage: usageSchema.optional(),
  stages: z.array(z.object({ stage: z.string(), attempts: count, executionMs: count.nullable(),
    usage: usageSchema.optional(), agent: z.string().optional() })),
})

export const activityQuerySchema = z.object({ runId: z.string().uuid(), before: seq.optional() })
export const activityPageSchema = z.object({
  runId: z.string().uuid(), before: seq.optional(), metrics,
  entries: z.array(z.object({ seq, fact })).max(20),
})
export type ActivityQuery = z.infer<typeof activityQuerySchema>
export type ActivityPage = z.infer<typeof activityPageSchema>
export type ActivityEntry = ActivityPage['entries'][number]
export type ActivityMetrics = ActivityPage['metrics']
export type ActivityLoader = (runId: string, before?: number) => Promise<ActivityPage>
