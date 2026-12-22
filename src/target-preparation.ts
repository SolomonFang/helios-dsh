import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { RepositoryTarget, RunSnapshot } from './domain.js'
import { pick, type HeliosLanguage } from './language.js'
import type { RepositoryProfile } from './project-schema.js'
import { deliveryRequirementId } from './delivery.js'
import { createRepositoryTarget, localBranchHead, removeRepositoryTargets } from './isolation.js'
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

async function collectTargets(context: TargetPreparationContext, targets: RepositoryTarget[], selectedPaths?: string[]): Promise<boolean> {
  const { agent, run } = context
  if (!context.canPrepare()) return false
  const prepared = new Map(run.repositoryTargets.map(target => [target.sourcePath, target]))
  if (context.isolationRequired() && run.repositoryTargets.some(target => !target.isolated && !run.originalWorkspaceConsent?.includes(target.sourcePath))) {
    throw new Error('Required isolation has an original workspace without recorded consent.')
  }
  if (prepared.size && !(context.isolationRequired() && selectedPaths?.length)) return true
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
  const branchWarnings: string[] = []
  for (const sourcePath of paths) {
    if (prepared.has(sourcePath)) continue
    let targetBranch = run.baseBranch
    if (run.baseBranch && !(await localBranchHead(sourcePath, run.baseBranch))) {
      const current = await runGitResult(sourcePath, ['symbolic-ref', '--short', '-q', 'HEAD'])
      const checkout = current.ok ? current.stdout.trim() : ''
      if (checkout) {
        targetBranch = checkout
        branchWarnings.push(pick(context.language?.() ?? 'zh',
          `仓库 ${sourcePath} 不存在本地分支 ${run.baseBranch}，已改用该仓当前分支 ${checkout} 切出基线。`,
          `Repository ${sourcePath} has no local branch ${run.baseBranch}; using its checked-out branch ${checkout} as the baseline instead.`,
        ))
      }
    }
    const target = await createRepositoryTarget(sourcePath, run.id, prepared.size + targets.length, context.isolationEnabled(), baselines.get(sourcePath), deliveryRequirementId(run), targetBranch)
    targets.push(target)
    const profile = context.profileFor?.(sourcePath)
    if (profile && (profile.copyIgnored.length || profile.init)) {
      target.setup = await prepareRepositoryTarget(target, profile, context.language?.() ?? 'zh')
    }
    if (!context.canPrepare()) return false
    if (context.isolationRequired() && !target.isolated && !run.originalWorkspaceConsent?.includes(sourcePath)) {
      throw new Error(`Original workspace lacks isolation consent: ${sourcePath}`)
    }
  }
  delete run.isolationBlockId
  delete run.isolationBlockedPaths
  const previousTargets = run.repositoryTargets
  const previousDeliveryState = run.deliveryState
  for (const target of targets) prepared.set(target.sourcePath, target)
  run.repositoryTargets = paths.map(path => prepared.get(path)!)
  if (targets.some(target => target.isolated)) run.deliveryState = 'pending'
  const warnings = [...branchWarnings, ...targets.flatMap(target => target.warning ? [target.warning] : [])]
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
