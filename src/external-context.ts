import type { ContextConfig, ExternalContext } from './domain.js'
import { runProcess } from './exec.js'
import { pick, type HeliosLanguage } from './language.js'

/** Fields rendered in a stable order when the payload carries them. */
const FIELDS: Array<{ keys: string[]; zh: string; en: string }> = [
  { keys: ['title', 'summary'], zh: '标题', en: 'Title' },
  { keys: ['issueNumber'], zh: '单号', en: 'Issue' },
  { keys: ['projectName', 'projectCode'], zh: '项目', en: 'Project' },
  { keys: ['status'], zh: '状态', en: 'Status' },
  { keys: ['priority'], zh: '优先级', en: 'Priority' },
  { keys: ['environment'], zh: '环境', en: 'Environment' },
  { keys: ['assigneeName', 'assignee'], zh: '处理人', en: 'Assignee' },
  { keys: ['creatorName', 'creator'], zh: '提报人', en: 'Reporter' },
  { keys: ['creationTimeBeijing', 'creationTime', 'createdAt'], zh: '创建时间', en: 'Created' },
  { keys: ['parentIssueNum', 'parent'], zh: '父需求', en: 'Parent' },
]

const BODY_KEYS = ['body', 'textContent', 'description', 'content']

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function firstString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

function commentLine(comment: unknown, separator: string): string | undefined {
  if (typeof comment === 'string') return comment.trim() || undefined
  if (!isRecord(comment)) return undefined
  // Comments are rendered as single bullets; keep their internal line breaks
  // from splitting the list.
  const text = firstString(comment, ['content', 'text', 'message', 'body'])?.replace(/\s*\n+\s*/g, ' ').trim()
  if (!text) return undefined
  const author = firstString(comment, ['userName', 'author', 'creator', 'user'])
  return author ? author + separator + text : text
}

/**
 * Render an external lookup payload as reference text for a stage prompt.
 *
 * The shape is deliberately tolerant: the RDC script's `detail` object maps to
 * labelled lines, comments to bullets, image URLs to a count (the host lookup
 * does not download them), and anything unknown keeps its key so no fact is silently
 * dropped. The result is capped at `limit` characters.
 */
export function renderExternalContext(payload: unknown, language: HeliosLanguage, limit: number): string {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const separator = language === 'zh' ? '：' : ': '
  if (!isRecord(payload)) return String(payload ?? '').slice(0, limit)
  const nested = [payload.detail, payload.data, payload.issue, payload.record].find(isRecord)
  const record = nested ?? payload
  const lines: string[] = []
  const consumed = new Set<string>(['ok', 'message', 'detail', 'data', 'issue', 'record', 'resolved', 'downloaded_images'])

  for (const field of FIELDS) {
    field.keys.forEach(key => consumed.add(key))
    const value = firstString(record, field.keys)
    if (value) lines.push(L(field.zh, field.en) + separator + value)
  }

  for (const key of BODY_KEYS) {
    consumed.add(key)
    const body = typeof record[key] === 'string' ? record[key].trim() : ''
    if (body) {
      lines.push('', L('正文', 'Body') + separator, body)
      break
    }
  }

  const comments = [record.comments, record.commentList].find(Array.isArray)
  if (Array.isArray(comments)) {
    const rendered = comments.map(comment => commentLine(comment, separator)).filter((line): line is string => Boolean(line))
    if (rendered.length) lines.push('', L('评论', 'Comments') + separator, ...rendered.map(line => '- ' + line))
  }
  consumed.add('comments')
  consumed.add('commentList')

  const images = [record.imageUrls, record.images].find(Array.isArray)
  if (Array.isArray(images) && images.length) {
    lines.push('', L(`附图 ${images.length} 张（宿主代查未下载）`, `${images.length} image(s), not downloaded by the host lookup.`))
  }
  consumed.add('imageUrls')
  consumed.add('images')

  // Keep unknown scalar facts rather than dropping them silently.
  for (const [key, value] of Object.entries(record)) {
    if (consumed.has(key)) continue
    if (typeof value === 'string' && value.trim()) lines.push(key + separator + value.trim())
    else if (typeof value === 'number' || typeof value === 'boolean') lines.push(key + separator + String(value))
  }

  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (text.length <= limit) return text
  const suffix = '\n' + L(`…（已截断，原文 ${text.length} 字）`, `… (truncated, ${text.length} characters)`)
  if (suffix.length >= limit) return suffix.slice(0, limit)
  return text.slice(0, limit - suffix.length) + suffix
}

function expand(command: string[], variables: { reqId: string; project: string; workspace: string }): string[] {
  return command.map(part => part
    .replaceAll('{reqId}', variables.reqId)
    .replaceAll('{project}', variables.project)
    .replaceAll('{workspace}', variables.workspace))
}

/**
 * Run the configured lookup on the host and render its JSON payload.
 *
 * Host lookup runs once per run, is captured in the snapshot and reaches every
 * stage consistently instead of depending on separate model-initiated queries.
 * Every failure is reported instead of thrown; the caller applies `context.onError`.
 */
export async function fetchExternalContext(
  requirementId: string,
  settings: ContextConfig,
  language: HeliosLanguage,
  workspace = '',
): Promise<ExternalContext> {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const fetchedAt = new Date().toISOString()
  const fail = (command: string, reason: string): ExternalContext => ({ command, status: 'failed', reason: reason.slice(0, 2000), text: '', fetchedAt })
  if (!settings.command.length) return fail('', L('context.command 为空', 'context.command is empty'))
  const usesRequirementId = settings.command.some(part => part.includes('{reqId}'))
  if (usesRequirementId && !requirementId.trim()) {
    return fail(settings.command.join(' '), L('任务中没有需求号，无法代入 {reqId}', 'The task carries no requirement id to substitute for {reqId}'))
  }
  const variables = { reqId: requirementId, project: settings.project, workspace }
  const [command, ...args] = expand(settings.command, variables)
  if (!command) return fail('', L('context.command 为空', 'context.command is empty'))
  const cwd = expand([settings.cwd], variables)[0]?.trim() || undefined
  const rendered = [command, ...args].join(' ')
  const outcome = await runProcess(command, args, settings.timeoutMs, cwd)
  if (!outcome.ok && !outcome.stdout.trim()) {
    return fail(rendered, (outcome.error ? outcome.error + ': ' : '') + (outcome.stderr.trim() || L('命令执行失败', 'command failed')))
  }
  let payload: unknown
  try {
    payload = JSON.parse(outcome.stdout)
  } catch {
    return fail(rendered, L('输出不是 JSON：', 'non-JSON output: ') + outcome.stdout.trim().slice(0, 200))
  }
  if (isRecord(payload) && payload.ok === false) {
    const message = typeof payload.message === 'string' ? payload.message : typeof payload.error === 'object' && payload.error ? String((payload.error as { message?: unknown }).message ?? '') : ''
    return fail(rendered, message || L('外部查询返回 ok=false', 'the lookup returned ok=false'))
  }
  if (!outcome.ok) return fail(rendered, (outcome.error ? outcome.error + ': ' : '') + (outcome.stderr.trim() || L('命令执行失败', 'command failed')))
  const text = renderExternalContext(payload, language, settings.maxChars)
  if (!text) return fail(rendered, L('查询结果为空', 'the lookup returned no content'))
  return { command: rendered, status: 'ok', reason: '', text, fetchedAt }
}
