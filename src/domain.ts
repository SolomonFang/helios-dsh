import { z } from 'zod'

const idSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'Use lowercase letters, digits and hyphens, starting with a letter')
const targetSchema = z.union([idSchema, z.enum(['@complete', '@pause', '@fail'])])

export const deliveryModes = ['fast', 'standard', 'strict'] as const
export const deliveryModeSchema = z.enum(deliveryModes)
export type DeliveryMode = z.infer<typeof deliveryModeSchema>

const agentInputSchema = z.object({
  description: z.string().min(1),
  instructions: z.string().default(''),
  preset: z.string().min(1).default('standard'),
  backend: z.enum(['spawn', 'fork']).default('spawn'),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  reasoningEffort: z.string().min(1).optional(),
  maxTokens: z.number().int().positive().optional(),
  timeoutMs: z.number().int().min(1000).max(3600000).default(600000),
})

export const agentDefinitionSchema = agentInputSchema.superRefine((agent, ctx) => {
  if (!!agent.provider !== !!agent.model) {
    ctx.addIssue({ code: 'custom', message: 'provider and model must be configured together' })
  }
})

export const workflowStageSchema = z.object({
  agent: idSchema,
  enabled: z.boolean().default(true),
  skipTo: targetSchema.optional(),
  approval: z.boolean().default(false),
  approvalOn: z.array(z.string().min(1)).min(1).optional(),
  rejectTo: idSchema.optional(),
  finalCheck: z.boolean().default(false),
  freshStages: z.array(idSchema).default([]),
  maxVisits: z.number().int().min(1).max(100).default(3),
  outcomes: z.array(z.string().min(1)).min(1).max(20),
  on: z.record(z.string(), targetSchema),
})

export const workflowDefinitionSchema = z.object({
  entry: idSchema.default('requirements'),
  stages: z.record(idSchema, workflowStageSchema),
}).superRefine((workflow, ctx) => {
  if (Object.keys(workflow.stages).length > 50) {
    ctx.addIssue({ code: 'custom', message: 'A workflow cannot contain more than 50 stages' })
  }
  if (!workflow.stages[workflow.entry]) {
    ctx.addIssue({ code: 'custom', message: `Unknown entry stage: ${workflow.entry}` })
  }
  for (const [stageId, stage] of Object.entries(workflow.stages)) {
    if (new Set(stage.outcomes).size !== stage.outcomes.length) {
      ctx.addIssue({ code: 'custom', message: `Duplicate outcomes in stage: ${stageId}` })
    }
    for (const outcome of stage.outcomes) {
      if (!stage.on[outcome]) ctx.addIssue({ code: 'custom', message: `Missing transition ${stageId}.${outcome}` })
    }
    for (const outcome of Object.keys(stage.on)) {
      if (!stage.outcomes.includes(outcome)) ctx.addIssue({ code: 'custom', message: `Transition for undeclared outcome ${stageId}.${outcome}` })
    }
    if (stage.approval && !stage.rejectTo) {
      ctx.addIssue({ code: 'custom', message: `Approval stage requires rejectTo: ${stageId}` })
    }
    if (stage.approvalOn && !stage.approval) {
      ctx.addIssue({ code: 'custom', message: `approvalOn requires approval: ${stageId}` })
    }
    for (const outcome of stage.approvalOn ?? []) {
      if (!stage.outcomes.includes(outcome)) {
        ctx.addIssue({ code: 'custom', message: `Approval for undeclared outcome ${stageId}.${outcome}` })
      }
    }
    if (!stage.enabled && !stage.skipTo) {
      ctx.addIssue({ code: 'custom', message: `Disabled stage requires skipTo: ${stageId}` })
    }
    for (const target of [stage.rejectTo, stage.skipTo, ...stage.freshStages, ...Object.values(stage.on)]) {
      if (target && !target.startsWith('@') && !workflow.stages[target]) {
        ctx.addIssue({ code: 'custom', message: `Unknown target stage ${target} in ${stageId}` })
      }
    }
  }
  const reachable = new Set<string>([workflow.entry])
  const queue = [workflow.entry]
  while (queue.length) {
    const current = queue.shift()
    if (!current) continue
    const stage = workflow.stages[current]
    if (!stage) continue
    for (const target of [stage.rejectTo, stage.skipTo, ...Object.values(stage.on)]) {
      if (target && !target.startsWith('@') && workflow.stages[target] && !reachable.has(target)) {
        reachable.add(target)
        queue.push(target)
      }
    }
  }
  for (const stageId of Object.keys(workflow.stages)) {
    if (!reachable.has(stageId)) ctx.addIssue({ code: 'custom', message: `Unreachable stage: ${stageId}` })
  }
  for (const stageId of Object.keys(workflow.stages)) {
    const visited = new Set<string>()
    let current: string | undefined = stageId
    while (current && !current.startsWith('@')) {
      const stage: WorkflowStage | undefined = workflow.stages[current]
      if (!stage || stage.enabled) break
      if (visited.has(current)) {
        ctx.addIssue({ code: 'custom', message: `Disabled stage skip cycle detected at: ${current}` })
        break
      }
      visited.add(current)
      current = stage.skipTo
    }
  }
})

