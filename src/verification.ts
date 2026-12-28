import type { RunSnapshot, StageExecution, WorkflowStage } from './domain.js'
import { nextEnabled, runStageKind } from './stage-kind.js'
import { missingRiskChecks, riskGateApplies, sameRiskReasons } from './risk.js'

export type VerificationPlan = 'planned' | 'conditional' | 'skipped'

/** Whether this stage pauses for human approval when it produces `outcome`. */
export function approvalGateApplies(definition: WorkflowStage, outcome: string): boolean {
  return Boolean(definition.approval) && (!definition.approvalOn || definition.approvalOn.includes(outcome))
}

/** Stage identity used by verification: a renamed stage keeps the testing preset or agent id. */
export function isTestingStageId(run: Pick<RunSnapshot, 'workflow' | 'agents'>, id: string): boolean {
  const stage = run.workflow.stages[id]
  if (stage?.kind) return stage.kind === 'testing'
  const agent = stage?.agent
  return id === 'testing' || agent === 'testing' || run.agents[agent ?? '']?.preset === 'helios-testing'
}

/** The stage this run treats as testing, if the workflow has one. */
export function testingStageId(run: Pick<RunSnapshot, 'workflow' | 'agents'>): string | undefined {
  return Object.keys(run.workflow.stages).find(id => isTestingStageId(run, id))
}

export { nextEnabled }

export function verificationPlan(run: RunSnapshot) {
  const outcomes = { testing: new Set<boolean>(), finalApproval: new Set<boolean>() }
  let reachableTesting = false
  const seen = new Set<string>()
  function visit(target: string, tested: boolean, approved: boolean) {
    const id = nextEnabled(run, target)
    if (id === '@complete') {
      outcomes.testing.add(tested)
      outcomes.finalApproval.add(approved)
      return
    }
    const stage = run.workflow.stages[id]
    const key = `${id}:${tested}:${approved}`
    if (!stage || seen.has(key)) return
    seen.add(key)
    const includesTesting = tested || isTestingStageId(run, id)
    reachableTesting ||= includesTesting
    for (const [outcome, next] of Object.entries(stage.on)) {
      const gated = approvalGateApplies(stage, outcome) || riskGateApplies(run, next)
      visit(next, includesTesting, gated)
      if (gated && stage.rejectTo && !riskGateApplies(run, stage.rejectTo)) visit(stage.rejectTo, includesTesting, false)
    }
  }
  visit(run.workflow.entry, false, false)
  // A custom testing branch may pause indefinitely without a completion edge.
  if (reachableTesting) outcomes.testing.add(true)
  function describe(values: Set<boolean>): VerificationPlan {
    if (!values.has(true)) return 'skipped'
    return values.has(false) ? 'conditional' : 'planned'
  }
  return { testing: describe(outcomes.testing), finalApproval: describe(outcomes.finalApproval) }
}

export type TestingResult = 'not_run' | 'running' | 'passed' | 'failed' | 'blocked' | 'stale' | 'skipped' | 'inconclusive'

/** Compare by repository, never by a single SHA shared by unrelated targets. */
export function revisionProblem(run: RunSnapshot, revisions: Record<string, string>): 'stale' | 'inconclusive' | undefined {
  let unknown = false
  for (const target of run.repositoryTargets) {
    if (!target.checkpointed) continue
    const current = target.deliveryHead ?? target.baseHead
    const recorded = revisions[target.sourcePath]
    if (current && recorded && current !== recorded) return 'stale'
    if (!recorded || !current) unknown = true
  }
  return unknown ? 'inconclusive' : undefined
}

function currentTesting(run: RunSnapshot, developedAt: string): TestingResult {
  const latest = Object.entries(run.stages).flatMap(([id, state]) => {
    if (!isTestingStageId(run, id)) return []
    const attempt = state.history.at(-1)
    const at = state.skip?.at ?? attempt?.startedAt
    return at ? [{ at, attempt, skipped: !!state.skip }] : []
  }).sort((a, b) => b.at.localeCompare(a.at))[0]
  if (!latest) return testingStageId(run) && verificationPlan(run).testing === 'skipped' ? 'skipped' : 'not_run'
  if (latest.skipped) return 'skipped'
  return testingAttemptResult(run, latest.attempt, developedAt)
}

