import { z } from 'zod'
import { DEFAULT_BRANCH_PATTERNS, DEFAULT_IDENTITY_PATTERN, compileIdentityPattern } from './identity.js'
import { userRoles } from './roles.js'
import { stageKindSchema } from './stage-kind.js'
import { tokenPricesSchema, usageRoutesSchema, usageSchema } from './usage.js'
import { OUTPUT_LIMITS } from './output-limits.js'

const idSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'Use lowercase letters, digits and hyphens, starting with a letter')
const targetSchema = z.union([idSchema, z.enum(['@complete', '@pause', '@fail'])])

export const deliveryModes = ['fast', 'standard', 'strict'] as const
export const deliveryModeSchema = z.enum(deliveryModes)
export type DeliveryMode = z.infer<typeof deliveryModeSchema>
/** New runs prepare delivery candidates in their own worktree and apply without freezing the source. */
export const deliveryProtocolSchema = z.enum(['legacy-in-place', 'queue-v1'])
export type DeliveryProtocol = z.infer<typeof deliveryProtocolSchema>
export const userRoleSchema = z.enum(userRoles)
export type UserRole = z.infer<typeof userRoleSchema>
export const configProfiles = ['minimal', 'team'] as const
export const configProfileSchema = z.enum(configProfiles)
export type ConfigProfile = z.infer<typeof configProfileSchema>

const agentInputSchema = z.object({
  description: z.string().min(1),
  instructions: z.string().default(''),
  preset: z.string().min(1).default('standard'),
  backend: z.enum(['spawn', 'fork']).default('spawn'),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  reasoningEffort: z.string().min(1).optional(),
  maxTokens: z.number().int().positive().optional(),
  timeoutMs: z.number().int().min(1000).max(7200000).default(600000),
})

export const agentDefinitionSchema = agentInputSchema.superRefine((agent, ctx) => {
  if (!!agent.provider !== !!agent.model) {
    ctx.addIssue({ code: 'custom', message: 'provider and model must be configured together' })
  }
})

export const workflowStageSchema = z.object({
  agent: idSchema,
  kind: stageKindSchema.optional(),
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
  timeoutMs: z.number().int().min(1000).max(7200000).optional(),
})

/** Stage overrides follow the same no-defaults rule as {@link agentOverrideSchema}. */
export const workflowStageOverrideSchema = z.object({
  agent: idSchema.optional(),
  kind: stageKindSchema.optional(),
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

export const identityOverrideSchema = z.object({
  require: z.boolean().optional(),
  titlePattern: z.string().min(1).max(2000).optional(),
  branchPatterns: z.array(z.string().min(1).max(300)).max(20).optional(),
  baseline: z.enum(['off', 'warn', 'block']).optional(),
  cardCheck: z.object({
    enabled: z.boolean().optional(),
    command: z.array(z.string().min(1).max(500)).max(50).optional(),
    project: z.string().min(1).max(200).optional(),
    timeoutMs: z.number().int().min(1000).max(120000).optional(),
    mismatch: z.enum(['warn', 'block']).optional(),
  }).optional(),
})

export const cardCheckConfigSchema = z.object({
  enabled: z.boolean().default(false),
  command: z.array(z.string().min(1).max(500)).max(50).default([]),
  project: z.string().min(1).max(200).default('default'),
  timeoutMs: z.number().int().min(1000).max(120000).default(30000),
  mismatch: z.enum(['warn', 'block']).default('warn'),
})

export const identityConfigSchema = z.object({
  require: z.boolean().default(false),
  titlePattern: z.string().min(1).max(2000).default(DEFAULT_IDENTITY_PATTERN),
  branchPatterns: z.array(z.string().min(1).max(300)).max(20).default(DEFAULT_BRANCH_PATTERNS),
  baseline: z.enum(['off', 'warn', 'block']).default('warn'),
  cardCheck: cardCheckConfigSchema.default(() => cardCheckConfigSchema.parse({})),
}).superRefine((identity, ctx) => {
  try {
    compileIdentityPattern(identity.titlePattern)
  } catch (error) {
    ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : String(error) })
  }
})

/** User overrides carry no defaults; see {@link agentOverrideSchema}. */
export const contextOverrideSchema = z.object({
  enabled: z.boolean().optional(),
  command: z.array(z.string().min(1).max(500)).max(50).optional(),
  project: z.string().min(1).max(200).optional(),
  cwd: z.string().max(1000).optional(),
  timeoutMs: z.number().int().min(1000).max(180000).optional(),
  maxChars: z.number().int().min(1000).max(200000).optional(),
  onError: z.enum(['warn', 'block']).optional(),
})

/**
 * A project principle the host can evaluate without asking a model.
 *
 * Principles are non-negotiables every stage is checked against, so they have to
 * be decidable: a rule the host cannot evaluate would only be another prompt
 * instruction. Three kinds cover what real arguments are about — what may not
 * change, how large a change may get, and whether the promised documentation
 * write-back actually happened.
 */
const principleId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'Principle ids use lowercase letters, digits and hyphens, starting with a letter')

