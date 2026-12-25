import { createHash } from 'node:crypto'
import type { PlanTask, StageOutput } from './domain.js'
import { mergeCriterionStatus } from './aggregate.js'
import { pick, type HeliosLanguage } from './language.js'

/**
 * Split a development stage into task-sized child calls.
 *
 * The planner is deterministic: it reads the frozen task list, orders it by
 * dependency and packs it into bounded batches. No model decides how the work
 * is divided, so the same run always produces the same batches.
 */
export interface TaskBatch {
  index: number
  tasks: PlanTask[]
}

export interface BatchPlan {
  /** Empty when the stage should run as one call. */
  batches: TaskBatch[]
  warnings: string[]
}

export interface BatchOptions {
  maxTasks: number
  maxBatches: number
  /** Restrict to one repository when the run changes several. */
  repository?: string | undefined
  /** Execution paths that identify the same repository, such as its worktree. */
  repositoryAliases?: ReadonlyArray<string> | undefined
}

export function taskPlanHash(tasks: ReadonlyArray<PlanTask>): string {
  return createHash('sha256').update(JSON.stringify(tasks)).digest('hex')
}

export function reworkTaskIds(tasks: ReadonlyArray<PlanTask>, sources: ReadonlyArray<string>): Set<string> | undefined {
  if (!tasks.length || !sources.length) return undefined
  const affected = new Set<string>()
  for (const source of sources) {
    if (source.startsWith('T')) {
      if (tasks.some(task => task.id === source)) affected.add(source)
      continue
    }
    if (source.startsWith('AC-')) {
      for (const task of tasks) if (task.acceptance.includes(source)) affected.add(task.id)
      continue
    }
    if (source.startsWith('coverage:')) {
      const end = source.slice('coverage:'.length)
      for (const task of tasks) if (task.ends.includes(end)) affected.add(task.id)
      continue
    }
    return undefined
  }
  if (!affected.size) return undefined
  let grew = true
  while (grew) {
    grew = false
    for (const task of tasks) {
      if (affected.has(task.id) || !task.dependsOn.some(dependency => affected.has(dependency))) continue
      affected.add(task.id)
      grew = true
    }
  }
  return affected
}

const SUMMARY_LIMIT = 4000
const ARTIFACT_LIMIT = 200000

export function planBatches(
  tasks: ReadonlyArray<PlanTask>,
  options: BatchOptions,
  language: HeliosLanguage = 'zh',
): BatchPlan {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const warnings: string[] = []
  const allowedRepositories = new Set([options.repository, ...(options.repositoryAliases ?? [])])
  const relevant = (options.repository
    ? tasks.filter(task => !task.repository || allowedRepositories.has(task.repository))
    : [...tasks]
  ).sort((left, right) => left.id.localeCompare(right.id))
  // Sort first: the batch layout must not depend on the order the design
  // happened to return its tasks in.
  // Splitting below the limit would only add calls and latency.
  if (relevant.length <= options.maxTasks) return { batches: [], warnings }

  const ordered = orderByDependency(relevant, warnings, L)

  let batches: TaskBatch[] = []
  let current: PlanTask[] = []
  for (const task of ordered) {
    current.push(task)
    if (current.length >= options.maxTasks) {
      batches.push({ index: batches.length + 1, tasks: current })
      current = []
    }
  }
  if (current.length) batches.push({ index: batches.length + 1, tasks: current })

  if (batches.length > options.maxBatches) {
    const kept = batches.slice(0, options.maxBatches)
    const overflow = batches.slice(options.maxBatches).flatMap(batch => batch.tasks)
    const last = kept[kept.length - 1]
    if (last) last.tasks = [...last.tasks, ...overflow]
    warnings.push(L(
      `需要 ${batches.length} 个批次，超过上限 ${options.maxBatches}；已把余下的 ${overflow.length} 个任务合并进最后一批。建议拆分需求或调大 batches.maxBatches。`,
      `${batches.length} batches were needed, above the limit of ${options.maxBatches}; the remaining ${overflow.length} task(s) were folded into the last batch. Split the requirement or raise batches.maxBatches.`,
    ))
    batches = kept
  }
  return { batches, warnings }
}

/** Topological order, falling back to the given order when the graph has a cycle. */
function orderByDependency(
  tasks: ReadonlyArray<PlanTask>,
  warnings: string[],
  L: (zh: string, en: string) => string,
): PlanTask[] {
  const byId = new Map(tasks.map(task => [task.id, task]))
  const state = new Map<string, 'visiting' | 'done'>()
  const ordered: PlanTask[] = []
  let cycle = false
  const visit = (id: string): void => {
    const task = byId.get(id)
    if (!task) return
    const current = state.get(id)
    if (current === 'done') return
    if (current === 'visiting') {
      cycle = true
      return
    }
    state.set(id, 'visiting')
    for (const dependency of task.dependsOn) visit(dependency)
    state.set(id, 'done')
    ordered.push(task)
  }
  for (const task of tasks) visit(task.id)
  if (!cycle) return ordered
  warnings.push(L(
    '任务依赖存在环，本批按给定顺序执行；建议回到设计阶段修正任务依赖。',
    'The task dependencies contain a cycle, so batches follow the given order. Fix the task dependencies in the design stage.',
  ))
  return [...tasks]
}

export interface BatchOutput {
  batch: TaskBatch
  output: StageOutput
  commit?: string | undefined
}

/**
 * Merge batch outputs into the single repository output the stage expects.
 *
 * Batches are told to return only their own acceptance criteria, so the merge is
 * a union; the strictest status still wins when the model reports an id twice.
 * Everything is tagged with its batch so a reader can tell which call produced
 * which claim.
 */
