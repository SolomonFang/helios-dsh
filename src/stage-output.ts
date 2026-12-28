import { stageOutputSchema, type StageOutput } from './domain.js'
import { OUTPUT_LIMITS } from './output-limits.js'
import type { OutputSchemaScope } from './config.js'

const OUTPUT_ISSUE_LIMIT = 10
const SLUG_ISSUE_PATTERN = /^Use lowercase letters, digits and hyphens/

/** The subset of a zod issue this module renders. */
interface RawIssue {
  path: ReadonlyArray<PropertyKey>
  message: string
  code?: string
  errors?: ReadonlyArray<ReadonlyArray<RawIssue>>
}

/**
 * Expand `invalid_union` issues into their branch failures. A union reports a
 * generic "Invalid input" at the union root, which hides whether a finding has
 * a bad severity or a bad type; the branches carry the actionable message.
 */
function flattenIssues(issues: ReadonlyArray<RawIssue>, prefix: ReadonlyArray<PropertyKey> = []): Array<{ path: ReadonlyArray<PropertyKey>; message: string; code?: string }> {
  return issues.flatMap((issue) => {
    const path = [...prefix, ...issue.path]
    if (issue.code === 'invalid_union' && issue.errors?.length) {
      return flattenIssues(issue.errors.flat(), path)
    }
    return [{ path, message: issue.message, ...(issue.code ? { code: issue.code } : {}) }]
  })
}

/**
 * Render every validation issue, not just the first one, so a single retry can
 * correct the whole structured output at once. The slug rule also gets an
 * explicit hint: the JSON schema subset has no `pattern`, so a rejected slug is
 * otherwise invisible to the model.
 */
export function invalidOutputMessage(issues: ReadonlyArray<RawIssue>): string {
  const seen = new Set<string>()
  const described = flattenIssues(issues)
    .filter((issue) => {
      const key = issue.path.join('.') + '\u0000' + issue.message
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  const lines = described
    .slice(0, OUTPUT_ISSUE_LIMIT)
    .map(issue => `- ${issue.path.join('.') || 'root'}: ${issue.message}`)
  if (described.length > lines.length) lines.push(`- …and ${described.length - lines.length} more`)
  if (described.some(issue => SLUG_ISSUE_PATTERN.test(issue.message))) {
    lines.push('- hint: dimension ids and coverage ends are machine keys, not labels; a Chinese label belongs in the sibling name field.')
  }
  if (described.some(issue => issue.code === 'too_big' && /^acceptanceCriteria\.\d+\.evidence\.\d+\.reference$/.test(issue.path.join('.')))) {
    lines.push(`- hint: evidence.reference is a locator of at most ${OUTPUT_LIMITS.evidenceReference} characters; keep a file, command or short artifact id, and put stdout/stderr/logs in checks.output or artifact.`)
  }
  return ['Agent returned invalid output:', ...lines].join('\n')
}

/** Remove one surrounding Markdown fence from a final reply, when present. */
function unfence(text: string): string {
  const match = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text)
  return match?.[1]?.trim() ?? text
}

/** First balanced JSON object in a reply, ignoring braces inside strings. */
function firstJsonObject(text: string): string | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const char = text.charAt(index)
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return undefined
}

/**
 * Parse a stage's final assistant reply. DSH 0.4 no longer returns a
 * `structured` result, so the prompt asks the child to finish with one JSON
 * object and the host extracts that object from the final message. A direct
 * parse is preferred; a single surrounding Markdown fence and trailing prose
 * are tolerated so a formatting slip does not discard otherwise valid work.
 */
export function parseOutputText(text: string, outcomes: string[], scope: OutputSchemaScope = {}): StageOutput {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('Agent returned no structured output.')
  const candidates = [trimmed]
  const unfenced = unfence(trimmed)
  if (unfenced !== trimmed) candidates.push(unfenced)
  const object = firstJsonObject(trimmed)
  if (object && !candidates.includes(object)) candidates.push(object)
  let value: unknown
  let parseFailure: string | undefined
  for (const candidate of candidates) {
    try {
      value = JSON.parse(candidate)
      parseFailure = undefined
      break
    } catch (error) {
      parseFailure = error instanceof Error ? error.message : String(error)
    }
  }
  if (parseFailure !== undefined) throw new Error(`Agent returned invalid JSON: ${parseFailure}`)
  return parseOutput(value, outcomes, scope)
}

/**
 * Parse one stage's structured output, rejecting an outcome the stage does not
 * allow. Validation problems are reported together rather than one per attempt.
 */
export function parseOutput(value: unknown, outcomes: string[], scope: OutputSchemaScope = {}): StageOutput {
  if (!value || typeof value !== 'object') throw new Error('Agent returned no structured output.')
  const fields = value as Record<string, unknown>
  if (scope.contract === false && fields.contract !== undefined) {
    throw new Error('Agent returned invalid output:\n- contract: only the requirements stage may return contract; later stages must use the upstream dimensions and values in the artifact instead.')
  }
  if (scope.design === false) {
    const designFields = ['coverage', 'interfaces', 'tasks'].filter(field => fields[field] !== undefined)
    if (designFields.length) {
      throw new Error(`Agent returned invalid output:\n- ${designFields.join(', ')}: only the design stage may return coverage, interfaces or tasks.`)
    }
  }
  if (scope.review === false && fields.gaps !== undefined) {
    throw new Error('Agent returned invalid output:\n- gaps: only a review stage may return gaps; report problems through findings and leave rework planning to the review.')
  }
  const parsed = stageOutputSchema.safeParse(value)
  if (!parsed.success) throw new Error(invalidOutputMessage(parsed.error.issues))
  const missingEvidence = parsed.data.findings.flatMap((finding, index) => {
    if (finding.severity === 'info') return []
    const issues: string[] = []
    if (!finding.code?.trim()) issues.push(`- findings.${index}.code: non-info findings must include an exact source, configuration, document or error excerpt.`)
    if (!finding.file?.trim()) issues.push(`- findings.${index}.file: non-info findings need a source file or a concrete document/configuration locator.`)
    if (scope.review === true && !finding.line) issues.push(`- findings.${index}.line: review findings need the exact source line so users can locate the problem.`)
    return issues
  })
  if (missingEvidence.length) throw new Error(['Agent returned invalid output:', ...missingEvidence].join('\n'))
  if (!outcomes.includes(parsed.data.outcome)) {
    throw new Error(`Agent returned an invalid outcome: ${parsed.data.outcome}`)
  }
  return parsed.data
}
