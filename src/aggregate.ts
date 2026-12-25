import type { CoverageCell, InterfaceEndpoint, PlanTask, RepositoryExecution, StageOutput } from './domain.js'
import type { HeliosLanguage } from './language.js'
import { normalizeCriterionText } from './criterion-text.js'

/** Clip a string to `max` characters, keeping a truncation marker. */
export function clipText(value: string, max = 24000): string {
  if (value.length <= max) return value
  const suffix = `\n...[truncated ${value.length - max} characters]`
  return `${value.slice(0, Math.max(0, max - suffix.length))}${suffix}`
}

export class AmbiguousRepositoryOutcomes extends Error {}

/** Strictest-wins order across repositories; a deferred check still needs a human. */
const criterionStatusRank: Record<StageOutput['acceptanceCriteria'][number]['status'], number> = {
  not_applicable: 0,
  met: 1,
  deferred: 2,
  pending: 3,
  unmet: 4,
}

/** Strictest-wins merge for one criterion reported more than once. */
export function mergeCriterionStatus(
  left: StageOutput['acceptanceCriteria'][number]['status'],
  right: StageOutput['acceptanceCriteria'][number]['status'],
): StageOutput['acceptanceCriteria'][number]['status'] {
  return criterionStatusRank[left] >= criterionStatusRank[right] ? left : right
}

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
 * then `deferred`, then `met`; `not_applicable` never blocks completion. Evidence
 * from every repository is merged and tagged with its source.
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
      if (normalizeCriterionText(previous.text) !== normalizeCriterionText(criterion.text)) {
        throw new Error(`Acceptance criterion ${criterion.id} has inconsistent text across repositories.`)
      }
      previous.status = mergeCriterionStatus(previous.status, criterion.status)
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
  // Preserve a witness for each risk in the bounded aggregate and journal.
  if (allChecks.length > 50) {
    const first = new Set(['access', 'money', 'migration', 'sensitive'].map(reason =>
      allChecks.find(check => check.name.startsWith(`[risk:${reason}]`))))
    allChecks.sort((a, b) => Number(first.has(b)) - Number(first.has(a)))
  }
  const repositoryPaths = [...new Set(outputs.flatMap(output => output.repositoryPaths))]
  const repositoryRoles = outputs.flatMap(output => output.repositoryRoles ?? [])
    .filter((entry, index, all) => all.findIndex(candidate => candidate.path === entry.path && candidate.role === entry.role) === index)
  const repositoryComparisons = outputs.flatMap(output => output.repositoryComparisons ?? [])
    .filter((entry, index, all) => all.findIndex(candidate => candidate.path === entry.path && candidate.reference === entry.reference && candidate.detail === entry.detail) === index)
  const repositoryExclusions = outputs.flatMap(output => output.repositoryExclusions ?? [])
    .filter((entry, index, all) => all.findIndex(candidate => candidate.path === entry.path && candidate.reason === entry.reason) === index)
  // Each repository designs its own breakdown with ids starting at T001, so a
  // multi-repository design has to be renumbered into one ledger. Dependencies
  // are remapped inside the repository that declared them; a dependency that
  // crosses repositories fails closed rather than being silently dropped.
  const tasks: PlanTask[] = []
  const taskWarnings: string[] = []
  let taskSequence = 0
  for (const execution of executions) {
    const local = execution.output?.tasks ?? []
    if (!local.length) continue
    const renamed = new Map(local.map(task => [task.id, `T${String(++taskSequence).padStart(3, '0')}`]))
    for (const task of local) {
      const dependsOn = task.dependsOn.flatMap(dependency => {
        const mapped = renamed.get(dependency)
        if (mapped) return [mapped]
        throw new Error(zh
          ? `任务 ${task.id}（${execution.sourcePath}）依赖其他仓库的任务 ${dependency}；跨仓库依赖不会被执行或静默丢弃，请改为同仓依赖并写入交接说明。`
          : `Task ${task.id} (${execution.sourcePath}) depends on ${dependency} from another repository; cross-repository dependencies cannot be dropped. Use same-repository dependsOn and document cross-repository ordering in handoff notes.`)
      })
      // Agents see the isolated working directory, while requirements and all
      // downstream task routing use the source repository. Treat the current
      // worktree path as the same repository instead of an outside target.
      const repository = task.repository === execution.path
        ? execution.sourcePath
        : task.repository ?? (outputs.length > 1 ? execution.sourcePath : undefined)
      tasks.push({
        ...task,
        id: renamed.get(task.id) as string,
        dependsOn,
        ...(repository ? { repository } : {}),
      })
    }
  }
  const gaps = outputs.flatMap(output => output.gaps ?? []).slice(0, 50)
  const contracts = outputs.flatMap(output => output.contract ? [output.contract] : [])
  const contract = contracts[0]
  if (contract && contracts.some(candidate => JSON.stringify(candidate) !== JSON.stringify(contract))) {
    throw new Error('Repositories returned conflicting decision-table contracts; align the contract before continuing.')
  }
  const coverageCells: CoverageCell[] = []
  const coverageSeen = new Set<string>()
  for (const execution of executions) {
    for (const cell of execution.output?.coverage?.cells ?? []) {
      const key = execution.sourcePath + '|' + cell.end
      if (coverageSeen.has(key)) {
        warnings.push(`改动面矩阵在 ${execution.sourcePath} 重复声明了端 ${cell.end}，仅保留第一条。`)
        continue
      }
      coverageSeen.add(key)
      coverageCells.push({ ...cell, repository: execution.sourcePath })
    }
  }
  const coverage = coverageCells.length ? { cells: coverageCells.slice(0, 60) } : undefined
  const interfaces: InterfaceEndpoint[] = []
  for (const execution of executions) {
    for (const endpoint of execution.output?.interfaces ?? []) {
      const key = endpoint.method + ' ' + endpoint.path
      const existing = interfaces.find(candidate => candidate.method + ' ' + candidate.path === key)
      if (existing) {
        if (JSON.stringify(existing) !== JSON.stringify(endpoint)) {
          throw new Error(`Conflicting interface contract ${key} across repositories; align method, fields, errors and callers before freezing it.`)
        }
        warnings.push(`接口契约在多个仓库重复声明：${key}，定义一致，已去重。`)
        continue
      }
      interfaces.push(endpoint)
    }
  }
  if (criteria.size > 50) throw new Error(`Aggregated acceptance criteria exceed the 50 unique ID limit (${criteria.size}). Keep requirement IDs consistent across repositories.`)
  if (fullSummary.length > 4000) warnings.push('聚合摘要超过 4000 字符，已截断；完整内容见各仓库执行记录。')
  if (fullArtifact.length > 200000) warnings.push('聚合产物超过 200000 字符，已截断；完整内容见各仓库执行记录。')
  if (allFindings.length > 50) warnings.push(`聚合 findings 共 ${allFindings.length} 条，仅保留前 50 条。`)
  if (allChecks.length > 50) warnings.push(`聚合验证证据共 ${allChecks.length} 条，仅保留前 50 条。`)
  if (repositoryPaths.length > 50) warnings.push(`聚合仓库路径共 ${repositoryPaths.length} 条，仅保留前 50 条。`)
  if (repositoryExclusions.length > 50) warnings.push(`聚合仓库排除理由共 ${repositoryExclusions.length} 条，仅保留前 50 条。`)
  if (repositoryRoles.length > 100) warnings.push(`聚合仓库角色共 ${repositoryRoles.length} 条，仅保留前 100 条。`)
  if (repositoryComparisons.length > 20) warnings.push(`聚合仓库对照共 ${repositoryComparisons.length} 条，仅保留前 20 条。`)
  if (contracts.length > 1) warnings.push('多个仓库返回了相同决策表，已去重。')
  return {
    output: {
      outcome,
      summary: clipText(fullSummary, 4000),
      artifact: clipText(fullArtifact, 200000),
      findings: allFindings.slice(0, 50),
      checks: allChecks.slice(0, 50),
      repositoryPaths: repositoryPaths.slice(0, 50),
      ...(repositoryRoles.length ? { repositoryRoles: repositoryRoles.slice(0, 100) } : {}),
      ...(repositoryComparisons.length ? { repositoryComparisons: repositoryComparisons.slice(0, 20) } : {}),
      ...(repositoryExclusions.length ? { repositoryExclusions: repositoryExclusions.slice(0, 50) } : {}),
      acceptanceCriteria: [...criteria.values()],
      ...(contract ? { contract } : {}),
      ...(coverage ? { coverage } : {}),
      ...(interfaces.length ? { interfaces: interfaces.slice(0, 20) } : {}),
      ...(tasks.length ? { tasks: tasks.slice(0, 100) } : {}),
      ...(gaps.length ? { gaps } : {}),
    },
    warnings: [...warnings, ...taskWarnings],
  }
}
