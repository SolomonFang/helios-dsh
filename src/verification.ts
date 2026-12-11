import type { RunSnapshot, WorkflowStage } from './domain.js'

export type VerificationPlan = 'planned' | 'conditional' | 'skipped'

/** Whether this stage pauses for human approval when it produces `outcome`. */
export function approvalGateApplies(definition: WorkflowStage, outcome: string): boolean {
  return Boolean(definition.approval) && (!definition.approvalOn || definition.approvalOn.includes(outcome))
}

function isTestingStage(run: RunSnapshot, id: string): boolean {
  const agent = run.workflow.stages[id]?.agent
  return id === 'testing' || agent === 'testing' || run.agents[agent ?? '']?.preset === 'helios-testing'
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
    const includesTesting = tested || isTestingStage(run, id)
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
    isTestingStage(run, id) && state.history.some(attempt => attempt.status === 'completed' && attempt.output))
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
