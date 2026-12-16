/**
 * Default title grammar: er-123456【260100】【APP】标题. Real requirement cards
 * usually put a space or dash between the requirement id and the iteration
 * block (`er-123456 【260100】【APP】标题`), so both separators are accepted.
 */
export const DEFAULT_IDENTITY_PATTERN = '^(?<req>[a-z]+-[0-9]+)[ \\t-]*【(?<iter>[0-9]{6})】【(?<platform>[^】]+)】(?<title>.+)$'

// Real prompts often prefix the requirement title with a label (for example
// `需求单：er-1001 【260100】【APP】标题` or `- 标题：er-1001-【260100】...`).
const EMBEDDED_IDENTITY_PATTERN = /(?<![A-Za-z0-9_-])(?<req>[A-Za-z]+-[0-9]+)[ \t-]*【(?<iter>[0-9]{6})】【(?<platform>[^】\n]+)】(?<title>[^\n]+)/u
// Other requirement prompts spread the identity over two lines: an issue
// number in the header and the iteration/platform/title on a `标题：` line.
const ITERATION_TITLE_PATTERN = /【(?<iter>[0-9]{6})】【(?<platform>[^】\n]+)】(?<title>[^\n]+)/gu
const ISSUE_NUMBER_PATTERN = /(?:^|[^A-Za-z0-9_-])([A-Za-z]{1,5}-[0-9]{3,})(?![A-Za-z0-9_-])/gu

/** Branch names tried in order when mapping the iteration id to a Git baseline. */
export const DEFAULT_BRANCH_PATTERNS = ['master-{iter}-fast', 'master-{iter}', 'release/{iter}']

export interface ParsedIdentity {
  requirementId: string
  iterationId: string
  platform?: string
  title: string
}

/** Requirement-card fields extracted by the dispatching AI before card creation. */
export interface RequirementIdentityInput {
  requirementId?: string
  iterationId?: string
  title?: string
  platform?: string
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

function identityFromGroups(req: string | undefined, iter: string | undefined, platform: string | undefined, title: string): ParsedIdentity | undefined {
  const requirementId = normalizeId(req ?? '')
  const iterationId = (iter ?? '').trim()
  if (!/^[a-z]+-[0-9]+$/u.test(requirementId)) return undefined
  if (!/^[0-9]{6}$/u.test(iterationId)) return undefined
  const trimmedPlatform = platform?.trim()
  const trimmedTitle = title.trim()
  return {
    requirementId,
    iterationId,
    ...(trimmedPlatform ? { platform: trimmedPlatform } : {}),
    title: (trimmedTitle || requirementId).slice(0, 300),
  }
}

/**
 * Validate the structured identity the calling AI extracted from the user's
 * requirement. Text parsing remains a legacy fallback for callers that pass
 * no structured fields at all; a partial structured draft is an error rather
 * than something to guess or silently discard.
 */
export function parseIdentityInput(input: RequirementIdentityInput | undefined): ParsedIdentity | undefined {
  if (!input) return undefined
  const req = input.requirementId?.trim() ?? ''
  const iter = input.iterationId?.trim() ?? ''
  if (!req && !iter) return undefined
  if (!req || !iter) throw new Error('requirement_id and iteration_id must be supplied together')
  const title = input.title?.trim() ?? ''
  if (!title) throw new Error('requirement_title is required when requirement_id and iteration_id are supplied')
  const identity = identityFromGroups(req, iter, input.platform, title)
  if (!identity) throw new Error('requirement_id must look like er-123456 and iteration_id must be 6 digits')
  return identity
}

/**
 * Find the first issue-number token in free text, e.g. `er-1001` in a bug-fix
 * prompt that omits the `er-1001【260100】【APP】标题` title format.
 *
 * The fallback keeps an external lookup working for tasks whose title does not
 * parse; it stays narrow (1-5 letters, at least 3 digits, word boundaries) so
 * branch names such as `master-260100` are not mistaken for an issue number.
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
    const identity = identityFromGroups(groups.req, groups.iter, groups.platform, groups.title ?? trimmed)
    if (identity) return identity
  }
  if (pattern === DEFAULT_IDENTITY_PATTERN) {
    // Accept the default title grammar after a label such as `需求单：`.
    const embedded = EMBEDDED_IDENTITY_PATTERN.exec(text)?.groups
    if (embedded?.req && embedded.iter) {
      const identity = identityFromGroups(embedded.req, embedded.iter, embedded.platform, embedded.title ?? '')
      if (identity) return identity
    }
  }
  const requirementId = labelValue(text, ['需求号', 'Requirement'])
  const iterationId = labelValue(text, ['迭代号', 'Iteration'])
  if (requirementId && iterationId) {
    const firstLine = text.split('\n').map(line => line.trim()).find(Boolean) ?? requirementId
    const identity = identityFromGroups(requirementId, iterationId, undefined, firstLine)
    if (identity) return identity
  }
  if (pattern !== DEFAULT_IDENTITY_PATTERN) return undefined
  // Last resort for cards whose issue number and `【iteration】【platform】标题`
  // are on different lines: only trust the pair when each side is unique.
  const issues = new Set<string>()
  for (const match of text.matchAll(ISSUE_NUMBER_PATTERN)) issues.add(normalizeId(match[1]!))
  const blocks = new Map<string, { iterationId: string; platform: string; title: string }>()
  for (const match of text.matchAll(ITERATION_TITLE_PATTERN)) {
    const iter = match.groups?.iter
    const platform = match.groups?.platform?.trim()
    const title = match.groups?.title?.trim()
    if (!iter || platform === undefined || !title) continue
    blocks.set(`${iter}\0${platform}\0${title}`, { iterationId: iter, platform, title })
  }
  const iterations = new Set([...blocks.values()].map(block => block.iterationId))
  const platforms = new Set([...blocks.values()].map(block => block.platform))
  if (issues.size === 1 && iterations.size === 1 && platforms.size === 1) {
    const block = [...blocks.values()][0]!
    return identityFromGroups([...issues][0], block.iterationId, block.platform, block.title)
  }
  return undefined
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
