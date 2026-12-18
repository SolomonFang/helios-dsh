import type { CheckFinding } from './checks.js'
import type { Coverage, PlanTask } from './domain.js'
import { pick, type HeliosLanguage } from './language.js'

/**
 * Coherence of the design's task breakdown.
 *
 * The breakdown is what makes a delivery reviewable in pieces, so the host
 * checks the two properties prose cannot guarantee: every acceptance criterion
 * is discharged by some task, and the dependency graph is actually walkable.
 * The checks are decidable from the structured fields alone and cost no model
 * call.
 */
export interface PlanTaskInput {
  tasks: ReadonlyArray<PlanTask>
  acceptanceCriteria: ReadonlyArray<{ id: string }>
  /** Design coverage matrix; its `change` ends must show up in some task. */
  coverage?: Coverage | undefined
  /** Repositories this run may change; a task may not name any other. */
  repositories?: ReadonlyArray<string> | undefined
}

const MAX_FINDINGS = 20

/** Report task breakdowns that cannot be executed or cannot cover the baseline. */
export function checkPlanTasks(input: PlanTaskInput, language: HeliosLanguage = 'zh'): CheckFinding[] {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const findings: CheckFinding[] = []
  const push = (severity: CheckFinding['severity'], message: string) => {
    if (findings.length < MAX_FINDINGS) findings.push({ severity, message })
  }

  const tasks = input.tasks
  if (!tasks.length) {
    push('high', L(
      '设计没有给出任务分解，开发阶段无法按项执行与返工。',
      'The design returned no task breakdown, so development cannot run or rework in pieces.',
    ))
    return findings
  }

  const ids = tasks.map(task => task.id)
  const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))]
  if (duplicates.length) {
    push('high', L(
      `任务 ID 重复：${duplicates.slice(0, 5).join('、')}。后续阶段无法区分这些任务。`,
      `Duplicate task IDs: ${duplicates.slice(0, 5).join(', ')}. Later stages cannot tell these tasks apart.`,
    ))
  }

  const known = new Map(tasks.map(task => [task.id, task]))
  const baseline = [...new Set(input.acceptanceCriteria.map(criterion => criterion.id))]
  const covered = new Set(tasks.flatMap(task => task.acceptance))
  const uncovered = baseline.filter(id => !covered.has(id))
  if (uncovered.length) {
    push('high', L(
      `${uncovered.length} 条验收标准没有任何任务承接：${uncovered.slice(0, 5).join('、')}${uncovered.length > 5 ? ` 等 ${uncovered.length} 条` : ''}。`,
      `${uncovered.length} acceptance criteria are not discharged by any task: ${uncovered.slice(0, 5).join(', ')}${uncovered.length > 5 ? ` and ${uncovered.length} in total` : ''}.`,
    ))
  }

  const baselineSet = new Set(baseline)
  for (const task of tasks) {
    const unknown = task.acceptance.filter(id => !baselineSet.has(id))
    if (unknown.length) {
      push('medium', L(
        `任务 ${task.id} 引用了验收基线里不存在的标准：${unknown.slice(0, 3).join('、')}。`,
        `Task ${task.id} cites acceptance criteria that are not in the baseline: ${unknown.slice(0, 3).join(', ')}.`,
      ))
    }
  }

  const changedEnds = (input.coverage?.cells ?? []).filter(cell => cell.decision === 'change').map(cell => cell.end)
  const taskEnds = new Set(tasks.flatMap(task => task.ends))
  const unassignedEnds = [...new Set(changedEnds)].filter(end => !taskEnds.has(end))
  if (unassignedEnds.length) {
    push('medium', L(
      `改动面声明要改的端没有任何任务承接：${unassignedEnds.slice(0, 5).join('、')}。`,
      `No task covers these ends that the impact map marks as changed: ${unassignedEnds.slice(0, 5).join(', ')}.`,
    ))
  }

  const allowedRepositories = input.repositories?.length ? new Set(input.repositories) : undefined
  for (const task of tasks) {
    if (!task.repository || !allowedRepositories || allowedRepositories.has(task.repository)) continue
    push('medium', L(
      `任务 ${task.id} 指向的仓库不在本次改动目标内：${task.repository}。`,
      `Task ${task.id} points at a repository that is not a change target of this run: ${task.repository}.`,
    ))
  }

  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.id) {
        push('high', L(`任务 ${task.id} 依赖自己。`, `Task ${task.id} depends on itself.`))
        continue
      }
      if (!known.has(dependency)) {
        push('high', L(`任务 ${task.id} 依赖不存在的任务 ${dependency}。`, `Task ${task.id} depends on unknown task ${dependency}.`))
      }
    }
  }

  const cycle = findCycle(tasks)
  if (cycle) {
    push('high', L(
      `任务依赖存在环：${cycle.join(' → ')}。`,
      `The task dependencies contain a cycle: ${cycle.join(' -> ')}.`,
    ))
  }

  return findings
}

/** Return one dependency cycle as an id path, or undefined when the graph is acyclic. */
export function findCycle(tasks: ReadonlyArray<PlanTask>): string[] | undefined {
  const graph = new Map(tasks.map(task => [task.id, task.dependsOn.filter(dependency => dependency !== task.id)]))
  const visiting = new Set<string>()
  const done = new Set<string>()
  const stack: string[] = []

  const walk = (id: string): string[] | undefined => {
    if (done.has(id)) return undefined
    if (visiting.has(id)) {
      const start = stack.indexOf(id)
      return [...stack.slice(start), id]
    }
    visiting.add(id)
    stack.push(id)
    for (const dependency of graph.get(id) ?? []) {
      if (!graph.has(dependency)) continue
      const found = walk(dependency)
      if (found) return found
    }
    stack.pop()
    visiting.delete(id)
    done.add(id)
    return undefined
  }

  for (const id of graph.keys()) {
    const found = walk(id)
    if (found) return found
  }
  return undefined
}