export const principleRuleSchema = z.discriminatedUnion('kind', [
  z.object({
    id: principleId,
    kind: z.literal('forbidden-paths'),
    description: z.string().max(500).default(''),
    /** Glob patterns no changed file may match. */
    paths: z.array(z.string().min(1).max(300)).min(1).max(50),
  }),
  z.object({
    id: principleId,
    kind: z.literal('max-changed-files'),
    description: z.string().max(500).default(''),
    limit: z.number().int().min(1).max(5000),
  }),
  z.object({
    id: principleId,
    kind: z.literal('publish-required'),
    description: z.string().max(500).default(''),
  }),
])

/** Splitting a development stage into task-sized child calls. */
export const batchesConfigSchema = z.object({
  enabled: z.boolean().default(true),
  /** Tasks per child call; the stage is split only when the list exceeds this. */
  maxTasks: z.number().int().min(1).max(50).default(5),
  /** Safety cap; remaining tasks are folded into the last batch with a warning. */
  maxBatches: z.number().int().min(1).max(50).default(12),
})

export const principlesConfigSchema = z.object({
  enabled: z.boolean().default(true),
  /** `warn` records violations; `block` fails the review when one is high. */
  onViolation: z.enum(['warn', 'block']).default('warn'),
  rules: z.array(principleRuleSchema).max(20).default([]),
})

export const userConfigSchema = z.object({
  tokenPricesUsdPerMillion: tokenPricesSchema.optional(),
  identity: identityOverrideSchema.optional(),
  checks: z.object({
    enabled: z.boolean().optional(),
    onMismatch: z.enum(['warn', 'block']).optional(),
    endPatterns: z.record(z.string().max(100), z.array(z.string().max(300)).max(50)).optional(),
    onProtectedChange: z.enum(['warn', 'gate', 'block']).optional(),
    protectedPaths: z.array(z.string().min(1).max(300)).max(100).optional(),
    consistency: z.object({
      enabled: z.boolean().optional(),
      onFinding: z.enum(['warn', 'block']).optional(),
      requireTasks: z.boolean().optional(),
    }).optional(),
    checklist: z.object({
      enabled: z.boolean().optional(),
      maxItems: z.number().int().min(1).max(50).optional(),
    }).optional(),
  }).optional(),
  principles: z.object({
    enabled: z.boolean().optional(),
    onViolation: z.enum(['warn', 'block']).optional(),
    rules: z.array(principleRuleSchema).max(20).optional(),
  }).optional(),
  batches: z.object({
    enabled: z.boolean().optional(),
    maxTasks: z.number().int().min(1).max(50).optional(),
    maxBatches: z.number().int().min(1).max(50).optional(),
  }).optional(),
  environment: z.object({
    enabled: z.boolean().optional(),
    onFailure: z.enum(['warn', 'block']).optional(),
    checks: z.array(z.object({
      name: z.string().min(1).max(100),
      command: z.array(z.string().min(1).max(500)).min(1).max(50),
      timeoutMs: z.number().int().min(1000).max(600000).optional(),
      env: z.record(z.string().max(200), z.string().max(2000)).optional(),
    })).max(20).optional(),
  }).optional(),
  publish: z.object({
    mode: z.enum(['off', 'preview', 'append', 'update']).optional(),
    cli: z.string().min(1).max(200).optional(),
    timeoutMs: z.number().int().min(1000).max(180000).optional(),
  }).optional(),
  spec: z.object({
    enabled: z.boolean().optional(),
    cli: z.string().min(1).max(200).optional(),
    timeoutMs: z.number().int().min(1000).max(180000).optional(),
    onUnreadable: z.enum(['block', 'warn']).optional(),
    maxChars: z.number().int().min(1000).max(1000000).optional(),
    watchRevision: z.boolean().optional(),
  }).optional(),
  context: contextOverrideSchema.optional(),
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
  message: z.string().min(1).max(OUTPUT_LIMITS.findingMessage),
  file: z.string().min(1).max(OUTPUT_LIMITS.findingFile).optional(),
  line: z.number().int().positive().optional(),
  /** Exact source, configuration, document or error excerpt that explains the finding. */
  code: z.string().min(1).max(OUTPUT_LIMITS.findingCode).optional(),
  repository: z.string().min(1).optional(),
})
const findingInputSchema = z.union([z.string().max(OUTPUT_LIMITS.findingMessage), findingSchema]).transform(finding =>
  typeof finding === 'string' ? { severity: 'info' as const, message: finding } : finding,
)

/**
 * One gap between what the artifacts promised and what the delivery shows.
 *
 * A gap is itemised so rework is a checklist instead of a paragraph: the model
 * proposes the classification and the source reference, and the host assigns
 * the id and round after checking the reference points at something real.
 */
export const gapKindSchema = z.enum(['missing', 'partial', 'contradicts', 'unrequested'])

export const gapDraftSchema = z.object({
  kind: gapKindSchema,
  severity: findingSeveritySchema.default('medium'),
  /** An acceptance criterion id, task id, `coverage:<end>` or `plan:` reference. */
  source: z.string().min(1).max(OUTPUT_LIMITS.gapSource),
  detail: z.string().min(1).max(OUTPUT_LIMITS.gapDetail),
})

