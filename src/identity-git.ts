import { runGitResult } from './git.js'

export interface BaselineResolution {
  branch?: string
  matches: string[]
  error?: string
}

function stripRemote(ref: string): string {
  if (!ref.startsWith('remotes/')) return ref
  const rest = ref.slice('remotes/'.length)
  const slash = rest.indexOf('/')
  return slash >= 0 ? rest.slice(slash + 1) : rest
}

/**
 * Find the single Git branch named by the candidates.
 *
 * Local branches win over remote ones; two different local branches are
 * ambiguous, so the caller stops and asks instead of guessing.
 */
export async function resolveBaselineBranch(cwd: string, candidates: string[]): Promise<BaselineResolution> {
  if (!candidates.length) return { matches: [] }
  const probe = await runGitResult(cwd, ['rev-parse', '--is-inside-work-tree'])
  if (!probe.ok || probe.stdout.trim() !== 'true') {
    return { matches: [], error: 'not a Git work tree' }
  }
  const matches = new Set<string>()
  let lastError: string | undefined
  for (const candidate of candidates) {
    const result = await runGitResult(cwd, ['branch', '--all', '--list', '--format=%(refname:short)', candidate])
    if (!result.ok) {
      lastError = result.stderr || lastError
      continue
    }
    for (const line of result.stdout.split('\n')) {
      const ref = stripRemote(line.trim())
      if (ref) matches.add(ref)
    }
  }
  const list = [...matches].sort()
  if (list.length === 1) {
    const only = list[0]
    return only ? { branch: only, matches: list } : { matches: list }
  }
  return {
    matches: list,
    ...(lastError ? { error: lastError } : {}),
  }
}

/**
 * Whether the branch is an ancestor of HEAD.
 *
 * Returns undefined when Git cannot answer, so callers keep the run going and
 * report a warning instead of blocking on an infrastructure failure.
 */
export async function isAncestor(cwd: string, branch: string, head = 'HEAD'): Promise<boolean | undefined> {
  const result = await runGitResult(cwd, ['merge-base', '--is-ancestor', branch, head])
  if (result.code === 0) return true
  if (result.code === 1) return false
  return undefined
}
