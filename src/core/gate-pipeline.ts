import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AggregatedStageOutput } from '../aggregate.js'
import type { AgentDefinition, RepositoryExecution, ResolvedConfig, RunSnapshot } from '../domain.js'
import type { HeliosLanguage } from '../language.js'

/** Everything a policy gate may read or update after repository outputs are aggregated. */
export interface GateContext {
  agent: Agent
  run: RunSnapshot
  stageId: string
  profile: AgentDefinition
  designLike: boolean
  aggregated: AggregatedStageOutput
  repositoryExecutions: ReadonlyArray<RepositoryExecution>
  language: HeliosLanguage
  config: (agent: Agent) => ResolvedConfig
  refreshChanges: () => Promise<void>
}

/**
 * A deterministic host-side rule evaluated on aggregated stage output.
 * Throwing rejects the stage (the run pauses with the error); mutating
 * `run` or `aggregated` records findings, warnings or run-owned policy state.
 */
export interface PolicyGate {
  readonly name: string
  run(context: GateContext): void | Promise<void>
}

export async function runGatePipeline(gates: readonly PolicyGate[], context: GateContext): Promise<void> {
  for (const gate of gates) {
    await gate.run(context)
  }
}