export const gapSchema = gapDraftSchema.extend({
  id: z.string().regex(/^GAP-\d{3}$/, 'Gap ids use the GAP-001 form'),
  round: z.number().int().positive(),
})

export const validationCheckSchema = z.object({
  name: z.string().min(1).max(OUTPUT_LIMITS.checkName),
  status: z.enum(['passed', 'failed', 'warning', 'skipped']),
  command: z.string().min(1).max(OUTPUT_LIMITS.checkCommand).optional(),
  output: z.string().min(1).max(OUTPUT_LIMITS.checkOutput).optional(),
  repository: z.string().min(1).optional(),
  verification: z.object({
    callId: z.string().min(1).max(200),
    tool: z.string().min(1).max(200),
    outputHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  }).optional(),
})

export const acceptanceEvidenceSchema = z.object({
  kind: z.enum(['code', 'review', 'test']),
  detail: z.string().min(1).max(OUTPUT_LIMITS.evidenceDetail),
  reference: z.string().min(1).max(OUTPUT_LIMITS.evidenceReference).optional(),
  repository: z.string().min(1).optional(),
})

export const acceptanceCriterionSchema = z.object({
  id: z.string().min(1).max(OUTPUT_LIMITS.criterionId),
  /**
   * Requirements owns the text. Later stages may omit it: the host re-attaches
   * the baseline text by id, so a stage can report status and evidence only and
   * cannot drift the wording while echoing it.
   */
  text: z.string().max(OUTPUT_LIMITS.criterionText).default(''),
  status: z.enum(['pending', 'met', 'unmet', 'not_applicable', 'deferred']),
  evidence: z.array(acceptanceEvidenceSchema).max(20).default([]),
})

/**
 * One unit of implementation work inside the approved design.
 *
 * A task exists to make the delivery reviewable in pieces: it names the
 * acceptance criteria it discharges and the ends it touches, so the host can
 * check that the breakdown covers the baseline instead of trusting prose.
 */
export const planTaskSchema = z.object({
  id: z.string().regex(/^T\d{3}$/, 'Task ids use the T001 form'),
  title: z.string().min(1).max(OUTPUT_LIMITS.taskTitle),
  detail: z.string().max(OUTPUT_LIMITS.taskDetail).default(''),
  acceptance: z.array(z.string().min(1).max(50)).max(20).default([]),
  ends: z.array(z.string().min(1).max(100)).max(20).default([]),
  repository: z.string().max(1000).optional(),
  dependsOn: z.array(z.string().regex(/^T\d{3}$/, 'Task ids use the T001 form')).max(50).default([]),
})

export const contractDimensionSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'Use lowercase letters, digits and hyphens, starting with a letter'),
  name: z.string().min(1).max(200),
  values: z.array(z.string().min(1).max(200)).min(2).max(30),
})

export const contractRowSchema = z.object({
  when: z.record(z.string().max(200), z.string().max(200)),
  then: z.string().min(1).max(500),
})

export const contractSchema = z.object({
  dimensions: z.array(contractDimensionSchema).min(1).max(8),
  rows: z.array(contractRowSchema).max(200).default([]),
  invariants: z.array(z.string().max(500)).max(20).default([]),
  undefinedCells: z.array(z.string().max(300)).max(100).default([]),
})
export const coverageCellSchema = z.object({
  end: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'Use lowercase letters, digits and hyphens, starting with a letter'),
  decision: z.enum(['change', 'no-change', 'not-applicable']),
  reason: z.string().min(1).max(1000),
  repository: z.string().max(500).optional(),
})

export const coverageSchema = z.object({
  cells: z.array(coverageCellSchema).min(1).max(60),
})
export const interfaceFieldSchema = z.object({
  name: z.string().min(1).max(200),
  type: z.string().min(1).max(100),
  required: z.boolean().default(false),
  description: z.string().max(500).default(''),
  example: z.string().max(500).default(''),
})

export const interfaceEndpointSchema = z.object({
  name: z.string().min(1).max(200),
  method: z.string().regex(/^[A-Z]+$/, 'Use an uppercase HTTP method').max(10),
  path: z.string().min(1).max(500),
  auth: z.string().max(200).default(''),
  request: z.array(interfaceFieldSchema).max(100).default([]),
  response: z.array(interfaceFieldSchema).max(100).default([]),
  errors: z.array(z.object({ code: z.string().min(1).max(100), message: z.string().min(1).max(500) })).max(50).default([]),
  callers: z.array(z.string().min(1).max(200)).max(20).default([]),
})

export const publishRecordSchema = z.object({
  status: z.enum(['preview', 'publishing', 'written', 'already-written', 'failed', 'skipped']),
  operationId: z.string().uuid().optional(),
  target: z.string().max(2000).default(''),
  beforeContentHash: z.string().max(64).default(''),
  revisionBefore: z.string().max(100).default(''),
  revisionAfter: z.string().max(100).default(''),
  hash: z.string().max(100).default(''),
  endpoints: z.number().int().nonnegative().default(0),
  markdown: z.string().max(200000).default(''),
  previous: z.string().max(200000).default(''),
  replaced: z.boolean().default(false),
  rollback: z.object({
    status: z.enum(['succeeded', 'failed']),
    revisionBefore: z.string().max(100).default(''),
    revisionAfter: z.string().max(100).default(''),
    reason: z.string().max(2000).default(''),
    checkedAt: z.string().datetime(),
  }).optional(),
  reason: z.string().max(2000).default(''),
  checkedAt: z.string().datetime(),
})