/**
 * User-config overrides must not materialize schema defaults.
 *
 * `agentInputSchema.partial()` keeps `.default(...)` values, so parsing
 * `{ instructions }` would also produce `preset: 'standard'`, `backend: 'spawn'`
 * and `timeoutMs: 600000`, silently overwriting the built-in agent. Every field
 * here is optional with no default so only what the user wrote survives.
 */
export const agentOverrideSchema = z.object({
  description: z.string().min(1).optional(),
  instructions: z.string().optional(),
  preset: z.string().min(1).optional(),
  backend: z.enum(['spawn', 'fork']).optional(),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  reasoningEffort: z.string().min(1).optional(),
  maxTokens: z.number().int().positive().optional(),
  timeoutMs: z.number().int().min(1000).max(3600000).optional(),
})

/** Stage overrides follow the same no-defaults rule as {@link agentOverrideSchema}. */
export const workflowStageOverrideSchema = z.object({
  agent: idSchema.optional(),
  enabled: z.boolean().optional(),
  skipTo: targetSchema.optional(),
  approval: z.boolean().optional(),
  approvalOn: z.array(z.string().min(1)).min(1).optional(),
  rejectTo: idSchema.optional(),
  finalCheck: z.boolean().optional(),
  freshStages: z.array(idSchema).optional(),
  maxVisits: z.number().int().min(1).max(100).optional(),
  outcomes: z.array(z.string().min(1)).min(1).max(20).optional(),
  on: z.record(z.string(), targetSchema).optional(),
})

export const userConfigSchema = z.object({
  repositoryRoots: z.array(z.string().min(1)).default([]),
  agents: z.record(idSchema, agentOverrideSchema).default({}),
  workflows: z.record(idSchema, z.object({
    entry: idSchema.optional(),
    stages: z.record(idSchema, workflowStageOverrideSchema),
  })).default({}),
})

export type AgentDefinition = z.infer<typeof agentDefinitionSchema>
export type AgentOverride = z.infer<typeof agentOverrideSchema>
export type WorkflowStage = z.infer<typeof workflowStageSchema>
export type WorkflowStageOverride = z.infer<typeof workflowStageOverrideSchema>
export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>
export type UserConfig = z.infer<typeof userConfigSchema>

export const findingSeveritySchema = z.enum(['critical', 'high', 'medium', 'low', 'info'])
export const findingSchema = z.object({
  severity: findingSeveritySchema,
  message: z.string().min(1).max(2000),
  file: z.string().min(1).max(500).optional(),
  line: z.number().int().positive().optional(),
  repository: z.string().min(1).optional(),
})
const findingInputSchema = z.union([z.string().max(2000), findingSchema]).transform(finding =>
  typeof finding === 'string' ? { severity: 'info' as const, message: finding } : finding,
)

export const validationCheckSchema = z.object({
  name: z.string().min(1).max(200),
  status: z.enum(['passed', 'failed', 'warning', 'skipped']),
  command: z.string().min(1).max(2000).optional(),
  output: z.string().min(1).max(12000).optional(),
  repository: z.string().min(1).optional(),
})

export const acceptanceEvidenceSchema = z.object({
  kind: z.enum(['code', 'review', 'test']),
  detail: z.string().min(1).max(2000),
  reference: z.string().min(1).max(1000).optional(),
  repository: z.string().min(1).optional(),
})

