import { workflowDefinitionSchema, type DeliveryMode, type WorkflowDefinition } from './domain.js'

export function workflowForMode(workflow: WorkflowDefinition, mode: DeliveryMode, enabledFor?: (stageId: string) => boolean | undefined): WorkflowDefinition {
  const next = structuredClone(workflow)
  if (mode !== 'standard') {
    const stageWithOutcome = (stageId: string, outcome: string): WorkflowDefinition['stages'][string] => {
      const stage = next.stages[stageId]
      if (!stage || !stage.outcomes.includes(outcome)) {
        throw new Error(`Delivery mode ${mode} requires ${stageId}.${outcome} in the default workflow.`)
      }
      return stage
    }
    const explicit = (stageId: string) => enabledFor?.(stageId) !== undefined
    const requirements = stageWithOutcome('requirements', 'completed')
    const design = stageWithOutcome('design', 'completed')
    const development = stageWithOutcome('development', 'completed')
    const review = stageWithOutcome('review', 'approved')
    const testing = stageWithOutcome('testing', 'passed')
    requirements.on.completed = 'design'
    design.on.completed = 'development'
    development.on.completed = 'review'
    review.on.approved = 'testing'
    testing.on.passed = '@complete'
    // A user/Profile choice for a stage always wins over the mode default; the
    // mode only fills stages that follow the YAML configuration.
    if (!explicit('requirements')) requirements.enabled = true
    if (!explicit('development')) development.enabled = true
    if (!explicit('testing')) testing.enabled = true
    testing.approval = true
    testing.approvalOn = ['passed']
    testing.rejectTo = 'development'
    testing.finalCheck = true
    if (mode === 'fast') {
      if (!explicit('design')) design.enabled = false
      design.skipTo = 'development'
      // Fast delivery skips only technical design. Code review remains a
      // required stage unless the Profile explicitly opts out of it.
      if (!explicit('review')) review.enabled = true
      review.skipTo = 'testing'
    }
    if (mode === 'strict') {
      if (!explicit('requirements')) requirements.enabled = true
      if (!explicit('design')) design.enabled = true
      if (!explicit('development')) development.enabled = true
      if (!explicit('review')) review.enabled = true
      if (!explicit('testing')) testing.enabled = true
      design.approval = true
      design.approvalOn = ['completed']
      design.rejectTo = 'design'
      review.approval = true
      review.approvalOn = ['approved']
      review.rejectTo = 'development'
      testing.freshStages = [...new Set([...testing.freshStages, 'review'])]
    }
  }
  return workflowDefinitionSchema.parse(next)
}