export function mergeBatchOutputs(items: ReadonlyArray<BatchOutput>, language: HeliosLanguage = 'zh'): StageOutput {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const total = items.length
  const outcomes = new Set(items.map(item => item.output.outcome))
  const outcome = ['needs_clarification', 'failed', 'changes_requested'].find(value => outcomes.has(value))
    ?? items[0]?.output.outcome
    ?? 'completed'

  const criteria = new Map<string, StageOutput['acceptanceCriteria'][number]>()
  for (const { output } of items) {
    for (const criterion of output.acceptanceCriteria) {
      const previous = criteria.get(criterion.id)
      if (!previous) {
        criteria.set(criterion.id, { ...criterion, evidence: [...criterion.evidence] })
        continue
      }
      previous.status = mergeCriterionStatus(previous.status, criterion.status)
      const known = new Set(previous.evidence.map(entry => JSON.stringify(entry)))
      previous.evidence = [...previous.evidence, ...criterion.evidence].filter(entry => !known.has(JSON.stringify(entry))).slice(0, 20)
    }
  }

  const label = (batch: TaskBatch) => batch.tasks.map(task => task.id).join(', ')
  const summary = items
    .map(item => `${L('批次', 'Batch')} ${item.batch.index}/${total}${label(item.batch) ? ` (${label(item.batch)})` : ''}: ${item.output.summary}`)
    .join('\n')
  const artifact = items
    .map(item => `${L(`## 批次 ${item.batch.index}/${total}：${label(item.batch)}`, `## Batch ${item.batch.index}/${total}: ${label(item.batch)}`)}\n\n${item.output.artifact}`)
    .join('\n\n---\n\n')

  return {
    outcome,
    summary: clip(summary, SUMMARY_LIMIT),
    artifact: clip(artifact, ARTIFACT_LIMIT),
    findings: items.flatMap(item => item.output.findings.map(finding => ({
      ...finding,
      message: clip(`[${L('批次', 'batch')} ${item.batch.index}] ${finding.message}`, 2000),
    }))).slice(0, 50),
    checks: items.flatMap(item => item.output.checks.map(check => ({
      ...check,
      name: clip(language === 'zh' ? `${check.name}（批次 ${item.batch.index}）` : `${check.name} (batch ${item.batch.index})`, 200),
    }))).slice(0, 50),
    repositoryPaths: [...new Set(items.flatMap(item => item.output.repositoryPaths))],
    acceptanceCriteria: [...criteria.values()],
  }
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max)
}

export interface BatchProgress {
  index: number
  taskIds: string[]
  commit?: string | undefined
}

/**
 * The per-call section appended to the stage prompt.
 *
 * It states the scope three ways — which tasks to do, what is already done, and
 * what the structured output may contain — because the failure mode of a batched
 * call is redoing or claiming work that belongs to another batch.
 */
export function batchPromptSection(
  batch: TaskBatch,
  total: number,
  completed: ReadonlyArray<BatchProgress>,
  language: HeliosLanguage = 'zh',
  unassignedCriteria: ReadonlyArray<string> = [],
): string {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const lines: string[] = [
    L(`## 本批执行范围（批次 ${batch.index}/${total}）`, `## Scope of this call (batch ${batch.index}/${total})`),
    '',
    L(
      '本次调用只实现下面这些任务。不要重做已完成批次的工作，也不要在结构化输出里声明这些任务之外的验收标准。',
      'Implement only the tasks below in this call. Do not redo work from earlier batches, and do not claim acceptance criteria outside these tasks in the structured output.',
    ),
    '',
  ]
  for (const task of batch.tasks) {
    const criteria = task.acceptance.length ? ` [${task.acceptance.join(', ')}]` : ''
    const ends = task.ends.length
      ? (language === 'zh' ? `（涉及端：${task.ends.join('、')}）` : ` (ends: ${task.ends.join(', ')})`)
      : ''
    lines.push(`- ${task.id}${criteria} ${task.title}${ends}`)
    if (task.detail) lines.push(`  - ${clip(task.detail, 400)}`)
  }
  if (completed.length) {
    lines.push('', L('已完成批次（不要重做）：', 'Already completed batches (do not redo):'))
    for (const item of completed) {
      lines.push(`- ${L('批次', 'batch')} ${item.index}/${total}：${item.taskIds.join(', ')}${item.commit ? ` (${item.commit.slice(0, 8)})` : ''}`)
    }
  }
  lines.push('', L(
    '产物要求：artifact 只写本批内容；acceptanceCriteria 只返回本批任务承接的验收标准。',
    'Artifact: describe only this batch; return only the acceptance criteria discharged by these tasks.',
  ))
  // The shared stage rules tell every call to return the whole baseline. A batch
  // call must not, so the override is stated explicitly instead of left implicit.
  if (unassignedCriteria.length) {
    lines.push('', L(
      `以下验收标准没有映射到任何任务：${unassignedCriteria.join(', ')}。它们不属于其他批次，本批仍必须按 ID 返回状态和已有证据；不要因任务清单漏映射而丢弃它们。`,
      `These acceptance criteria are not mapped to any task: ${unassignedCriteria.join(', ')}. They do not belong to another batch, so this call must still return their status and available evidence by id; never drop them because the task breakdown omitted them.`,
    ))
  }
  lines.push(L(
    '本节覆盖前面“返回基线中全部验收标准 ID”的要求：本批只返回上面这些任务承接的标准，以及显式列出的未映射标准，其它标准留给对应批次。无需回传标准文本，宿主会按 ID 补回基线文本。',
    'This section overrides the earlier rule to return the whole acceptance baseline by id: claim only the criteria the tasks above discharge plus any explicitly listed unmapped criteria, and leave the rest to their own batches. Do not echo criterion text; the host restores the baseline text by id.',
  ))
  return lines.join('\n')
}
