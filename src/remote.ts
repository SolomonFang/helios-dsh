import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'
import { integrationStatusSchema, runSnapshotSchema } from './domain.js'
import { recentRepositorySchema } from './project-schema.js'
import { stageKindSchema } from './stage-kind.js'
import { activityPageSchema, activityQuerySchema } from './activity.js'
import { pilotQuerySchema, pilotReportSchema } from './pilot.js'
import { effortQuerySchema, effortReportSchema } from './effort.js'
import { dueReviewPageSchema, qualityQuerySchema, qualityReportSchema, reviewCursor } from './quality.js'
import { cohortQuerySchema, cohortResultSchema, deletionImpactSchema } from './cohort.js'
import { workspaceBranchesSchema } from './start-check-schema.js'

const runStatuses = ['queued', 'running', 'waiting_approval', 'paused', 'completed', 'cancelled', 'failed'] as const
const deliveryStates = ['pending', 'applied', 'discarded'] as const
const attentionKinds = ['approval', 'apply', 'verify', 'recover', 'retry', 'clarification', 'baseline', 'paused'] as const

const agentId = () => z.string()
const deliveryMode = () => z.enum(['fast', 'standard', 'strict'])
const userRole = () => z.enum(['frontend', 'backend', 'fullstack'])
const sessionStartOptionsState = () => z.object({
  role: userRole().nullable(),
  baseBranch: z.string().nullable(),
  defaultRole: userRole().nullable(),
})
const sessionStartOptionsPatchShape = {
  role: userRole().nullable().optional(),
  baseBranch: z.string().max(200).nullable().optional(),
}
const sessionStartOptionsPatch = () => z.object(sessionStartOptionsPatchShape)
const strictSessionStartOptionsPatch = () => z.strictObject(sessionStartOptionsPatchShape)
const workspaceBranchesState = () => workspaceBranchesSchema
const queryShape = {
  status: z.enum(runStatuses).optional(),
  workspace: z.string().optional(),
  repository: z.string().optional(),
  mode: z.enum(['fast', 'standard', 'strict']).optional(),
  requirementId: z.string().optional(),
  iterationId: z.string().optional(),
  search: z.string().optional(),
  attention: z.boolean().optional(),
}
const query = () => z.object(queryShape).optional()
const strictQuery = () => z.strictObject(queryShape).optional()
const runId = () => z.string()
const runCenterItem = () => z.object({
  id: z.string(),
  sessionId: z.string(),
  task: z.string(),
  title: z.string().max(300).optional(),
  status: z.enum(runStatuses),
  currentStage: z.string(),
  currentStageKind: stageKindSchema.nullable(),
  workflowId: z.string(),
  mode: z.enum(['fast', 'standard', 'strict']),
  workspace: z.string(),
  repositories: z.array(z.string()),
  requirementId: z.string().optional(),
  iterationId: z.string().optional(),
  platform: z.string().optional(),
  deliveryState: z.enum(deliveryStates).optional(),
  integrationStatus: integrationStatusSchema.optional(),
  attentionKind: z.enum(attentionKinds).optional(),
  attentionSince: z.string().datetime().optional(),
  writeVersion: z.number().int().nonnegative().safe().optional(),
  riskLevel: z.enum(['L1', 'L2', 'L3', 'L4']).optional(),
  summary: z.string().optional(),
  error: z.string().optional(),
  updatedAt: z.string(),
  createdAt: z.string(),
})
const runItems = () => z.array(runCenterItem())
const runCenterPage = () => z.object({
  runs: runItems(), total: count(), truncated: z.boolean(),
  workspaces: z.array(z.string()), repositories: z.array(z.string()),
})
const run = () => runSnapshotSchema
const count = () => z.number()
const fileDiffQuery = () => z.object({ runId: z.string().uuid(), sourcePath: z.string().max(4096), path: z.string().max(1000) })
const strictFileDiffQuery = () => z.strictObject({ runId: z.string().uuid(), sourcePath: z.string().max(4096), path: z.string().max(1000) })
const repositoryDiscoveryQuery = () => z.object({ root: z.string().min(1).max(4096) })
const strictRepositoryDiscoveryQuery = () => z.strictObject({ root: z.string().min(1).max(4096) })
const recentRepositoryDiscovery = () => z.object({
  repositories: z.array(recentRepositorySchema),
  warnings: z.array(z.string()),
})

