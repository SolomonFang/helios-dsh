import type { SpecBundle, SpecConfig, SpecFinding, SpecSource } from './domain.js'
import { runProcess } from './exec.js'
import { pick, type HeliosLanguage } from './language.js'

const URL_PATTERN = /https?:\/\/[^\s<>"'）)]+/gu
const ROW_PREFIX = /^\[row=\d+\]\s*(.*)$/u

export interface RequirementLinks {
  prd?: string
  interfaceDoc?: string
  all: string[]
}

/** Collect URLs and recognise the interface-document link by its label. */
export function extractRequirementLinks(text: string): RequirementLinks {
  const all: string[] = []
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = match[0].replace(/[.,;]+$/u, '')
    if (!all.includes(url)) all.push(url)
  }
  let interfaceDoc: string | undefined
  for (const line of text.split('\n')) {
    if (!/接口(设计|文档)/u.test(line)) continue
    const found = line.match(URL_PATTERN)?.[0]
    if (found) interfaceDoc = found.replace(/[.,;]+$/u, '')
  }
  const prd = all.find(url => url !== interfaceDoc)
  return {
    ...(prd ? { prd } : {}),
    ...(interfaceDoc ? { interfaceDoc } : {}),
    all,
  }
}

export interface FetchedDoc {
  status: 'ok' | 'unreadable'
  content: string
  revision: string
  title: string
  reason: string
}

function firstTitle(content: string): string {
  const tag = /<title>([\s\S]*?)<\/title>/u.exec(content)?.[1]
  if (tag) return tag.trim().slice(0, 300)
  const heading = /^#\s+(.+)$/mu.exec(content)?.[1]
  return (heading ?? '').trim().slice(0, 300)
}

export async function fetchDoc(settings: Pick<SpecConfig, 'cli' | 'timeoutMs'>, url: string): Promise<FetchedDoc> {
  const outcome = await runProcess(settings.cli, ['docs', '+fetch', '--api-version', 'v2', '--doc', url, '--doc-format', 'markdown'], settings.timeoutMs)
  const fail = (reason: string): FetchedDoc => ({ status: 'unreadable', content: '', revision: '', title: '', reason })
  if (!outcome.ok && !outcome.stdout.trim()) return fail(outcome.error ? outcome.error + ': ' + outcome.stderr.trim() : outcome.stderr.trim() || 'document fetch failed')
  if (!outcome.stdout.trim()) return fail('empty output')
  let payload: unknown
  try { payload = JSON.parse(outcome.stdout) } catch { return fail('non-JSON output: ' + outcome.stdout.slice(0, 200)) }
  const record = payload as { ok?: unknown; message?: unknown; error?: { message?: unknown }; data?: { document?: { content?: unknown; revision_id?: unknown } } }
  if (!outcome.ok || record.ok !== true) {
    const message = record.error?.message ?? record.message
    return fail(typeof message === 'string' ? message : 'document fetch failed')
  }
  const document = record.data?.document ?? {}
  const content = typeof document.content === 'string' ? document.content : ''
  if (!content.trim()) return fail('document is empty')
  return {
    status: 'ok',
    content,
    revision: String(document.revision_id ?? ''),
    title: firstTitle(content),
    reason: '',
  }
}

function splitCsv(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let quoted = false
  for (const char of line) {
    if (char === '"') { quoted = !quoted; continue }
    if (char === ',' && !quoted) { cells.push(current); current = ''; continue }
    current += char
  }
  cells.push(current)
  return cells
}

interface SheetResult { status: 'ok' | 'unreadable'; rows: string[][]; reason: string }

async function fetchSheet(settings: SpecConfig, token: string, sheetId: string): Promise<SheetResult> {
  const outcome = await runProcess(settings.cli, ['sheets', '+csv-get', '--spreadsheet-token', token, '--sheet-id', sheetId, '--format', 'csv'], settings.timeoutMs)
  const fail = (reason: string): SheetResult => ({ status: 'unreadable', rows: [], reason })
  if (!outcome.ok && !outcome.stdout.trim()) return fail(outcome.error ? outcome.error + ': ' + outcome.stderr.trim() : outcome.stderr.trim() || 'sheet fetch failed')
  if (!outcome.stdout.trim()) return fail('empty output')
  let payload: unknown
  try { payload = JSON.parse(outcome.stdout) } catch { return fail('non-JSON output') }
  const record = payload as { ok?: unknown; message?: unknown; data?: { annotated_csv?: unknown } }
  if (!outcome.ok || record.ok !== true) return fail(typeof record.message === 'string' ? record.message : outcome.stderr.trim() || 'sheet fetch failed')
  const csv = typeof record.data?.annotated_csv === 'string' ? record.data.annotated_csv : ''
  const rows: string[][] = []
  for (const line of csv.split('\n')) {
    const match = ROW_PREFIX.exec(line)
    if (!match?.[1]) continue
    rows.push(splitCsv(match[1]).map(cell => cell.trim()))
  }
  return { status: 'ok', rows, reason: '' }
}