export const acceptanceCriterionSchema = z.object({
  id: z.string().min(1).max(50),
  text: z.string().min(1).max(2000),
  status: z.enum(['pending', 'met', 'unmet', 'not_applicable']),
  evidence: z.array(acceptanceEvidenceSchema).max(20).default([]),
})

export const stageOutputSchema = z.object({
  outcome: z.string().min(1),
  summary: z.string().min(1).max(4000),
  artifact: z.string().min(1).max(200000),
  findings: z.array(findingInputSchema).max(50).default([]),
  checks: z.array(validationCheckSchema).max(50).default([]),
  repositoryPaths: z.array(z.string().min(1).max(1000)).max(50).default([]),
  acceptanceCriteria: z.array(acceptanceCriterionSchema).max(50).default([]),
})

export const repositoryExecutionSchema = z.object({
  sourcePath: z.string().min(1),
  path: z.string().min(1),
  isolated: z.boolean(),
  status: z.enum(['running', 'completed', 'failed']),
  childSessionId: z.string().optional(),
  output: stageOutputSchema.optional(),
  revision: z.string().optional(),
  error: z.string().optional(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().optional(),
})

export const stageExecutionSchema = z.object({
  attempt: z.number().int().positive(),
  status: z.enum(['running', 'completed', 'failed']),
  childSessionId: z.string().optional(),
  output: stageOutputSchema.optional(),
  repositoryExecutions: z.array(repositoryExecutionSchema).default([]),
  revision: z.string().optional(),
  repositoryRevisions: z.record(z.string(), z.string()).default({}),
  error: z.string().optional(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().optional(),
})

export const runStageStateSchema = z.object({
  visits: z.number().int().nonnegative(),
  status: z.enum(['pending', 'running', 'waiting_approval', 'completed']),
  history: z.array(stageExecutionSchema),
})

export const repositoryDiscoverySchema = z.object({
  roots: z.array(z.string()),
  repositories: z.array(z.object({
    name: z.string().min(1),
    path: z.string().min(1),
    primary: z.boolean(),
  })),
  complete: z.boolean(),
  warnings: z.array(z.string()),
})

export const approvalDecisionSchema = z.object({
  stage: idSchema,
  attempt: z.number().int().positive(),
  action: z.enum(['approved', 'rejected']),
  outcome: z.string().min(1),
  target: targetSchema,
  feedback: z.string().max(200000).optional(),
  revision: z.string().optional(),
  repositoryRevisions: z.record(z.string(), z.string()).default({}),
  decidedAt: z.string().datetime(),
})

export const repositoryTargetSchema = z.object({
  sourcePath: z.string().min(1),
  path: z.string().min(1),
  isolated: z.boolean(),
  baseRevision: z.string().optional(),
  baseHead: z.string().optional(),
  // New runs pin isolated stage results to commits on a dedicated delivery branch.
  checkpointed: z.boolean().optional(),
  sourceBranch: z.string().optional(),
  pendingDeliveryHead: z.string().optional(),
  warning: z.string().optional(),
  // Recorded when a delivery commit is created in the isolated worktree so the
  // worktree HEAD may legitimately move off `baseHead` (see AC-023).
  deliveryHead: z.string().optional(),
  // Patch baseline for merges after a rebase: the source repository HEAD the
  // delivery commit was rebased onto.
  deliveryBase: z.string().optional(),
  // Source repository content hash accepted as the new baseline after a rebase.
  deliveryBaseRevision: z.string().optional(),
  // Temporary branch that carries the delivery commit inside the worktree.
  deliveryBranch: z.string().max(200).optional(),
})

export const changeTypeSchema = z.enum(['added', 'modified', 'deleted', 'renamed'])

export const MAX_FILE_DIFF_BYTES = 16 * 1024

export const changeFileSchema = z.object({
  path: z.string().min(1).max(1000),
  fromPath: z.string().min(1).max(1000).optional(),
  changeType: changeTypeSchema,
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  binary: z.boolean().optional(),
  diffPreview: z.object({
    text: z.string().max(MAX_FILE_DIFF_BYTES).optional(),
    reason: z.enum(['sensitive', 'binary', 'limit', 'unavailable']).optional(),
    truncated: z.boolean().optional(),
  }).optional(),
})

export const repositoryChangeSetSchema = z.object({
  sourcePath: z.string().min(1),
  path: z.string().min(1),
  isolated: z.boolean(),
  base: z.string().min(1),
  head: z.string().optional(),
  files: z.array(changeFileSchema).max(500).default([]),
  fileCount: z.number().int().nonnegative().default(0),
  additions: z.number().int().nonnegative().default(0),
  deletions: z.number().int().nonnegative().default(0),
  binaryFiles: z.number().int().nonnegative().default(0),
  truncated: z.boolean().default(false),
  warnings: z.array(z.string().max(2000)).max(20).default([]),
  error: z.string().max(4000).optional(),
})

export const changeListSchema = z.object({
  capturedAt: z.string().datetime(),
  preview: z.boolean().default(false),
  truncated: z.boolean().default(false),
  sets: z.array(repositoryChangeSetSchema).max(20).default([]),
  totalFiles: z.number().int().nonnegative().default(0),
  totalAdditions: z.number().int().nonnegative().default(0),
  totalDeletions: z.number().int().nonnegative().default(0),
  warnings: z.array(z.string().max(2000)).max(20).default([]),
})

export const integrationActionSchema = z.enum(['rebase', 'merge'])

export const integrationStatusSchema = z.enum(['idle', 'rebasing', 'merging', 'conflict', 'failed', 'fixing', 'succeeded', 'aborted'])

export const integrationConflictSchema = z.object({
  sourcePath: z.string().min(1),
  path: z.string().min(1).max(1000),
})

export const fixAttemptSchema = z.object({
  status: z.enum(['running', 'succeeded', 'failed']),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().optional(),
  model: z.string().max(200).optional(),
  error: z.string().max(4000).optional(),
  childSessionId: z.string().optional(),
})

export const integrationResumePointSchema = z.object({
  action: integrationActionSchema,
  sourcePath: z.string().min(1),
  worktree: z.string().min(1),
  head: z.string().optional(),
  base: z.string().optional(),
  branch: z.string().max(200).optional(),
  patchPath: z.string().max(2000).optional(),
  copiedFiles: z.array(z.string().max(2000)).max(200).default([]), // legacy snapshots
  copyIntents: z.array(z.object({ path: z.string(), fingerprint: z.string() })).optional(),
  patchState: z.enum(['prepared', 'started', 'applied', 'reversed']).optional(),
  sourceStatus: z.string().max(12000).optional(),
  recordedAt: z.string().datetime(),
})

export const integrationRollbackSchema = z.object({
  attempted: z.boolean(),
  complete: z.boolean(),
  errors: z.array(z.string().max(4000)).max(50).default([]),
})

export const integrationStateSchema = z.object({
  action: integrationActionSchema.optional(),
  status: integrationStatusSchema,
  stage: z.string().max(200).optional(),
  message: z.string().max(12000).optional(),
  conflicts: z.array(integrationConflictSchema).max(200).default([]),
  rawOutput: z.string().max(12000).optional(),
  rawTruncated: z.boolean().optional(),
  startedAt: z.string().datetime().optional(),
  endedAt: z.string().datetime().optional(),
  attempt: z.number().int().nonnegative().default(0),
  // One recovery point per repository: a multi-repository merge must be able to
  // reverse every patch it applied, not only the last repository it prepared.
  resumePoints: z.array(integrationResumePointSchema).max(20).optional(),
  // Content fingerprint of every textual conflict file captured before the fix
  // agent runs, so an unchanged file can never be recorded as resolved.
  conflictFingerprints: z.record(z.string().max(1000), z.string().max(64)).optional(),
  // Paths that were unmerged at the same moment: a binary file may legitimately
  // be resolved by keeping one side, so "still unchanged" is accepted only when
  // the fix staged it (its unmerged entry disappeared).
  conflictUnmerged: z.array(z.string().max(1000)).max(200).optional(),
  fixAttempts: z.array(fixAttemptSchema).max(10).default([]),
  rollback: integrationRollbackSchema.optional(),
})

export const runPreflightSchema = z.object({
  workspace: z.string().min(1),
  stages: z.array(z.object({
    id: idSchema,
    agent: idSchema,
    enabled: z.boolean(),
  })).max(50),
  repositoryCount: z.number().int().nonnegative(),
  repositoryScanComplete: z.boolean(),
  hasGitBaseline: z.boolean(),
  warnings: z.array(z.string()),
  checkedAt: z.string().datetime(),
})

export const runSnapshotSchema = z.object({
  version: z.literal(1),
  id: z.string().uuid(),
  sessionId: z.string().min(1),
  workflowId: idSchema,
  mode: deliveryModeSchema.default('standard'),
  task: z.string().min(1).max(100000),
  status: z.enum(['queued', 'running', 'waiting_approval', 'paused', 'completed', 'cancelled', 'failed']),
  currentStage: idSchema,
  feedback: z.string().max(200000).optional(),
  error: z.string().optional(),
  baseRevision: z.string().optional(),
  initiallyDirty: z.boolean().optional(),
  repositoryDiscovery: repositoryDiscoverySchema.optional(),
  repositoryTargets: z.array(repositoryTargetSchema).default([]),
  isolationEnabled: z.boolean().optional(),
  isolationRequired: z.boolean().optional(),
  isolationBlockId: z.string().uuid().optional(),
  isolationBlockedPaths: z.array(z.string()).optional(),
  originalWorkspaceConsent: z.array(z.string()).optional(),
  deliveryState: z.enum(['pending', 'applied', 'discarded']).optional(),
  changes: changeListSchema.optional(),
  integration: integrationStateSchema.optional(),
  preflight: runPreflightSchema.optional(),
  approvalHistory: z.array(approvalDecisionSchema).default([]),
  workflow: workflowDefinitionSchema,
  agents: z.record(idSchema, agentDefinitionSchema),
  stages: z.record(idSchema, runStageStateSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  deletedAt: z.string().datetime().optional(),
}).superRefine((run, ctx) => {
  if (!run.workflow.stages[run.currentStage] || !run.stages[run.currentStage]) {
    ctx.addIssue({ code: 'custom', message: `Invalid current stage: ${run.currentStage}` })
  }
  for (const stageId of Object.keys(run.workflow.stages)) {
    if (!run.stages[stageId]) ctx.addIssue({ code: 'custom', message: `Missing run state for stage: ${stageId}` })
  }
  for (const stageId of Object.keys(run.stages)) {
    if (!run.workflow.stages[stageId]) ctx.addIssue({ code: 'custom', message: `State for unknown stage: ${stageId}` })
  }
})

export type AcceptanceCriterion = z.infer<typeof acceptanceCriterionSchema>
export type AcceptanceEvidence = z.infer<typeof acceptanceEvidenceSchema>
export type RepositoryExecution = z.infer<typeof repositoryExecutionSchema>
export type RepositoryTarget = z.infer<typeof repositoryTargetSchema>
export type ChangeFile = z.infer<typeof changeFileSchema>
export type ChangeType = ChangeFile['changeType']
export type RepositoryChangeSet = z.infer<typeof repositoryChangeSetSchema>
export type ChangeList = z.infer<typeof changeListSchema>
export type IntegrationAction = z.infer<typeof integrationActionSchema>
export type IntegrationStatus = z.infer<typeof integrationStatusSchema>
export type IntegrationState = z.infer<typeof integrationStateSchema>
export type IntegrationConflict = z.infer<typeof integrationConflictSchema>
export type IntegrationResumePoint = z.infer<typeof integrationResumePointSchema>
export type IntegrationRollback = z.infer<typeof integrationRollbackSchema>
export type FixAttempt = z.infer<typeof fixAttemptSchema>
export type StageFinding = z.infer<typeof findingSchema>
export type ValidationCheck = z.infer<typeof validationCheckSchema>
export type StageOutput = z.infer<typeof stageOutputSchema>
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>
export type RunPreflight = z.infer<typeof runPreflightSchema>
export type RunStatus = RunSnapshot['status']
export type ExecutionStatus = StageExecution['status']
export type StageExecution = z.infer<typeof stageExecutionSchema>
export type RunStageState = z.infer<typeof runStageStateSchema>
export type RunSnapshot = z.infer<typeof runSnapshotSchema>

export interface ResolvedConfig {
  repositoryRoots: string[]
  agents: Record<string, AgentDefinition>
  workflows: Record<string, WorkflowDefinition>
  sources: string[]
}