export const TYPERT_REMOTE = createTypertRemoteInfo({
  package: 'helios-dsh',
  methods: {
    'helios/listAllRunItems': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent',
          wire: 'agentId',
          source: 'lookup',
          lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'query',
          source: 'json',
          acceptsUndefined: true,
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#RunQuery', create: query },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#RunQuery', create: strictQuery },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#RunCenterItem[]', create: runItems },
    },
    'helios/runCenterPage': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'query', source: 'json', acceptsUndefined: true,
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#RunQuery', create: query },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#RunQuery', create: strictQuery },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#RunCenterPage', create: runCenterPage },
    },
    'helios/inspectRun': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent',
          wire: 'agentId',
          source: 'lookup',
          lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'runId',
          source: 'json',
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#RunId', create: runId },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#RunId', create: runId },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#RunSnapshot', create: run },
    },
    'helios/deletionImpact': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'runId', source: 'json',
          codec: { mode: 'strict', typeSymbol: 'string', create: () => z.string().uuid() },
          strictCodec: { mode: 'strict', typeSymbol: 'string', create: () => z.string().uuid() },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#DeletionImpact', create: () => deletionImpactSchema },
    },
    'helios/activity': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'query', source: 'json',
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#ActivityQuery', create: () => activityQuerySchema },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#ActivityQuery', create: () => activityQuerySchema.strict() },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#ActivityPage', create: () => activityPageSchema },
    },
    'helios/effort': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'query', source: 'json',
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#EffortQuery', create: () => effortQuerySchema },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#EffortQuery', create: () => effortQuerySchema },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#EffortReport', create: () => effortReportSchema },
    },
    'helios/dueReviews': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'after', source: 'json', acceptsUndefined: true,
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#ReviewCursor', create: () => reviewCursor },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#ReviewCursor', create: () => reviewCursor },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#DueReviewPage', create: () => dueReviewPageSchema },
    },
    'helios/quality': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'query', source: 'json',
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#QualityQuery', create: () => qualityQuerySchema },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#QualityQuery', create: () => qualityQuerySchema },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#QualityReport', create: () => qualityReportSchema },
    },
    'helios/cohort': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'query', source: 'json',
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#CohortQuery', create: () => cohortQuerySchema },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#CohortQuery', create: () => cohortQuerySchema },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#CohortResult', create: () => cohortResultSchema },
    },
    'helios/pilot': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'query', source: 'json',
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#PilotQuery', create: () => pilotQuerySchema },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#PilotQuery', create: () => pilotQuerySchema },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#PilotReport', create: () => pilotReportSchema },
    },
    'helios/fileDiff': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'query', source: 'json',
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#FileDiffQuery', create: fileDiffQuery },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#FileDiffQuery', create: strictFileDiffQuery },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#FileDiffText', create: () => z.string() },
    },
    'helios/attentionCount': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent',
          wire: 'agentId',
          source: 'lookup',
          lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#AttentionCount', create: count },
    },
    'helios/sessionStartOptions': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent',
          wire: 'agentId',
          source: 'lookup',
          lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#SessionStartOptionsState', create: sessionStartOptionsState },
    },
    'helios/setSessionStartOptions': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent',
          wire: 'agentId',
          source: 'lookup',
          lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
        {
          name: 'patch',
          source: 'json',
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#SessionStartOptionsPatch', create: sessionStartOptionsPatch },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#SessionStartOptionsPatch', create: strictSessionStartOptionsPatch },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#SessionStartOptionsState', create: sessionStartOptionsState },
    },
    'helios/workspaceBranches': {
      service: 'helios',
      invocation: { kind: 'direct' },
      scope: { context: 'agent', wire: 'agentId' },
      parameters: [
        {
          name: 'agent',
          wire: 'agentId',
          source: 'lookup',
          lookup: 'agent',
          codec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
          strictCodec: { mode: 'strict', typeSymbol: '@deepseek-ai/dsh-session/types#SessionId', create: agentId },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#WorkspaceBranchesState', create: workspaceBranchesState },
    },
    'helios/discoverRepositories': {
      service: 'helios',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'query',
          source: 'json',
          codec: { mode: 'strict', typeSymbol: 'helios-dsh#RepositoryDiscoveryQuery', create: repositoryDiscoveryQuery },
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#RepositoryDiscoveryQuery', create: strictRepositoryDiscoveryQuery },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#RecentRepositoryDiscovery', create: recentRepositoryDiscovery },
    },
  },
}, z)

export default TYPERT_REMOTE