/** Revision of the PRD that the bundle was read from, when it is available. */
export function prdRevision(bundle: SpecBundle): string {
  return bundle.sources.find(source => source.kind === 'prd' && source.status === 'ok')?.revision ?? ''
}

export function prdSourceUrl(bundle: SpecBundle): string | undefined {
  return bundle.sources.find(source => source.kind === 'prd' && source.status === 'ok')?.ref
}

export interface ParsedDocument {
  sections: string[]
  blankSections: string[]
  sheets: Array<{ token: string; sheetId: string }>
}

/** Split a PRD into headings and flag sections whose body is empty or says 未填写. */
export function parseDocument(content: string): ParsedDocument {
  const sections: string[] = []
  const blankSections: string[] = []
  let current: string | undefined
  let currentLevel = 0
  let body: string[] = []
  const parents = new Set<string>()
  const flush = () => {
    if (!current) return
    sections.push(current)
    const text = body.join('\n').trim()
    const hasSheet = /<sheet\b/u.test(text)
    const blank = !parents.has(current) && !hasSheet && (!text || /^未填写[。.]?$/u.test(text))
    if (blank) blankSections.push(current)
    current = undefined
    body = []
  }
  for (const line of content.split('\n')) {
    const heading = /^(#{1,6})\s+(.+)$/u.exec(line)
    if (heading?.[2] && heading[1]) {
      if (current && heading[1].length > currentLevel) parents.add(current)
      flush()
      currentLevel = heading[1].length
      current = heading[2].replace(/[*_`]/gu, '').trim().slice(0, 300)
      continue
    }
    if (current) body.push(line)
  }
  flush()
  const sheets: Array<{ token: string; sheetId: string }> = []
  for (const tag of content.match(/<sheet\b[^>]*>/gu) ?? []) {
    const token = /token="([^"]+)"/u.exec(tag)?.[1]
    const sheetId = /sheet-id="([^"]+)"/u.exec(tag)?.[1]
    if (token && sheetId && !sheets.some(item => item.token === token && item.sheetId === sheetId)) sheets.push({ token, sheetId })
  }
  return { sections, blankSections, sheets }
}

export function countDecisionTables(content: string): number {
  const lines = content.split('\n')
  let count = 0
  for (let index = 0; index < lines.length - 1; index += 1) {
    const header = lines[index]?.trim() ?? ''
    const separator = lines[index + 1]?.trim() ?? ''
    if (!header.startsWith('|') || !/^\|[\s:|-]+\|$/u.test(separator)) continue
    const cells = header.split('|').map(cell => cell.trim()).filter(Boolean)
    if (!/情况|场景|条件|组合|配置|when|case/iu.test(cells.join(' '))) continue
    let rows = 0
    for (let cursor = index + 2; cursor < lines.length && (lines[cursor]?.trim() ?? '').startsWith('|'); cursor += 1) rows += 1
    if (rows >= 2) count += 1
  }
  return count
}

export function looksEmptyInterfaceDocument(content: string): boolean {
  // Template placeholders use /api/xxxxxxx, so a real endpoint must not look
  // like a placeholder before the document counts as filled in.
  const endpoints = content.match(/\/api\/[A-Za-z0-9/_\-.{}]*/gu) ?? []
  const real = endpoints.filter(path => !/x{3,}/iu.test(path))
  if (real.length) return false
  const withoutTitle = content.replace(/<title>[\s\S]*?<\/title>/u, '').replace(/^#.*$/mu, '').trim()
  if (/（例|接口名称（例|xxxxx/iu.test(content)) return true
  return withoutTitle.length < 400
}

interface FindingInput {
  language: HeliosLanguage
  metadata: Record<string, string>
  sections: string[]
  blankSections: string[]
  content: string
  interfaceStatus: 'ok' | 'empty' | 'unreadable' | 'absent'
}

function buildFindings(input: FindingInput): SpecFinding[] {
  const L = (zh: string, en: string) => pick(input.language, zh, en)
  const findings: SpecFinding[] = []
  const value = (needle: string): string | undefined => {
    const hit = Object.entries(input.metadata).find(([key]) => key.includes(needle))
    return hit?.[1]
  }
  const overseas = value('出海') ?? value('国际化')
  if (overseas === '是') {
    const i18n = input.sections.find(name => /多语言|翻译|i18n/iu.test(name))
    if (!i18n) findings.push({ code: 'spec.i18n.missing', severity: 'warn', message: L('需求标记为出海，但文档没有多语言章节。', 'The requirement is marked as international, but the document has no localization section.') })
    else if (input.blankSections.includes(i18n)) findings.push({ code: 'spec.i18n.blank', severity: 'warn', message: L('需求标记为出海，但多语言章节仍为未填写。', 'The requirement is marked as international, but the localization section is still empty.') })
  }
  if (value('设计已就绪') === '是') {
    const interaction = input.sections.find(name => /交互/u.test(name))
    if (interaction && input.blankSections.includes(interaction)) {
      findings.push({ code: 'spec.interaction.blank', severity: 'warn', message: L('元数据标记「设计已就绪=是」，但交互章节为未填写。', 'Metadata says the design is ready, but the interaction section is empty.') })
    }
    if (input.interfaceStatus === 'absent' || input.interfaceStatus === 'empty') {
      findings.push({ code: 'spec.interface.empty', severity: 'warn', message: L('元数据标记「设计已就绪=是」，但接口设计文档缺失或只有模板标题。', 'Metadata says the design is ready, but the interface document is missing or still an empty template.') })
    }
  }
  if (value('老租户') === '否' && /老账本/u.test(input.content)) {
    findings.push({ code: 'spec.metadata.contradiction', severity: 'warn', message: L('元数据「是否影响老租户=否」与正文提到「老账本」冲突，需人工确认。', 'Metadata says existing tenants are unaffected, but the document mentions the legacy ledger; confirm with the author.') })
  }
  if (!Object.keys(input.metadata).length) {
    findings.push({ code: 'spec.metadata.missing', severity: 'info', message: L('没有读取到基础信息表，元数据规则未执行。', 'No metadata sheet was read, so metadata rules were skipped.') })
  }
  return findings
}

export interface SpecIntakeInput {
  task: string
  extraText?: string
  settings: SpecConfig
  language: HeliosLanguage
}

export interface SpecIntake {
  bundle: SpecBundle
  error?: string
}

/**
 * Read the requirement package: PRD, interface document and embedded metadata.
 *
 * Every failure is recorded on the bundle; the caller decides whether an
 * unreadable PRD blocks the run (spec.onUnreadable).
 */
export async function collectSpec(input: SpecIntakeInput): Promise<SpecIntake> {
  const L = (zh: string, en: string) => pick(input.language, zh, en)
  const checkedAt = new Date().toISOString()
  const sources: SpecSource[] = []
  const findings: SpecFinding[] = []
  const base = (): SpecBundle => ({ sources, metadata: {}, sections: [], blankSections: [], decisionTables: 0, findings, checkedAt })
  const links = extractRequirementLinks(input.task + '\n' + (input.extraText ?? ''))
  if (!links.prd) {
    findings.push({ code: 'spec.no-prd', severity: 'info', message: L('未在任务或需求卡中找到 PRD 链接。', 'No PRD link was found in the task or the requirement card.') })
    return { bundle: base() }
  }
  const prd = await fetchDoc(input.settings, links.prd)
  if (prd.status !== 'ok') {
    sources.push({ kind: 'prd', ref: links.prd, title: '', status: 'unreadable', reason: prd.reason, revision: '' })
    findings.push({ code: 'spec.prd.unreadable', severity: 'block', message: prd.reason })
    return { bundle: base(), error: prd.reason }
  }
  sources.push({ kind: 'prd', ref: links.prd, title: prd.title, status: 'ok', reason: '', revision: prd.revision })
  const content = prd.content.slice(0, input.settings.maxChars)
  const parsed = parseDocument(content)
  const decisionTables = countDecisionTables(content)
  const insideLinks = extractRequirementLinks(content)
  const interfaceUrl = links.interfaceDoc ?? insideLinks.interfaceDoc
  let interfaceStatus: FindingInput['interfaceStatus'] = 'absent'
  let interfaceContent: string | undefined
  if (interfaceUrl) {
    const doc = await fetchDoc(input.settings, interfaceUrl)
    if (doc.status !== 'ok') {
      interfaceStatus = 'unreadable'
      sources.push({ kind: 'interface-doc', ref: interfaceUrl, title: '', status: 'unreadable', reason: doc.reason, revision: '' })
    } else {
      const empty = looksEmptyInterfaceDocument(doc.content)
      interfaceStatus = empty ? 'empty' : 'ok'
      interfaceContent = doc.content.slice(0, input.settings.maxChars)
      sources.push({ kind: 'interface-doc', ref: interfaceUrl, title: doc.title, status: empty ? 'empty' : 'ok', reason: '', revision: doc.revision })
    }
  }
  const metadata: Record<string, string> = {}
  for (const sheet of parsed.sheets) {
    const ref = sheet.token + '/' + sheet.sheetId
    const data = await fetchSheet(input.settings, sheet.token, sheet.sheetId)
    if (data.status === 'ok') {
      for (const row of data.rows) {
        const key = row[0]?.trim()
        if (key) metadata[key] = (row[1] ?? '').trim()
      }
      sources.push({ kind: 'meta-sheet', ref, title: '', status: 'ok', reason: '', revision: '' })
    } else {
      sources.push({ kind: 'meta-sheet', ref, title: '', status: 'unreadable', reason: data.reason, revision: '' })
    }
  }
  findings.push(...buildFindings({
    language: input.language,
    metadata,
    sections: parsed.sections,
    blankSections: parsed.blankSections,
    content,
    interfaceStatus,
  }))
  return {
    bundle: {
      sources,
      content,
      ...(interfaceContent !== undefined ? { interfaceContent } : {}),
      metadata,
      sections: parsed.sections,
      blankSections: parsed.blankSections,
      decisionTables,
      findings,
      checkedAt,
    },
  }
}