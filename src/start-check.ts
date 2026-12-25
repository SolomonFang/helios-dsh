import type { WorkspaceBranchesState, WorkspaceDiagnostics } from './start-check-schema.js'
import type { ResolvedConfig } from './domain.js'
import { runGitResult } from './git.js'
import { normalizeBaseBranch } from './isolation.js'

type Integration = WorkspaceDiagnostics['integrations'][number]

export function diagnoseWorkspace(config: ResolvedConfig): WorkspaceDiagnostics {
  const review = (...surfaces: string[]) => config.untrusted.some(item => surfaces.includes(item.surface))
  const state = (enabled: boolean, complete: boolean, surfaces: string[]): Integration['state'] => {
    if (review(...surfaces)) return 'review'
    if (!enabled) return 'disabled'
    return complete ? 'configured' : 'invalid'
  }
  const publishReview = review('publish.cli')
  return {
    node: process.version,
    dshRemote: 'ready',
    sandbox: 'unverified',
    untrustedCount: config.untrusted.length,
    integrations: [
      { id: 'requirementCard', state: state(config.identity.cardCheck.enabled, config.identity.cardCheck.command.length > 0, ['identity.cardCheck.command', 'identity.cardCheck.project']) },
      { id: 'requirementsPackage', state: state(config.spec.enabled, Boolean(config.spec.cli), ['spec.cli']) },
      { id: 'externalFacts', state: state(config.context.enabled, config.context.command.length > 0, ['context.command', 'context.cwd', 'context.project']) },
      { id: 'interfacePublish', state: publishReview ? 'review' : config.publish.mode === 'off' ? 'disabled' : config.publish.mode === 'preview' ? 'preview' : 'configured' },
    ],
  }
}

/** A point-in-time hint, never an authorization. Do not run intake, discovery,
 * external commands, or a checkout just because the composer was mounted. */
export async function checkWorkspace(input: Pick<WorkspaceBranchesState, 'workspace' | 'checkedBranch' | 'isolation' | 'configuration' | 'diagnostics'>): Promise<WorkspaceBranchesState> {
  const { workspace, checkedBranch, isolation } = input
  const git = (...args: string[]) => runGitResult(workspace, args, { timeoutMs: 5000, noLazyFetch: true, allowAbsentRef: true })
  const result: WorkspaceBranchesState = { ...input, repository: null, currentBranch: null, branches: [], truncated: false, baseline: 'unknown' }
  const root = await git('rev-parse', '--show-toplevel')
  if (!root.ok || !root.stdout.trim()) return result
  result.repository = root.stdout.trimEnd()
  const valid = checkedBranch && normalizeBaseBranch(checkedBranch) === checkedBranch
  const [head, list, tip] = await Promise.all([
    git('symbolic-ref', '-q', 'HEAD'),
    git('for-each-ref', '--format=%(refname:strip=2)', '--count=501', 'refs/heads'),
    // A truncated picker, a same-named tag or an unborn HEAD cannot establish a baseline.
    valid ? git('rev-parse', '--verify', '--quiet', `refs/heads/${checkedBranch}^{commit}`) : undefined,
  ])
  if (!list.ok) throw new Error('Local branch list unavailable')
  const names = list.stdout.split('\n').filter(Boolean)
  result.truncated = names.length > 500
  result.branches = names.slice(0, 500).filter(name => name.length <= 200 && normalizeBaseBranch(name) === name)
  const current = head.ok && head.stdout.startsWith('refs/heads/') ? head.stdout.trim().slice('refs/heads/'.length) : null
  result.currentBranch = current
  if (current && !result.branches.includes(current) && current.length <= 200 && normalizeBaseBranch(current) === current) {
    const exists = await git('rev-parse', '--verify', '--quiet', `refs/heads/${current}^{commit}`)
    if (exists.ok) result.branches.unshift(current)
  }
  if (tip?.ok && tip.stdout.trim()) {
    if (isolation !== 'off' || current === checkedBranch) result.baseline = 'verified'
    else if (head.ok || (head.code === 1 && !head.stderr)) result.baseline = 'mismatch'
  } else if (tip?.code === 1 && !tip.stderr && !list.stderr) {
    result.baseline = 'missing'
  }
  return result
}