function testingAttemptResult(run: RunSnapshot, attempt: StageExecution | undefined, developedAt: string): TestingResult {
  if (!attempt || attempt.status === 'failed' || (attempt.status === 'completed' && !attempt.output)) return 'inconclusive'
  if (attempt.status === 'running') return 'running'
  if (attempt.startedAt < developedAt) return 'stale'
  const problem = revisionProblem(run, attempt.repositoryRevisions)
  if (problem) return problem
  const outcome = attempt.output?.outcome
  if (attempt.output && outcome === 'passed' && missingRiskChecks(run.risk, attempt.output.checks).length) return 'inconclusive'
  return outcome === 'passed' || outcome === 'failed' || outcome === 'blocked' ? outcome : 'inconclusive'
}

function latestDevelopmentExecution(run: RunSnapshot): StageExecution | undefined {
  return Object.entries(run.stages).reduce((latest, [id, stage]) => {
    const attempt = stage.history.at(-1)
    if (runStageKind(run, id) !== 'development' || !attempt) return latest
    return !latest || attempt.startedAt > latest.startedAt ? attempt : latest
  }, undefined as StageExecution | undefined)
}

function latestDevelopment(run: RunSnapshot) {
  return latestDevelopmentExecution(run)?.startedAt ?? ''
}

/** A newer development timestamp is harmless when its complete tree is unchanged. */
function reviewEvidenceStale(run: RunSnapshot, execution: StageExecution, developedAt: string): boolean {
  if (execution.startedAt >= developedAt) return false
  const development = latestDevelopmentExecution(run)
  const targets = run.repositoryTargets
  if (!development || development.status !== 'completed' || !targets.length || targets.some(target => !target.checkpointed)) return true
  return targets.some(target => {
    const current = target.deliveryHead ?? target.baseHead
    const developed = development.repositoryRevisions[target.sourcePath]
    const reviewed = execution.repositoryRevisions[target.sourcePath]
    return !current || developed !== current || reviewed !== current
  })
}

export function verificationResult(run: RunSnapshot) {
  const developedAt = latestDevelopment(run)
  const testing = currentTesting(run, developedAt)
  const decision = run.approvalHistory.at(-1)
  if (!decision || decision.action !== 'approved' || nextEnabled(run, decision.target) !== '@complete') {
    return { testing, finalApproval: 'skipped' } as const
  }
  const lastAttempt = run.stages[decision.stage]?.history.at(-1)
  if (run.risk?.level === 'L4' && (!lastAttempt || lastAttempt.status !== 'completed' || !decision.approvalBasis
    || lastAttempt.output?.outcome !== decision.outcome || revisionProblem(run, lastAttempt.repositoryRevisions)
    || !sameRiskReasons(run.risk.reasons, decision.riskAcknowledgements))) return { testing, finalApproval: 'stale' } as const
  const superseded = decision.decidedAt < developedAt || (lastAttempt && lastAttempt.attempt !== decision.attempt)
  const finalApproval = superseded ? 'stale' : revisionProblem(run, decision.repositoryRevisions) ?? 'performed'
  return { testing, finalApproval } as const
}

// A missing stage is mandatory only if removing it disconnects every normal
// completion path. Do not attach an unrelated optional branch to the delivery.
function canFinishWithout(run: RunSnapshot, omit?: string) {
  const seen = new Set<string>()
  function visit(target: string): boolean {
    const id = nextEnabled(run, target)
    if (id === '@complete') return true
    const definition = run.workflow.stages[id]
    if (!definition || id === omit || seen.has(id)) return false
    seen.add(id)
    return Object.values(definition.on).some(visit)
  }
  return visit(run.workflow.entry)
}