export const publishConfigSchema = z.object({
  mode: z.enum(['off', 'preview', 'append', 'update']).default('preview'),
  cli: z.string().min(1).max(200).default('lark-cli'),
  timeoutMs: z.number().int().min(1000).max(180000).default(45000),
})
export const contractFreezeSchema = z.object({
  hash: z.string().min(1).max(100),
  endpoints: z.array(interfaceEndpointSchema).max(20).default([]),
  revision: z.string().max(100).default(''),
  approvedAt: z.string().datetime(),
})

export const laneSchema = z.object({
  id: z.string().min(1).max(50),
  repository: z.string().max(1000).default(''),
  ends: z.array(z.string().max(100)).max(20).default([]),
  owner: z.string().max(200).default(''),
})

export const lanePlanSchema = z.object({
  lanes: z.array(laneSchema).max(20).default([]),
  createdAt: z.string().datetime(),
})

/**
 * One requirements-quality question.
 *
 * `owner` records who is allowed to settle it: `host` items are decided by the
 * plugin from the artifacts it already evaluates, `reviewer` items can only be
 * closed by a human, so the model can never approve its own requirements.
 */
export const checklistItemSchema = z.object({
  id: z.string().regex(/^CHK-\d{3}$/, 'Checklist ids use the CHK-000 form'),
  kind: z.enum(['completeness', 'ambiguity', 'conflict', 'assumption', 'verifiability']),
  question: z.string().min(1).max(500),
  source: z.string().min(1).max(300),
  owner: z.enum(['reviewer', 'host']),
  status: z.enum(['open', 'met']),
})

export const checksConfigSchema = z.object({
  enabled: z.boolean().default(true),
  onMismatch: z.enum(['warn', 'block']).default('warn'),
  endPatterns: z.record(z.string().max(100), z.array(z.string().max(300)).max(50)).default({}),
  /**
   * Changed files that match these globs are shared test/build infrastructure.
   * `warn` only records findings, `gate` forces a human confirmation of the
   * review result, and `block` fails the review stage until the change is
   * removed or the policy is relaxed.
   */
  onProtectedChange: z.enum(['warn', 'gate', 'block']).default('gate'),
  /** Additional project-specific protected-path globs. */
  protectedPaths: z.array(z.string().min(1).max(300)).max(100).default([]),
  /** Cross-artifact check between the requirements baseline and the design. */
  consistency: z.object({
    enabled: z.boolean().default(true),
    /** `warn` records findings; `block` fails the design stage when a high finding exists. */
    onFinding: z.enum(['warn', 'block']).default('warn'),
    /** When true, a design without a task breakdown is itself a finding. */
    requireTasks: z.boolean().default(false),
  }).default({ enabled: true, onFinding: 'warn', requireTasks: false }),
  /** Requirements-quality checklist generated by the host and settled by a human. */
  checklist: z.object({
    enabled: z.boolean().default(true),
    maxItems: z.number().int().min(1).max(50).default(20),
  }).default({ enabled: true, maxItems: 20 }),
})

/** A project-declared precondition checked before development and testing. */
export const environmentCheckSchema = z.object({
  name: z.string().min(1).max(100),
  /** argv, never a shell string: a repository cannot inject shell syntax. */
  command: z.array(z.string().min(1).max(500)).min(1).max(50),
  timeoutMs: z.number().int().min(1000).max(600000).default(60000),
  env: z.record(z.string().max(200), z.string().max(2000)).optional(),
})

/**
 * Cheap host-side environment checks. A mismatch pauses development/testing
 * before a child is spawned instead of burning a rework visit on a missing
 * toolchain, dependency or submodule.
 */
export const environmentConfigSchema = z.object({
  enabled: z.boolean().default(true),
  onFailure: z.enum(['warn', 'block']).default('block'),
  checks: z.array(environmentCheckSchema).max(20).default([]),
})
/** A repository inspected or known but deliberately excluded from change targets (baseline, counterpart or irrelevant), and why. */
export const repositoryExclusionSchema = z.object({
  path: z.string().min(1).max(OUTPUT_LIMITS.repositoryPath),
  reason: z.string().min(1).max(OUTPUT_LIMITS.exclusionReason),
})

/** One selected repository and how this run should treat it. */
export const repositoryRoleSchema = z.object({
  path: z.string().min(1).max(OUTPUT_LIMITS.repositoryPath),
  role: z.enum(['change', 'baseline', 'excluded']),
})

/** One cross-platform comparison actually performed against a counterpart repository. */
export const repositoryComparisonSchema = z.object({
  path: z.string().min(1).max(OUTPUT_LIMITS.repositoryPath),
  reference: z.string().min(1).max(OUTPUT_LIMITS.comparisonReference),
  detail: z.string().min(1).max(OUTPUT_LIMITS.comparisonDetail),
})

