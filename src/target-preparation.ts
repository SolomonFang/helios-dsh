import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { RepositoryTarget, RunSnapshot } from './domain.js'
import { pick, type HeliosLanguage } from './language.js'
import type { RepositoryProfile } from './project-schema.js'
import { deliveryRequirementId } from './delivery.js'
import { BaselineChangedError, createRepositoryTarget, localBranchHead, normalizeBaseBranch } from './isolation.js'
import { runGitResult } from './git.js'
import { prepareRepositoryTarget } from './target-setup.js'
import { normalizeRepositoryPath, pathCovers } from './repository.js'
import { captureWorkspaceBaseline } from './revision.js'

export interface TargetPreparationContext {
  agent: Agent
  run: RunSnapshot
  canPrepare: () => boolean
  workspace: () => string
  isolationEnabled: () => boolean
  isolationRequired: () => boolean
  profileFor?: (sourcePath: string) => RepositoryProfile | undefined
  withBootstrapLease?: <T>(sourcePath: string, operation: () => Promise<T>) => Promise<T>
  language?: () => HeliosLanguage
  save: () => void
  cleanup: (targets: RepositoryTarget[]) => Promise<void>
}

export function primaryRepositoryTarget(run: RunSnapshot, workspace: string): RepositoryTarget {
  const primary = run.repositoryDiscovery?.repositories.find(repository => repository.primary)
  const sourcePath = primary?.path ?? workspace
  return { sourcePath, path: sourcePath, isolated: false, ...(run.baseRevision ? { baseRevision: run.baseRevision } : {}) }
}

export async function prepareRunTargets(context: TargetPreparationContext, selectedPaths?: string[]): Promise<boolean> {
  const targets: RepositoryTarget[] = []
  try {
    return await collectTargets(context, targets, selectedPaths).finally(async () => {
      // Committed targets have been transferred to the run and cleared from this list.
      if (targets.length) await context.cleanup(targets)
    })
  } catch (error) {
    if (context.canPrepare()) throw error
    return false
  }
}

/** Only an index into the exact persisted prompt can authorize a different branch. */
export function confirmBaseline(run: RunSnapshot, feedback?: string): void {
  const block = run.baselineBlock
  if (!block || run.status !== 'paused' || run.baseBranch !== block.requested) throw new Error('Stale baseline confirmation. Refresh the current run.')
  if (feedback !== `--refresh-baseline ${block.id}`) {
    const match = /^--baseline (\S+) ([1-9]\d*)$/.exec(feedback ?? '')
    const choice = match?.[1] === block.id ? block.choices[Number(match[2]) - 1] : undefined
    if (!choice) throw new Error('Stale or invalid baseline confirmation. Use the current --baseline or --refresh-baseline command shown in /helios status.')
    run.baselineDecisions ??= []
    run.baselineDecisions.push({ sourcePath: block.sourcePath, requested: block.requested, ...choice, source: 'human', confirmedAt: new Date().toISOString() })
  }
  delete run.baselineBlock
}

async function pauseForBaseline(context: TargetPreparationContext, sourcePath: string, requested: string, changed: boolean): Promise<false> {
  const refs = await runGitResult(sourcePath, ['for-each-ref', '--format=%(objectname) %(refname:strip=2)', 'refs/heads/'])
  if (!context.canPrepare()) return false
  const choices = refs.stdout.split('\n').flatMap(line => {
    const [head, branch] = line.split(' ')
    return head && branch && normalizeBaseBranch(branch) === branch && !/^helios[-/]/.test(branch) ? [{ branch, head }] : []
  })
  const { run } = context
  const id = randomUUID()
  run.baselineBlock = { id, sourcePath, requested, reason: changed ? 'changed' : 'missing', choices }
  run.status = 'paused'
  run.error = pick(context.language?.() ?? 'zh',
    `${sourcePath}：${changed ? '已确认的分支提交发生变化' : `缺少本地分支 ${requested}`}，请重新检查并选择本次基线。`,
    `${sourcePath}: ${changed ? 'confirmed branch tip changed' : `local branch ${requested} is missing`}. Review and choose a baseline for this run.`)
  context.save()
  return false
}