export function verificationRoute(run: RunSnapshot) {
  const completable = canFinishWithout(run)
  return Object.entries(run.workflow.stages).flatMap(([id, definition]) => {
    const kind = runStageKind(run, id)
    if (!definition.enabled || (kind !== 'review' && kind !== 'testing')) return []
    const stage = run.stages[id] ?? { visits: 0, status: 'pending' as const, history: [] }
    const last = stage.history.at(-1)
    if (!last && !stage.skip && (!completable || canFinishWithout(run, id))) return []
    return [{ id, stage, kind, at: stage.skip?.at ?? last?.startedAt ?? (kind === 'review' ? '' : '9999') }]
  }).sort((a, b) => a.at.localeCompare(b.at))
}

export function stageEvidence(run: RunSnapshot, { stage, kind }: ReturnType<typeof verificationRoute>[number], developedAt = latestDevelopment(run)): TestingResult {
  const execution = stage.history.at(-1)
  if (stage.skip) return 'skipped'
  if (!execution) return 'not_run'
  if (kind === 'testing') return testingAttemptResult(run, execution, developedAt)
  if (execution.status === 'running') return 'running'
  if (execution.status !== 'completed' || !execution.output) return 'inconclusive'
  if (reviewEvidenceStale(run, execution, developedAt)) return 'stale'
  return revisionProblem(run, execution.repositoryRevisions) ?? (execution.output.outcome === 'approved' ? 'passed' : 'failed')
}

export function reviewResult(run: RunSnapshot): TestingResult {
  const reviews = verificationRoute(run).filter(item => item.kind === 'review')
  const developedAt = latestDevelopment(run)
  for (const item of reviews) {
    const result = stageEvidence(run, item, developedAt)
    if (result !== 'passed') return result
  }
  return reviews.length ? 'passed' : 'not_run'
}

/** Shared by the command path and the card. Never infer a pass from stage completion. */
export function verificationBlock(run: RunSnapshot) {
  const critical = run.risk?.level === 'L4'
  if (critical && verificationResult(run).finalApproval !== 'performed') return 'verificationRequired'
  if (!critical && !run.repositoryTargets.some(target => target.isolated && target.checkpointed)) return undefined
  const developedAt = latestDevelopment(run)
  for (const { id, stage, kind } of verificationRoute(run)) {
    const execution = stage.history.at(-1)
    const expected = kind === 'review' ? 'approved' : 'passed'
    const stale = execution && (kind === 'review' ? reviewEvidenceStale(run, execution, developedAt) : execution.startedAt < developedAt)
    if (stage.skip || !execution || stale || execution.status !== 'completed'
      || execution.output?.outcome !== expected || revisionProblem(run, execution.repositoryRevisions)) return 'verificationRequired'
    if (kind === 'testing' && missingRiskChecks(run.risk, execution.output.checks).length) return 'verificationRequired'
    const definition = run.workflow.stages[id]!
    const deferred = execution.output.acceptanceCriteria.some(item => item.status === 'deferred')
    const protectedScope = kind === 'review' && (run.protectedChanges?.length ?? 0) > 0
    if (approvalGateApplies(definition, expected) || deferred || protectedScope) {
      const decision = run.approvalHistory.findLast(item => item.stage === id)
      if (decision?.action !== 'approved' || decision.attempt !== execution.attempt
        || decision.outcome !== expected || revisionProblem(run, decision.repositoryRevisions)) return 'verificationRequired'
    }
  }
  return undefined
}

export type AcceptanceGap = 'review' | 'testing' | 'finalApproval' | 'delivery'

export function acceptanceGaps(run: RunSnapshot): AcceptanceGap[] {
  const actual = verificationResult(run)
  return [
    ...(actual.testing !== 'passed' ? ['testing' as const] : []),
    ...(actual.finalApproval !== 'performed' ? ['finalApproval' as const] : []),
    ...(run.deliveryState === 'pending' ? ['delivery' as const] : []),
    ...(verificationRoute(run).some(item => item.kind === 'review') && reviewResult(run) !== 'passed' ? ['review' as const] : []),
  ]
}
