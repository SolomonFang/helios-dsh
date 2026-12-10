/** Default title grammar: er-123456【270115】【APP】标题. */
export const DEFAULT_IDENTITY_PATTERN = '^(?<req>[a-z]+-[0-9]+)-?【(?<iter>[0-9]{6})】【(?<platform>[^】]+)】(?<title>.+)$'

/** Branch names tried in order when mapping the iteration id to a Git baseline. */
export const DEFAULT_BRANCH_PATTERNS = ['master-{iter}-fast', 'master-{iter}', 'release/{iter}']

export interface ParsedIdentity {
  requirementId: string
  iterationId: string
  platform?: string
  title: string
}

export interface IdentityConfig {
  require: boolean
  titlePattern: string
  branchPatterns: string[]
  baseline: 'off' | 'warn' | 'block'
}

const NAMED_GROUP = /\(\?<([A-Za-z][A-Za-z0-9_]*)>/g
const REQUIRED_GROUPS = ['req', 'iter'] as const

/**
 * Compile a user-supplied title pattern.
 *
 * Only the named groups matter: req and iter are required, platform and title
 * are optional. A pattern that cannot be compiled, or that omits a required
 * group, is a configuration error rather than a runtime surprise.
 */
export function compileIdentityPattern(pattern: string): RegExp {
  let expression: RegExp
  try {
    expression = new RegExp(pattern, 'u')
  } catch (error) {
    throw new Error('Invalid identity.titlePattern: ' + (error instanceof Error ? error.message : String(error)))
  }
  const groups = new Set([...pattern.matchAll(NAMED_GROUP)].map(match => match[1]).filter((name): name is string => Boolean(name)))
  const missing = REQUIRED_GROUPS.filter(name => !groups.has(name))
  if (missing.length) {
    throw new Error('Invalid identity.titlePattern: missing named group(s) ' + missing.join(', '))
  }
  return expression
}

function normalizeId(value: string): string {
  return value.trim().toLowerCase()
}

function labelValue(text: string, labels: string[]): string | undefined {
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    for (const label of labels) {
      if (!line.startsWith(label)) continue
      const rest = line.slice(label.length).replace(/^[：:]\s*/, '').trim()
      const value = rest.split(/[\s，,。;；]/u)[0]
      if (value) return value
    }
  }
  return undefined
}

/**
 * Find the first issue-number token in free text, e.g. `er-210869` in a bug-fix
 * prompt that omits the `er-210869【270115】【APP】标题` title format.
 *
 * The fallback keeps an external lookup working for tasks whose title does not
 * parse; it stays narrow (1-5 letters, at least 3 digits, word boundaries) so
 * branch names such as `master-270115` are not mistaken for an issue number.
 */
export function findIssueNumber(text: string): string | undefined {
  const match = /(?:^|[^A-Za-z0-9_-])([A-Za-z]{1,5}-[0-9]{3,})(?![A-Za-z0-9_-])/u.exec(text.slice(0, 500))
  return match?.[1]
}

/**
 * Parse the requirement identity from the task title, or from explicit
 * `需求号：` / `迭代号：` lines when the configured title pattern does not match.
 */
export function parseRequirementIdentity(text: string, pattern: string = DEFAULT_IDENTITY_PATTERN): ParsedIdentity | undefined {
  const expression = compileIdentityPattern(pattern)
  for (const raw of text.split('\n')) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const groups = expression.exec(trimmed)?.groups
    if (!groups?.req || !groups.iter) continue
    const platform = groups.platform?.trim()
    const title = (groups.title ?? trimmed).trim()
    if (!/^[a-z]+-[0-9]+$/u.test(normalizeId(groups.req))) continue
    if (!/^[0-9]{6}$/u.test(groups.iter.trim())) continue
    return {
      requirementId: normalizeId(groups.req),
      iterationId: groups.iter.trim(),
      ...(platform ? { platform } : {}),
      title: title.slice(0, 300),
    }
  }
  const requirementId = labelValue(text, ['需求号', 'Requirement'])
  const iterationId = labelValue(text, ['迭代号', 'Iteration'])
  if (!requirementId || !iterationId) return undefined
  if (!/^[a-z]+-[0-9]+$/u.test(normalizeId(requirementId))) return undefined
  if (!/^[0-9]{6}$/u.test(iterationId)) return undefined
  const firstLine = text.split('\n').map(line => line.trim()).find(Boolean) ?? requirementId
  return {
    requirementId: normalizeId(requirementId),
    iterationId,
    title: firstLine.slice(0, 300),
  }
}

/** Human-readable identity label, used in prompts, summaries and the card. */
export function identityLabel(identity: ParsedIdentity): string {
  const parts = [identity.requirementId, identity.iterationId]
  if (identity.platform) parts.push(identity.platform)
  return parts.join(' · ')
}

/** Replace {reqId} / {iter} tokens and drop duplicate or empty patterns. */
export function expandBranchCandidates(identity: ParsedIdentity, patterns: string[]): string[] {
  const seen = new Set<string>()
  for (const pattern of patterns) {
    const branch = pattern
      .replaceAll('{reqId}', identity.requirementId)
      .replaceAll('{req}', identity.requirementId)
      .replaceAll('{iter}', identity.iterationId)
      .replaceAll('{iteration}', identity.iterationId)
      .trim()
    if (branch) seen.add(branch)
  }
  return [...seen]
}