async function collectTargets(context: TargetPreparationContext, targets: RepositoryTarget[], selectedPaths?: string[]): Promise<boolean> {
  const { run } = context
  if (!context.canPrepare()) return false
  const prepared = new Map(run.repositoryTargets.map(target => [target.sourcePath, target]))
  if (context.isolationRequired() && run.repositoryTargets.some(target => !target.isolated && !run.originalWorkspaceConsent?.includes(target.sourcePath))) {
    throw new Error('Required isolation has an original workspace without recorded consent.')
  }
  if (prepared.size && !selectedPaths?.length) return true
  const primary = primaryRepositoryTarget(run, context.workspace())
  const primaryPath = await normalizeRepositoryPath(primary.sourcePath, context.workspace())
  const available = [...new Set([...(run.repositoryDiscovery?.repositories.map(repository => repository.path) ?? []), primaryPath])]
  const requested = selectedPaths?.length ? [...new Set(selectedPaths)] : [primary.sourcePath]
  const paths: string[] = []
  for (const path of requested) {
    const normalized = await normalizeRepositoryPath(path, context.workspace())
    if (!context.canPrepare()) return false
    // Prefer an exact repository match, then the most specific containing root
    // so a nested repository is never widened to its parent checkout.
    const match = available.find(root => root === normalized)
      ?? available.filter(root => pathCovers(root, normalized)).sort((left, right) => right.length - left.length)[0]
    if (!match) throw new Error(`Requirements selected an undiscovered or unauthorized repository: ${path}`)
    if (!paths.includes(match)) paths.push(match)
  }
  // A custom requirements agent may have written in its initial checkout. Never
  // silently drop that worktree or run later stages against a discarded selection.
  if ([...prepared.keys()].some(path => !paths.includes(path))) {
    throw new Error('The requirements agent selected repositories that exclude its prepared workspace. Use the read-only requirements preset to select a different workspace and start a new run.')
  }
  const baselines = new Map<string, ReturnType<typeof captureWorkspaceBaseline>>()
  if (context.isolationRequired()) {
    const blocked: string[] = []
    for (const path of paths) {
      if (prepared.has(path)) continue
      const check = captureWorkspaceBaseline(path)
      baselines.set(path, check)
      const baseline = await check
      if (!context.canPrepare()) return false
      if ((!baseline?.revision || baseline.dirty) && !run.originalWorkspaceConsent?.includes(path)) blocked.push(path)
    }
    if (blocked.length) {
      run.isolationBlockId = randomUUID()
      run.isolationBlockedPaths = blocked
      run.status = 'paused'
      run.error = `Worktree isolation requires a clean Git baseline. Blocked directories:\n${blocked.join('\n')}\nCommit or clean pending changes. For a directory without Git HEAD, initialize Git if needed and create its first commit. Then retry isolation with /helios resume --run ${run.id}\nTo allow this run to write to the listed original directories, enter:\n/helios resume --run ${run.id} --allow-original ${run.isolationBlockId}`
      context.save()
      return false
    }
  }
  delete run.isolationBlockId
  delete run.isolationBlockedPaths
  // Resolve ALL repositories before creating any new worktree or running setup.
  const selections = new Map<string, { branch: string; head: string }>()
  for (const sourcePath of paths) {
    if (!run.baseBranch || prepared.has(sourcePath) || sourcePath === primaryPath) continue
    const decision = run.baselineDecisions?.findLast(item => item.sourcePath === sourcePath && item.requested === run.baseBranch)
    const tip = await localBranchHead(sourcePath, decision?.branch ?? run.baseBranch)
    if (!context.canPrepare()) return false
    if (decision) {
      if (tip !== decision.head) return pauseForBaseline(context, sourcePath, run.baseBranch, true)
      selections.set(sourcePath, decision)
    } else if (!tip) {
      // A plain folder has no branch to choose. Keep the original-workspace consent gate.
      const baseline = await (baselines.get(sourcePath) ?? captureWorkspaceBaseline(sourcePath))
      if (!context.canPrepare()) return false
      if (baseline?.revision) return pauseForBaseline(context, sourcePath, run.baseBranch, false)
    }
  }
  for (const sourcePath of paths) {
    if (prepared.has(sourcePath)) continue
    const selected = selections.get(sourcePath)
    const targetBranch = selected?.branch ?? run.baseBranch
    if (!context.canPrepare()) return false
    let target: RepositoryTarget
    try {
      const create = () => createRepositoryTarget(sourcePath, run.id, prepared.size + targets.length, context.isolationEnabled(), baselines.get(sourcePath), deliveryRequirementId(run), targetBranch, selected?.head)
      target = context.withBootstrapLease
        ? await context.withBootstrapLease(sourcePath, create)
        : await create()
    } catch (error) {
      if (error instanceof BaselineChangedError && run.baseBranch) return pauseForBaseline(context, sourcePath, run.baseBranch, true)
      throw error
    }
    targets.push(target)
    if (!context.canPrepare()) return false
    if (selected && run.baseBranch && await localBranchHead(sourcePath, selected.branch) !== selected.head) {
      return pauseForBaseline(context, sourcePath, run.baseBranch, true)
    }
    if (!context.canPrepare()) return false
    const profile = context.profileFor?.(sourcePath)
    if (profile && (profile.copyIgnored.length || profile.init)) {
      const prepare = () => prepareRepositoryTarget(target, profile, context.language?.() ?? 'zh')
      target.setup = context.withBootstrapLease
        ? await context.withBootstrapLease(sourcePath, prepare)
        : await prepare()
    }
    if (!context.canPrepare()) return false
    if (context.isolationRequired() && !target.isolated && !run.originalWorkspaceConsent?.includes(sourcePath)) {
      throw new Error(`Original workspace lacks isolation consent: ${sourcePath}`)
    }
  }
  const previousTargets = run.repositoryTargets
  const previousDeliveryState = run.deliveryState
  for (const target of targets) prepared.set(target.sourcePath, target)
  run.repositoryTargets = paths.map(path => prepared.get(path)!)
  if (targets.some(target => target.isolated)) run.deliveryState = 'pending'
  const warnings = targets.flatMap(target => target.warning ? [target.warning] : [])
  if (run.preflight && warnings.length) run.preflight.warnings = [...new Set([...run.preflight.warnings, ...warnings])]
  try {
    context.save()
  } catch (error) {
    // Keep the in-memory snapshot consistent with the failed write so a retry
    // does not reuse worktrees that the outer finally is about to remove.
    run.repositoryTargets = previousTargets
    if (previousDeliveryState === undefined) delete run.deliveryState
    else run.deliveryState = previousDeliveryState
    throw error
  }
  targets.length = 0
  return true
}
