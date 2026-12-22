import type { RunSnapshot, WorkflowStage } from './domain.js'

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

// An approval that leads straight to completion through disabled stages is
// still the final decision. An intermediate approval is not final acceptance.
function nextEnabled(run: RunSnapshot, target: string): string {
  const seen = new Set<string>()
  while (!target.startsWith('@') && !seen.has(target)) {
    const stage = run.workflow.stages[target]
    if (!stage || stage.enabled) break
    seen.add(target)
    target = stage.skipTo ?? '@pause'
  }
  return target
}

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
      const gated = approvalGateApplies(stage, outcome)
      visit(next, includesTesting, gated)
      if (gated && stage.rejectTo) visit(stage.rejectTo, includesTesting, false)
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

export function verificationResult(run: RunSnapshot) {
  const testing = Object.entries(run.stages).some(([id, state]) =>
    isTestingStageId(run, id) && state.history.some(attempt => attempt.status === 'completed' && attempt.output))
  const finalApproval = run.approvalHistory.some(decision =>
    decision.action === 'approved' && nextEnabled(run, decision.target) === '@complete')
  return { testing: testing ? 'performed' : 'skipped', finalApproval: finalApproval ? 'performed' : 'skipped' } as const
}

export type AcceptanceGap = 'testing' | 'finalApproval' | 'delivery'

export function acceptanceGaps(run: RunSnapshot): AcceptanceGap[] {
  const actual = verificationResult(run)
  return [
    ...(actual.testing === 'skipped' ? ['testing' as const] : []),
    ...(actual.finalApproval === 'skipped' ? ['finalApproval' as const] : []),
    ...(run.deliveryState === 'pending' ? ['delivery' as const] : []),
  ]
}
