import type { RunSnapshot, WorkflowStage } from './domain.js'
import { requiredRiskAcknowledgements, riskGateApplies } from './risk.js'
import { approvalGateApplies } from './verification.js'
import { reworkTarget } from './workflow-helpers.js'

/** Shared by the decision preview and Host. Implicit gates may have no rejectTo. */
export function rejectionTarget(run: RunSnapshot, definition: WorkflowStage, outcome: string) {
  const configured = definition.rejectTo
    ?? (approvalGateApplies(definition, outcome) ? undefined : reworkTarget(definition, outcome))
    ?? (requiredRiskAcknowledgements(run).length ? run.currentStage : undefined)
  return riskGateApplies(run, configured) ? run.currentStage : configured
}
