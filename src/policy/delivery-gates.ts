import type { PolicyGate } from '../core/gate-pipeline.js'
import {
  enforceContractGate,
  enforceDesignConsistency,
  enforceDesignGates,
  enforcePrinciples,
  enforceRequirementsChecklist,
  enforceReviewCrossCheck,
  enforceReviewGaps,
} from '../stage-gates.js'

/**
 * Built-in Helios delivery policy in execution order. Keeping this list outside
 * the runner lets a workflow pack compose or replace delivery policy without
 * changing the state machine.
 */
export function defaultDeliveryGates(): PolicyGate[] {
  return [
    {
      name: 'design-coverage',
      run: context => enforceDesignGates(context.agent, context.run, context.designLike, context.aggregated, context, context.repositoryExecutions),
    },
    {
      name: 'review-cross-check',
      run: context => enforceReviewCrossCheck(context.agent, context.run, context.stageId, context.profile, context.aggregated, context),
    },
    {
      name: 'contract',
      run: context => enforceContractGate(context.run, context.stageId, context.profile, context.aggregated, context.language),
    },
    {
      name: 'requirements-checklist',
      run: context => enforceRequirementsChecklist(context.agent, context.run, context.stageId, context.profile, context.aggregated, context),
    },
    {
      name: 'design-consistency',
      run: context => enforceDesignConsistency(context.agent, context.run, context.stageId, context.profile, context.aggregated, context),
    },
    {
      name: 'review-gaps',
      run: context => enforceReviewGaps(context.agent, context.run, context.stageId, context.profile, context.aggregated, context),
    },
    {
      name: 'principles',
      run: context => enforcePrinciples(context.agent, context.run, context.stageId, context.profile, context.aggregated, context),
    },
  ]
}
