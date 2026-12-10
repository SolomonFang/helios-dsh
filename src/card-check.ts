import type { CardCheckSettings } from './domain.js'
import { runProcess } from './exec.js'
import type { ParsedIdentity } from './identity.js'

export interface CardCheckResult {
  ok: boolean
  issueNumber?: string
  title?: string
  project?: string
  status?: string
  priority?: string
  body?: string
  mismatch?: boolean
  mismatchReason?: string
  error?: string
}

function expand(command: string[], identity: ParsedIdentity, project: string): string[] {
  return command.map(part => part.replaceAll('{reqId}', identity.requirementId).replaceAll('{project}', project))
}

/**
 * Run the configured external card check.
 *
 * The plugin ships no protocol knowledge: `identity.cardCheck.command` is an
 * argv template (`{reqId}` and `{project}` are substituted) that must print a
 * JSON object with `ok: true` and a `detail` object on success.
 */
export async function checkRequirementCard(
  identity: ParsedIdentity,
  settings: CardCheckSettings,
): Promise<CardCheckResult> {
  if (settings.command.length === 0) {
    return { ok: false, error: 'identity.cardCheck.command is empty' }
  }
  const [command, ...args] = expand(settings.command, identity, settings.project)
  if (!command) return { ok: false, error: 'identity.cardCheck.command is empty' }
  const outcome = await runProcess(command, args, settings.timeoutMs)
  if (!outcome.ok && !outcome.stdout.trim()) {
    return { ok: false, error: outcome.error ? outcome.error + ': ' + outcome.stderr.trim() : outcome.stderr.trim() || 'card check failed' }
  }
  let payload: unknown
  try {
    payload = JSON.parse(outcome.stdout)
  } catch {
    return { ok: false, error: 'card check returned non-JSON output: ' + outcome.stdout.slice(0, 200) }
  }
  const record = payload as {
    ok?: unknown
    message?: unknown
    resolved?: { project?: { projectCode?: unknown } }
    detail?: { issueNumber?: unknown; summary?: unknown; title?: unknown; status?: unknown; priority?: unknown; body?: unknown; textContent?: unknown }
  }
  if (!outcome.ok || record.ok !== true) {
    const message = typeof record.message === 'string' ? record.message : outcome.stderr.trim() || 'card check rejected the lookup'
    return { ok: false, error: message }
  }
  const detail = record.detail ?? {}
  const title = typeof detail.title === 'string' ? detail.title : (typeof detail.summary === 'string' ? detail.summary : '')
  const projectCode = record.resolved?.project?.projectCode
  const iterationInTitle = /【([0-9]{6})】/u.exec(title)?.[1]
  const reasons: string[] = []
  if (!titlesMatch(identity.title, title)) reasons.push('title')
  if (iterationInTitle && iterationInTitle !== identity.iterationId) reasons.push('iteration')
  return {
    ok: true,
    issueNumber: typeof detail.issueNumber === 'string' ? detail.issueNumber : identity.requirementId,
    title,
    project: typeof projectCode === 'string' ? projectCode : settings.project,
    ...(typeof detail.status === 'string' ? { status: detail.status } : {}),
    ...(typeof detail.priority === 'string' ? { priority: detail.priority } : {}),
    ...(typeof detail.body === 'string' ? { body: detail.body.slice(0, 20000) } : typeof detail.textContent === 'string' ? { body: detail.textContent.slice(0, 20000) } : {}),
    mismatch: reasons.length > 0,
    ...(reasons.length ? { mismatchReason: reasons.join(',') } : {}),
  }
}

/** Compare titles ignoring whitespace, brackets and separator punctuation. */
export function titlesMatch(left: string, right: string): boolean {
  const normalize = (value: string) => value.replace(/[\s\u3000【】\[\]（）()，,。.、;；:：\-—]/gu, '').toLowerCase()
  const a = normalize(left)
  const b = normalize(right)
  if (!a || !b) return true
  return a === b || a.includes(b) || b.includes(a)
}
