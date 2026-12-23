import { z } from 'zod'
import { pick, type HeliosLanguage } from './language.js'
import { causes, defectCount, qualityQuerySchema, type QualityReport } from './quality.js'

export const qualityHelp = `/helios quality --due [--after <runId>] [--json]
  /helios quality <runId> [--json]
  /helios quality <runId> save --rev <revision> <full data JSON>
  /helios quality <runId> confirm --rev <revision>`

export function parseQualityCommand(text: string) {
  const usage = new Error(`Usage: ${qualityHelp}`)
  const due = /^--due(?:\s+--after\s+(\S+))?(?:\s+(--json))?$/.exec(text)
  if (due) {
    if (due[1] && !z.string().uuid().safeParse(due[1]).success) throw usage
    return { due: true, after: due[1], json: !!due[2] } as const
  }
  const match = /^(\S+)(?:\s+(save|confirm)\s+--rev\s+(\d+)(?:\s+(\{[\s\S]*\}))?)?(?:\s+(--json))?$/.exec(text)
  if (!match) throw usage
  const [, runId, action, rev, body, json] = match
  const fields = { runId, action: action ?? 'show', ...(rev ? { revision: Number(rev) } : {}) }
  let data: unknown
  try { if (body) data = JSON.parse(body) } catch { throw usage }
  const parsed = qualityQuerySchema.safeParse(body ? { ...fields, data } : fields)
  if (!parsed.success) throw usage
  return { due: false, query: parsed.data, json: !!json } as const
}

export function renderQuality(report: QualityReport, language: HeliosLanguage) {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const { runId, status, revision, data } = report
  const state = { unknown: L('应用时间未知', 'Unknown application time'), observing: L('观察中', 'Observing'),
    due: L('待复核', 'Review due'), reviewed: L('已复核', 'Reviewed') }[status]
  if (status === 'unknown') return state
  const cmd = `/helios quality ${runId}`
  const lines = [`${state} · ${report.appliedAt} → ${report.dueAt}`,
    !revision ? L('尚未记录，不能视为无缺陷。', 'Not recorded; do not infer zero defects.')
      : L(`缺陷 ${defectCount(data)}，其中严重 ${data.severe}`, `Defects ${defectCount(data)}, severe ${data.severe}`),
    ...causes.filter(key => data.byCause[key]).map(key => `${key}: ${data.byCause[key]}`),
    L('以下命令全量替换记录并撤销复核，修复投入只填额外部分：', 'Save replaces all data and reopens review. Enter only additional repair costs:'),
    `${cmd} save --rev ${revision} ${JSON.stringify(data)}`]
  if (status === 'due') lines.push(defectCount(data) ? L('核对后确认：', 'After verifying:')
    : L('仅在核实 7 日无缺陷时确认，空白修复投入按零计：', 'Confirm only if defect-free for 7 days. Empty repair fields count as zero:'),
  `${cmd} confirm --rev ${revision}`)
  return lines.join('\n')
}
