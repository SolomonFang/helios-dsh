import { z } from 'zod'
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'
import { runSnapshotSchema } from './domain.js'
import { recentRepositorySchema } from './project-schema.js'
import { stageKindSchema } from './stage-kind.js'

const runStatuses = ['queued', 'running', 'waiting_approval', 'paused', 'completed', 'cancelled', 'failed'] as const
const deliveryStates = ['pending', 'applied', 'discarded'] as const
const attentionKinds = ['approval', 'apply', 'retry', 'clarification', 'paused'] as const

const agentId = () => z.string()
const deliveryMode = () => z.enum(['fast', 'standard', 'strict'])
const userRole = () => z.enum(['frontend', 'backend', 'fullstack'])
const sessionStartOptionsState = () => z.object({
  role: userRole().nullable(),
  baseBranch: z.string().nullable(),
  defaultRole: userRole().nullable(),
})
const sessionStartOptionsPatch = () => z.object({
  role: userRole().nullable().optional(),
  baseBranch: z.string().max(200).nullable().optional(),
})
const workspaceBranchesState = () => z.object({
  currentBranch: z.string().nullable(),
  branches: z.array(z.string()),
})
const query = () => z.object({
  status: z.enum(runStatuses).optional(),
  workspace: z.string().optional(),
  repository: z.string().optional(),
  mode: z.enum(['fast', 'standard', 'strict']).optional(),
  requirementId: z.string().optional(),
  iterationId: z.string().optional(),
  search: z.string().optional(),
  attention: z.boolean().optional(),
}).optional()
const runId = () => z.string()
const runCenterItem = () => z.object({
  id: z.string(),
  sessionId: z.string(),
  task: z.string(),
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
  attentionKind: z.enum(attentionKinds).optional(),
  summary: z.string().optional(),
  error: z.string().optional(),
  updatedAt: z.string(),
  createdAt: z.string(),
})
const runItems = () => z.array(runCenterItem())
const run = () => runSnapshotSchema
const count = () => z.number()
const fileDiffQuery = () => z.object({ runId: z.string().uuid(), sourcePath: z.string().max(4096), path: z.string().max(1000) })
const repositoryDiscoveryQuery = () => z.object({ root: z.string().min(1).max(4096) })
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
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#RunQuery', create: query },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#RunCenterItem[]', create: runItems },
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
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#FileDiffQuery', create: fileDiffQuery },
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
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#SessionStartOptionsPatch', create: sessionStartOptionsPatch },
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
          strictCodec: { mode: 'strict', typeSymbol: 'helios-dsh#RepositoryDiscoveryQuery', create: repositoryDiscoveryQuery },
        },
      ],
      result: { mode: 'strict', typeSymbol: 'helios-dsh#RecentRepositoryDiscovery', create: recentRepositoryDiscovery },
    },
  },
}, z)

export default TYPERT_REMOTE
