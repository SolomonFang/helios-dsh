import { effortCategories, effortQuerySchema, type EffortReport } from './effort.js'
import { pick, type HeliosLanguage } from './language.js'

export const effortHelp = `/helios effort <runId> [--before <id>] [--json]
  /helios effort <runId> start <category> | stop | cancel | add <category> <seconds> | edit <id> <category> <seconds> | remove <id> | confirm <runVersion>
    Append --rev <revision> to each change. Categories: ${effortCategories.join(', ')}.`

/** No blind writes: even the CLI must use the revision that the operator saw. */
export function parseEffortCommand(args: string[]) {
  const [runId, ...rest] = args
  const json = rest.at(-1) === '--json'
  if (json) rest.pop()
  const number = (text?: string) => text && /^\d+$/.test(text) ? Number(text) : NaN
  let payload: unknown
  if (!rest.length || (rest[0] === '--before' && rest.length === 2)) {
    payload = { runId, action: 'show', ...(rest.length ? { before: number(rest[1]) } : {}) }
  } else if (rest.at(-2) === '--rev') {
    const [action, ...values] = rest.slice(0, -2)
    const base = { runId, action, revision: number(rest.at(-1)) }
    if (action === 'start' && values.length === 1) payload = { ...base, category: values[0] }
    if ((action === 'stop' || action === 'cancel') && !values.length) payload = base
    if (action === 'add' && values.length === 2) payload = { ...base, category: values[0], seconds: number(values[1]) }
    if (action === 'edit' && values.length === 3) payload = { ...base, id: number(values[0]), category: values[1], seconds: number(values[2]) }
    if (action === 'remove' && values.length === 1) payload = { ...base, id: number(values[0]) }
    if (action === 'confirm' && values.length === 1) payload = { ...base, runVersion: number(values[0]) }
  }
  const parsed = effortQuerySchema.safeParse(payload)
  if (!parsed.success) throw new Error(`Usage: ${effortHelp}`)
  return { query: parsed.data, json }
}

export function renderEffort(report: EffortReport, language: HeliosLanguage) {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const { runId, totalSeconds, confirmed, active, revision } = report
  const cmd = `/helios effort ${runId}`
  const rev = `--rev ${revision}`
  const amount = totalSeconds || confirmed ? `${totalSeconds} s` : '—'
  const state = confirmed ? L('已确认完整', 'confirmed complete') : L('尚未确认完整', 'not confirmed complete')
  const lines = [`${L('人工投入', 'Human effort')} · ${amount} · ${state} · ${rev}`]
  if (active) {
    lines.push(`${L('计时中，未计入合计', 'Timing, not yet included')}: ${active.category} · ${active.startedAt}`)
    if (active.runId === runId) lines.push(`${cmd} stop ${rev}`, `${cmd} cancel ${rev}`)
    else lines.push(`/helios effort ${active.runId}`)
  }
  if (active?.runId !== runId) {
    if (!active) lines.push(`${cmd} start <category> ${rev}`)
    lines.push(`${cmd} add <category> <seconds> ${rev}`, effortCategories.join(' / '))
    if (report.canConfirm && !confirmed) lines.push(`${L('仅在全部工时已记录时确认', 'Only when all effort is recorded')}: ${cmd} confirm ${report.runVersion} ${rev}`)
  }
  for (const item of report.entries) lines.push(`#${item.id} ${item.at} · ${item.category} · ${item.seconds} s · ${item.source}`)
  if (report.before) lines.push(`${cmd} --before ${report.before}`)
  return lines.join('\n')
}
