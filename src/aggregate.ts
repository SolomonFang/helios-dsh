import type { RepositoryExecution, StageOutput } from './domain.js'
import type { HeliosLanguage } from './language.js'

/** Clip a string to `max` characters, keeping a truncation marker. */
export function clipText(value: string, max = 24000): string {
  if (value.length <= max) return value
  const suffix = `\n...[truncated ${value.length - max} characters]`
  return `${value.slice(0, Math.max(0, max - suffix.length))}${suffix}`
}

export class AmbiguousRepositoryOutcomes extends Error {}

export interface AggregatedStageOutput {
  output: StageOutput
  warnings: string[]
}

/**
 * Merge per-repository stage outputs into one stage result.
 *
 * Outcome precedence is strictest-wins: any clarification request pauses the run,
 * any failure fails it, any requested change sends it back for rework. Acceptance
 * criteria are keyed by their stable id: `unmet` dominates, then `pending`,
 * then `met`; `not_applicable` never blocks completion. Evidence from every
 * repository is merged and tagged with its source.
 */
export function aggregateRepositoryOutputs(executions: RepositoryExecution[], language: HeliosLanguage = 'zh'): AggregatedStageOutput {
  const outputs = executions.flatMap(item => item.output ? [item.output] : [])
  const outcomes = new Set(outputs.map(output => output.outcome))
  const overridingOutcome = ['needs_clarification', 'failed', 'changes_requested'].find(value => outcomes.has(value))
  if (!overridingOutcome && outcomes.size > 1) {
    const results = executions.flatMap(item => item.output ? [`${item.sourcePath}: ${item.output.outcome}`] : []).sort()
    throw new AmbiguousRepositoryOutcomes(`Repositories returned conflicting outcomes:\n${results.join('\n')}`)
  }
  const outcome = overridingOutcome ?? outputs[0]?.outcome ?? 'completed'
  const warnings: string[] = []
  const criteria = new Map<string, StageOutput['acceptanceCriteria'][number]>()
  for (const execution of executions) {
    for (const criterion of execution.output?.acceptanceCriteria ?? []) {
      const evidence = criterion.evidence.map(item => ({ ...item, repository: execution.sourcePath }))
      const previous = criteria.get(criterion.id)
      if (!previous) {
        criteria.set(criterion.id, { ...criterion, evidence })
        continue
      }
      if (previous.text !== criterion.text) {
        throw new Error(`Acceptance criterion ${criterion.id} has inconsistent text across repositories.`)
      }
      previous.status = previous.status === 'unmet' || criterion.status === 'unmet' ? 'unmet'
        : previous.status === 'pending' || criterion.status === 'pending' ? 'pending'
          : previous.status === 'met' || criterion.status === 'met' ? 'met' : 'not_applicable'
      const known = new Set(previous.evidence.map(item => JSON.stringify(item)))
      previous.evidence.push(...evidence.filter(item => !known.has(JSON.stringify(item))))
      previous.evidence = previous.evidence.slice(0, 20)
    }
  }
  const zh = language === 'zh'
  const fullSummary = executions.map(item => `${zh ? '【' : '['}${item.sourcePath}${zh ? '】' : ']'} ${item.output?.summary ?? (zh ? '无摘要' : 'no summary')}`).join('\n')
  const fullArtifact = executions.map(item => `${zh ? '## 仓库：' : '## Repository: '}${item.sourcePath}\n\n${item.output?.artifact ?? (zh ? '无产物' : 'no artifact')}`).join('\n\n---\n\n')
  const allFindings = executions.flatMap(item => item.output?.findings.map(finding => ({ ...finding, repository: item.sourcePath })) ?? [])
  const allChecks = executions.flatMap(item => item.output?.checks.map(check => ({ ...check, repository: item.sourcePath })) ?? [])
  const repositoryPaths = [...new Set(outputs.flatMap(output => output.repositoryPaths))]
  if (criteria.size > 50) throw new Error(`Aggregated acceptance criteria exceed the 50 unique ID limit (${criteria.size}). Keep requirement IDs consistent across repositories.`)
  if (fullSummary.length > 4000) warnings.push('聚合摘要超过 4000 字符，已截断；完整内容见各仓库执行记录。')
  if (fullArtifact.length > 200000) warnings.push('聚合产物超过 200000 字符，已截断；完整内容见各仓库执行记录。')
  if (allFindings.length > 50) warnings.push(`聚合 findings 共 ${allFindings.length} 条，仅保留前 50 条。`)
  if (allChecks.length > 50) warnings.push(`聚合验证证据共 ${allChecks.length} 条，仅保留前 50 条。`)
  if (repositoryPaths.length > 50) warnings.push(`聚合仓库路径共 ${repositoryPaths.length} 条，仅保留前 50 条。`)
  return {
    output: {
      outcome,
      summary: clipText(fullSummary, 4000),
      artifact: clipText(fullArtifact, 200000),
      findings: allFindings.slice(0, 50),
      checks: allChecks.slice(0, 50),
      repositoryPaths: repositoryPaths.slice(0, 50),
      acceptanceCriteria: [...criteria.values()],
    },
    warnings,
  }
}