export const stageOutputSchema = z.object({
  outcome: z.string().min(1),
  summary: z.string().min(1).max(OUTPUT_LIMITS.summary),
  artifact: z.string().min(1).max(OUTPUT_LIMITS.artifact),
  findings: z.array(findingInputSchema).max(50).default([]),
  checks: z.array(validationCheckSchema).max(50).default([]),
  /** Repositories that later stages must change; baseline/counterpart repositories belong in repositoryExclusions. */
  repositoryPaths: z.array(z.string().min(1).max(OUTPUT_LIMITS.repositoryPath)).max(50).default([]),
  /** Explicit role for every path named in repositoryPaths or repositoryExclusions. */
  repositoryRoles: z.array(repositoryRoleSchema).max(100).optional(),
  /** Cross-platform comparisons actually performed; required for cross-platform requirements. */
  repositoryComparisons: z.array(repositoryComparisonSchema).max(20).optional(),
  repositoryExclusions: z.array(repositoryExclusionSchema).max(50).optional(),
  acceptanceCriteria: z.array(acceptanceCriterionSchema).max(50).default([]),
  contract: contractSchema.optional(),
  coverage: coverageSchema.optional(),
  interfaces: z.array(interfaceEndpointSchema).max(20).optional(),
  /** Task breakdown owned by the design stage. */
  tasks: z.array(planTaskSchema).max(100).optional(),
  /** Gaps between the artifacts and the delivery, owned by the review stage. */
  gaps: z.array(gapDraftSchema).max(50).optional(),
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
  childCalls: z.number().int().nonnegative().optional(),
  promptChars: z.number().int().nonnegative().optional(),
  reusedFromAttempt: z.number().int().positive().optional(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().optional(),
})

/** One task-sized unit of a batched stage execution. */
export const stageBatchSchema = z.object({
  index: z.number().int().positive(),
  repository: z.string().min(1).max(1000).optional(),
  taskIds: z.array(z.string().regex(/^T\d{3}$/)).max(50).default([]),
  status: z.enum(['running', 'completed', 'failed', 'reused', 'clarification']).default('completed'),
  commit: z.string().max(100).optional(),
  output: stageOutputSchema.optional(),
  promptChars: z.number().int().nonnegative().optional(),
  reusedFromAttempt: z.number().int().positive().optional(),
  startedAt: z.string().datetime().optional(),
  endedAt: z.string().datetime().optional(),
})

export const riskAssessmentSchema = z.object({ level: z.enum(['L1', 'L2', 'L3', 'L4']), reasons: z.array(z.string()) })

export const stageExecutionSchema = z.object({
  usage: usageSchema.optional(),
  usageRoutes: usageRoutesSchema.optional(),
  /** Host policy at dispatch, not the risk reassessed after execution. */
  risk: riskAssessmentSchema.optional(),
  attempt: z.number().int().positive(),
  status: z.enum(['running', 'completed', 'failed']),
  childSessionId: z.string().optional(),
  output: stageOutputSchema.optional(),
  repositoryExecutions: z.array(repositoryExecutionSchema).default([]),
  revision: z.string().optional(),
  repositoryRevisions: z.record(z.string(), z.string()).default({}),
  /** Batches actually executed for this attempt, in order; absent when unbatched. */
  batches: z.array(stageBatchSchema).max(2500).optional(),
  taskPlanHash: z.string().max(64).optional(),
  error: z.string().optional(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().optional(),
})

export const runStageStateSchema = z.object({
  visits: z.number().int().nonnegative(),
  status: z.enum(['pending', 'running', 'waiting_approval', 'completed']),
  history: z.array(stageExecutionSchema),
  /**
   * Set when a human explicitly skipped this stage instead of accepting its
   * result. The target is frozen so a later re-entry through a custom workflow
   * cannot silently run the skipped stage again.
   */
  skip: z.object({
    target: targetSchema,
    reason: z.string().max(4000).optional(),
    at: z.string().datetime(),
  }).optional(),
})

export const repositoryDiscoverySchema = z.object({
  roots: z.array(z.string()),
  repositories: z.array(z.object({
    name: z.string().min(1),
    path: z.string().min(1),
    primary: z.boolean(),
    description: z.string().max(2000).optional(),
    tags: z.array(z.string().min(1).max(50)).max(20).optional(),
    projectName: z.string().min(1).max(120).optional(),
  })),
  complete: z.boolean(),
  warnings: z.array(z.string()),
})

export const clarificationSchema = z.object({
  id: z.string().min(1).max(50),
  question: z.string().min(1).max(600),
  options: z.array(z.string().max(300)).max(10).default([]),
  default: z.string().max(300).default(''),
  status: z.enum(['assumed', 'answered']).default('assumed'),
  answer: z.string().max(300).default(''),
})

export const approvalDecisionSchema = z.object({
  stage: idSchema,
  attempt: z.number().int().positive(),
  action: z.enum(['approved', 'rejected', 'skipped']),
  /** The exact host-verified artifact and clarification basis; skips have no approval target. */
  approvalBasis: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  riskAcknowledgements: z.array(z.string()).optional(),
  /** Acceptance criteria the stage left to human verification when this decision was made. */
  deferredCriteria: z.array(z.string().max(OUTPUT_LIMITS.criterionId)).max(50).optional(),
  /** Protected test/build/CI files present in the reviewed delivery, when the scope gate applied. */
  scopeChanges: z.array(z.object({
    path: z.string().min(1).max(4000),
    repository: z.string().min(1).max(4000),
  })).max(200).optional(),
  outcome: z.string().min(1),
  target: targetSchema,
  feedback: z.string().max(200000).optional(),
  revision: z.string().optional(),
  repositoryRevisions: z.record(z.string(), z.string()).default({}),
  /**
   * Reviewer-owned checklist items still open when the decision was made.
   * Optional because decisions recorded before this field existed lack it.
   */
  checklistUnchecked: z.array(z.string().max(20)).max(50).optional(),
  decidedAt: z.string().datetime(),
})

export const deliveryRebaseSchema = z.object({
  /** Delivery commit before the rebase; approval records may still reference it. */
  fromHead: z.string().min(1).max(200),
  fromBase: z.string().max(200).optional(),
  /** Delivery commit after the rebase; the patch baseline is `toBase`. */
  toHead: z.string().min(1).max(200),
  toBase: z.string().max(200).optional(),
  /** Approval and stage records always stay pinned to their original commits. */
  contentChanged: z.boolean(),
  requiresChecks: z.boolean(),
  revalidatedAt: z.string().datetime().optional(),
  confirmationId: z.string().uuid().optional(),
  recordedAt: z.string().datetime(),
})

/**
 * Auditable snapshot of the bootstrap that created one Worktree. Secret env
 * values and copied file contents are deliberately absent; only key names,
 * config digests and copied-file hashes are retained.
 */
export const repositoryBootstrapSchema = z.object({
  protocolVersion: z.literal(1),
  status: z.enum(['passed', 'failed']).optional(),
  profileDigest: z.string().regex(/^[a-f0-9]{64}$/),
  plannedAt: z.string().datetime(),
  copyRules: z.array(z.object({
    pattern: z.string().min(1).max(500),
    required: z.boolean().default(false),
    mode: z.enum(['missing', 'overwrite']).default('missing'),
  })).max(100).default([]),
  initPlan: z.object({
    command: z.array(z.string().min(1).max(500)).max(50).optional(),
    commandDigest: z.string().regex(/^[a-f0-9]{64}$/),
    envKeys: z.array(z.string().max(200)).max(100).default([]),
    cwd: z.literal('worktree'),
    timeoutMs: z.number().int().positive().max(1_800_000),
    shell: z.boolean(),
  }).optional(),
  copiedFiles: z.array(z.object({
    pattern: z.string().min(1).max(500),
    path: z.string().min(1).max(4000),
    bytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })).max(500).default([]),
  skipped: z.array(z.object({
    pattern: z.string().min(1).max(500),
    path: z.string().max(4000).optional(),
    reason: z.string().min(1).max(1000),
  })).max(500).default([]),
  initResult: z.object({
    command: z.array(z.string().min(1).max(500)).max(50),
    status: z.enum(['passed', 'failed', 'skipped']),
    output: z.string().max(12000).optional(),
    durationMs: z.number().nonnegative(),
    error: z.string().max(2000).optional(),
  }).optional(),
  warnings: z.array(z.string().max(2000)).max(50).default([]),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime(),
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
  // Branch the isolated worktree was cut from (the operator's chosen base).
  baseBranch: z.string().min(1).max(200).optional(),
  // Set when the source checkout was on another branch (or detached) at
  // creation: applying then advances `sourceBranch` by ref without switching
  // the user's checkout. `detached` records a detached source checkout.
  checkedOutBranch: z.union([z.string().min(1).max(300), z.literal('detached')]).optional(),
  // Local branches that can become the rebase target. Branches checked out in
  // another worktree are omitted because Git cannot switch to them safely.
  sourceBranches: z.array(z.string().min(1).max(200)).max(200).optional(),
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
  // Outcome of copying ignored files and running the repository bootstrap.
  setup: z.object({
    copied: z.array(z.object({
      pattern: z.string().min(1).max(500),
      path: z.string().min(1).max(4000),
      bytes: z.number().int().nonnegative(),
    })).max(500).default([]),
    skipped: z.array(z.object({
      pattern: z.string().min(1).max(500),
      path: z.string().max(4000).optional(),
      reason: z.string().min(1).max(1000),
    })).max(500).default([]),
    init: z.object({
      command: z.array(z.string().min(1).max(500)).max(50),
      status: z.enum(['passed', 'failed', 'skipped']),
      output: z.string().max(12000).optional(),
      durationMs: z.number().nonnegative(),
      error: z.string().max(2000).optional(),
    }).optional(),
    warnings: z.array(z.string().max(2000)).max(50).default([]),
  }).optional(),
  /** Run-pinned bootstrap configuration snapshot and per-file audit trail. */
  bootstrap: repositoryBootstrapSchema.optional(),
  // Archive superseded transitions so development provenance survives repeated rebases.
  deliveryRebaseHistory: z.array(deliveryRebaseSchema).optional(),
  deliveryRebase: deliveryRebaseSchema.optional(),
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
  resumePoints: z.array(integrationResumePointSchema).max(50).optional(),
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

export const runIdentitySchema = z.object({
  requirementId: z.string().min(1).max(64),
  iterationId: z.string().min(1).max(64),
  platform: z.string().min(1).max(32).optional(),
  title: z.string().min(1).max(300),
  baselineBranch: z.string().min(1).max(300).optional(),
  card: z.object({
    issueNumber: z.string().min(1).max(200),
    title: z.string().max(500).default(''),
    project: z.string().max(200).default(''),
    status: z.string().max(200).optional(),
    priority: z.string().max(200).optional(),
    checkedAt: z.string().datetime(),
  }).optional(),
  baselineCandidates: z.array(z.string().min(1).max(300)).max(20).default([]),
  warnings: z.array(z.string().max(2000)).max(20).default([]),
})

export const specSourceSchema = z.object({
  kind: z.enum(['prd', 'interface-doc', 'meta-sheet', 'mindmap', 'issue']),
  ref: z.string().min(1).max(2000),
  title: z.string().max(500).default(''),
  status: z.enum(['ok', 'empty', 'unreadable']),
  reason: z.string().max(2000).default(''),
  revision: z.string().max(100).default(''),
})

export const specFindingSchema = z.object({
  code: z.string().min(1).max(100),
  severity: z.enum(['info', 'warn', 'block']),
  message: z.string().min(1).max(2000),
})

export const specBundleSchema = z.object({
  sources: z.array(specSourceSchema).max(20).default([]),
  content: z.string().max(1000000).optional(),
  interfaceContent: z.string().max(1000000).optional(),
  metadata: z.record(z.string().max(200), z.string().max(500)).default({}),
  sections: z.array(z.string().max(300)).max(200).default([]),
  blankSections: z.array(z.string().max(300)).max(100).default([]),
  decisionTables: z.number().int().nonnegative().default(0),
  findings: z.array(specFindingSchema).max(50).default([]),
  checkedAt: z.string().datetime(),
})

export const specConfigSchema = z.object({
  enabled: z.boolean().default(false),
  cli: z.string().min(1).max(200).default('lark-cli'),
  timeoutMs: z.number().int().min(1000).max(180000).default(45000),
  onUnreadable: z.enum(['block', 'warn']).default('block'),
  maxChars: z.number().int().min(1000).max(1000000).default(200000),
  watchRevision: z.boolean().default(true),
})

/**
 * Host-side external fact lookup.
 *
 * Facts needed by every stage (an RDC bug body, a ticket, a CRM record) are
 * fetched by the host once per run and injected into every stage prompt instead
 * of relying on repeated model-initiated lookups. The command is an argv
 * template; `{reqId}` and `{project}` are substituted and it must print JSON.
 */
export const contextConfigSchema = z.object({
  enabled: z.boolean().default(false),
  command: z.array(z.string().min(1).max(500)).max(50).default([]),
  project: z.string().min(1).max(200).default('default'),
  /** Working directory for the command; `{workspace}` is the run workspace. */
  cwd: z.string().max(1000).default('{workspace}'),
  timeoutMs: z.number().int().min(1000).max(180000).default(30000),
  maxChars: z.number().int().min(1000).max(200000).default(20000),
  onError: z.enum(['warn', 'block']).default('warn'),
})

export const externalContextSchema = z.object({
  command: z.string().max(2000),
  status: z.enum(['ok', 'failed']),
  reason: z.string().max(2000).default(''),
  text: z.string().max(200000).default(''),
  fetchedAt: z.string().datetime(),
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
  approvalToken: z.string().optional(),
  /** Ephemeral Host projection for delivery writes; stripped before persistence. */
  deliveryToken: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** SQLite CAS version for read-back polling; never trusted from a card. */
  writeVersion: z.number().int().nonnegative().safe().optional(),
  workflowCompletedAt: z.string().datetime().optional(),
  risk: riskAssessmentSchema.optional(),
  id: z.string().uuid(),
  sessionId: z.string().min(1),
  workflowId: idSchema,
  mode: deliveryModeSchema.default('standard'),
  policyProfile: configProfileSchema.optional(),
  task: z.string().min(1).max(100000),
  // Operator role and the branch selected before entering the chain. Optional
  // only so snapshots saved by earlier versions keep loading.
  role: userRoleSchema.optional(),
  baseBranch: z.string().min(1).max(200).optional(),
  identity: runIdentitySchema.optional(),
  spec: specBundleSchema.optional(),
  externalContext: externalContextSchema.optional(),
  publish: publishRecordSchema.optional(),
  contractFreeze: contractFreezeSchema.optional(),
  coverage: coverageSchema.optional(),
  specDrift: z.object({ from: z.string().max(100).default(''), to: z.string().max(100).default(''), detectedAt: z.string().datetime() }).optional(),
  lanes: lanePlanSchema.optional(),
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
  baselineBlock: z.object({
    id: z.string().uuid(), sourcePath: z.string(), requested: z.string(),
    reason: z.enum(['missing', 'changed']),
    choices: z.array(z.object({ branch: z.string(), head: z.string() })),
  }).optional(),
  baselineDecisions: z.array(z.object({
    sourcePath: z.string(), requested: z.string(), branch: z.string(), head: z.string(),
    source: z.literal('human'), confirmedAt: z.string().datetime(),
  })).optional(),
  deliveryState: z.enum(['pending', 'applied', 'discarded']).optional(),
  /** Optional for old snapshots; new runs pin the non-freezing delivery protocol. */
  deliveryProtocol: deliveryProtocolSchema.optional(),
  changes: changeListSchema.optional(),
  /**
   * Protected infrastructure files requiring explicit review confirmation for
   * the current delivery. Set by the review gate only while the gate applies.
   */
  protectedChanges: z.array(z.object({
    path: z.string().min(1).max(4000),
    repository: z.string().min(1).max(4000),
  })).max(200).optional(),
  integration: integrationStateSchema.optional(),
  preflight: runPreflightSchema.optional(),
  approvalHistory: z.array(approvalDecisionSchema).default([]),
  clarifications: z.array(clarificationSchema).max(10).default([]),
  qualityChecklist: z.array(checklistItemSchema).max(50).default([]),
  /** Approved task breakdown, frozen into the run when the design completes. */
  tasks: z.array(planTaskSchema).max(100).default([]),
  /** Latest itemised rework ledger, replaced by each review that reports gaps. */
  gaps: z.array(gapSchema).max(50).default([]),
  /** Principles frozen for this run, checked by the host at review time. */
  principles: z.array(principleRuleSchema).max(20).default([]),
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
export type ChecklistItem = z.infer<typeof checklistItemSchema>
export type PlanTask = z.infer<typeof planTaskSchema>
export type GapKind = z.infer<typeof gapKindSchema>
export type GapDraft = z.infer<typeof gapDraftSchema>
export type Gap = z.infer<typeof gapSchema>
export type Clarification = z.infer<typeof clarificationSchema>
export type RunPreflight = z.infer<typeof runPreflightSchema>
export type RunIdentity = z.infer<typeof runIdentitySchema>
export type IdentityConfig = z.infer<typeof identityConfigSchema>
export type CardCheckSettings = z.infer<typeof cardCheckConfigSchema>
export type SpecBundle = z.infer<typeof specBundleSchema>
export type Contract = z.infer<typeof contractSchema>
export type Coverage = z.infer<typeof coverageSchema>
export type InterfaceEndpoint = z.infer<typeof interfaceEndpointSchema>
export type PublishRecord = z.infer<typeof publishRecordSchema>
export type PublishConfig = z.infer<typeof publishConfigSchema>
export type ContractFreeze = z.infer<typeof contractFreezeSchema>
export type Lane = z.infer<typeof laneSchema>
export type LanePlan = z.infer<typeof lanePlanSchema>
export type ChecksConfig = z.infer<typeof checksConfigSchema>
export type EnvironmentCheck = z.infer<typeof environmentCheckSchema>
export type EnvironmentConfig = z.infer<typeof environmentConfigSchema>
export type PrincipleRule = z.infer<typeof principleRuleSchema>
export type PrinciplesConfig = z.infer<typeof principlesConfigSchema>
export type BatchesConfig = z.infer<typeof batchesConfigSchema>
export type StageBatch = z.infer<typeof stageBatchSchema>
export type CoverageCell = z.infer<typeof coverageCellSchema>
export type ContractDimension = z.infer<typeof contractDimensionSchema>
export type ContractRow = z.infer<typeof contractRowSchema>
export type SpecSource = z.infer<typeof specSourceSchema>
export type SpecFinding = z.infer<typeof specFindingSchema>
export type SpecConfig = z.infer<typeof specConfigSchema>
export type ContextConfig = z.infer<typeof contextConfigSchema>
export type ExternalContext = z.infer<typeof externalContextSchema>
export type IdentityOverride = z.infer<typeof identityOverrideSchema>
export type RunStatus = RunSnapshot['status']
export type ExecutionStatus = StageExecution['status']
export type StageExecution = z.infer<typeof stageExecutionSchema>
export type RunStageState = z.infer<typeof runStageStateSchema>
export type RunSnapshot = z.infer<typeof runSnapshotSchema>

export interface ResolvedConfig {
  tokenPricesUsdPerMillion?: UserConfig['tokenPricesUsdPerMillion']
  identity: IdentityConfig
  spec: SpecConfig
  context: ContextConfig
  environment: EnvironmentConfig
  publish: PublishConfig
  checks: ChecksConfig
  principles: PrinciplesConfig
  batches: BatchesConfig
  repositoryRoots: string[]
  agents: Record<string, AgentDefinition>
  /** Fields explicitly declared on agents.conflict-fix across YAML layers. */
  readonly conflictFixOverrides?: ReadonlyArray<keyof AgentDefinition>
  workflows: Record<string, WorkflowDefinition>
  sources: string[]
  /**
   * Executable settings declared by a project config that the user has not
   * approved. Those settings are inert in this resolution, so nothing runs.
   */
  untrusted: UntrustedExecution[]
  /**
   * Agent definition fields a project config replaces. Not executable, but they
   * reach a child agent with shell access, so the host reports them.
   */
  promptOverrides: Array<{ agent: string; fields: string[] }>
}

/** One project-declared executable setting that still needs a human decision. */
export interface UntrustedExecution {
  surface: string
  value: string | string[]
  hash: string
}
