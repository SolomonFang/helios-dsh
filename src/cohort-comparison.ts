import { pick, type HeliosLanguage } from './language.js'
import { firstSubmissions, pricedUsage, type PilotRow } from './pilot.js'
import { cohortCode, type CohortReport, type ControlData } from './cohort.js'

interface Arm {
  available: number
  finished: boolean
  applied: number
  verified: number
  unrated: number
  firstKnown: boolean
  submitted: number
  approved: number
  reviewed: number
  affected: number
  clean: number
  seconds: number | null
  model: number | null
  repairSeconds: number | null
  repairUsd: number | null
}

function treatment(row: PilotRow, available: number): Arm {
  const { effort, quality: q } = row
  return { available, finished: !row.open && !row.unfinishedRuns && !row.firstPending,
    applied: row.applied, verified: row.verifiedApplied, unrated: row.unratedApplied,
    firstKnown: true, submitted: firstSubmissions(row), approved: row.firstApproved,
    reviewed: q?.reviewed ?? 0, affected: q?.affected ?? 0, clean: q?.cleanVerified ?? 0,
    seconds: effort && !effort.activeTimers && effort.confirmedSamples === row.samples ? effort.seconds : null,
    model: pricedUsage(row)?.estimatedUsd ?? null,
    repairSeconds: q && !q.missingSeconds ? q.repairSeconds : null, repairUsd: q && !q.missingUsd ? q.repairUsd : null }
}

function controls(slots: CohortReport['slots']): Arm {
  const items = slots.flatMap(s => s.data ? [s.data] : [])
  const count = (f: (d: ControlData) => boolean) => items.filter(f).length
  function sum(key: 'seconds' | 'modelUsd' | 'repairSeconds' | 'repairUsd') {
    let total = 0
    for (const d of items) {
      if ((key === 'repairSeconds' || key === 'repairUsd') && d.quality !== 'affected') continue
      if (d[key] === null) return null
      total += d[key]
    }
    return total
  }
  return { available: items.length, finished: !items.some(d => d.outcome === 'open' || d.first === 'pending'),
    applied: count(d => d.outcome === 'applied' || d.outcome === 'verified'), verified: count(d => d.outcome === 'verified'), unrated: 0,
    firstKnown: !items.some(d => d.first === 'unknown'), submitted: count(d => d.first !== 'unknown' && d.first !== 'none'),
    approved: count(d => d.first === 'approved'), reviewed: count(d => d.quality !== 'unknown'),
    affected: count(d => d.quality === 'affected'), clean: count(d => d.outcome === 'verified' && d.quality === 'clean'),
    seconds: sum('seconds'), model: sum('modelUsd'), repairSeconds: sum('repairSeconds'), repairUsd: sum('repairUsd') }
}

export function hourlyRate(value: string) {
  return /^\d+(?:\.\d{1,2})?$/.test(value) && Number(value) <= 1_000_000 ? Number(value) : null
}

function values(a: Arm, size: number, hourly: number | null) {
  const complete = a.finished && a.available === size
  const rated = complete && !a.unrated
  const reviewed = complete && a.applied === a.reviewed
  const unit = rated && a.verified > 0
  const base = unit && hourly !== null && a.seconds !== null && a.model !== null ? a.seconds * hourly / 3600 + a.model : null
  return {
    available: a.available, applied: complete ? a.applied : null, verified: rated ? a.verified : null,
    submissions: complete && a.firstKnown ? a.submitted : null, reviewed: complete ? a.reviewed : null,
    clean: rated && reviewed ? a.clean : null,
    delivery: rated ? a.verified * 100 / size : null,
    first: complete && a.firstKnown && a.submitted ? a.approved * 100 / a.submitted : null,
    defects: reviewed && a.reviewed ? a.affected * 100 / a.reviewed : null,
    minutes: complete && a.seconds !== null ? a.seconds / 60 : null,
    perVerified: unit && a.seconds !== null ? a.seconds / 60 / a.verified : null,
    model: complete ? a.model : null,
    cost: base !== null ? base / a.verified : null,
    adjusted: base !== null && reviewed && a.clean && a.repairSeconds !== null && a.repairUsd !== null
      ? (base + a.repairSeconds * hourly! / 3600 + a.repairUsd) / a.clean : null,
  }
}

/** One projection for the panel, Markdown, CSV and CLI. Never pass slot data
 * or arbitrary user strings to a serializer. Differences use unrounded values. */
export function comparison(report: CohortReport, language: HeliosLanguage, hourly: number | null = null) {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const { size, helios, slots } = report
  const h = treatment(helios, slots.filter(s => !s.missing).length)
  const c = controls(slots)
  const left = values(h, size, hourly)
  const right = values(c, size, hourly)
  const labels: Record<keyof typeof left, string> = {
    available: L('成员完整 / 对照已录入', 'Intact / recorded samples'), applied: L('已应用', 'Applied'),
    verified: L('完整验收后应用', 'Verified deliveries'), submissions: L('首次最终验收提交数', 'First final submissions'),
    reviewed: L('已完成 7 日复核', '7-day reviews'), clean: L('完整验收且 7 日无缺陷', 'Verified and defect-free'),
    delivery: L('有效交付率 (%)', 'Verified delivery rate (%)'), first: L('首次最终验收通过率 (%)', 'First approval rate (%)'),
    defects: L('有缺陷样本占比 (%)', 'Affected deliveries (%)'), minutes: L('总人工投入 (分钟)', 'Total labor (min)'),
    perVerified: L('每个有效交付工时 (分钟)', 'Labor per verified delivery (min)'), model: L('模型估价 (USD)', 'Model estimate (USD)'),
    cost: L('单位交付成本 (USD)', 'Cost per verified delivery (USD)'), adjusted: L('7 日质量成本 (USD)', '7-day cost per clean delivery (USD)'),
  }
  const rows = (Object.keys(labels) as (keyof typeof labels)[]).map(key => {
    const a = left[key], b = right[key]
    return { key, label: labels[key], helios: a, control: b, delta: a === null || b === null || key === 'available' ? null : a - b }
  })
  function gaps(a: Arm, name: string) {
    const issues = []
    if (a.available !== size) issues.push(L(`缺 ${size - a.available} 个样本`, `${size - a.available} sample${size - a.available === 1 ? '' : 's'} missing`))
    if (!a.finished) issues.push(L('尚有未结束、待审或待应用的运行', 'unfinished runs, pending approvals or applications'))
    if (a.unrated) issues.push(L('验收快照缺失', 'missing acceptance evidence'))
    if (!a.firstKnown) issues.push(L('首次验收未知', 'first submission unknown'))
    if (a.seconds === null) issues.push(L('工时未完整确认', 'labor incomplete'))
    if (a.model === null) issues.push(L('模型计价不完整', 'model pricing incomplete'))
    if (a.reviewed < a.applied) issues.push(L(`复核 ${a.reviewed}/${a.applied}`, `reviews ${a.reviewed}/${a.applied}`))
    if (a.repairSeconds === null || a.repairUsd === null) issues.push(L('修复成本未知', 'repair costs unknown'))
    return issues.length ? [`${name}: ${issues.join(' · ')}`] : []
  }
  const ordinary = L('普通 DSH', 'Standard DSH')
  const notes = [...gaps(h, 'Helios'), ...gaps(c, ordinary)]
  if (helios.standalone) notes.push(L(`有 ${helios.standalone} 个独立运行，需人工核对重复。`, `${helios.standalone} standalone runs; check for duplicates.`))
  if (hourly === null) notes.push(L('未提供时薪，不计算综合成本。', 'No hourly rate: blended costs omitted.'))
  notes.push(L('模型费仅比较对应阶段，不含主会话与冲突修复。两组计价范围不一致时，对照模型费请留空。',
    'Match stage costs only, excluding root chat and conflict repair. Leave control model costs blank if scopes differ.'))
  notes.push(L('差值为 Helios 减普通 DSH，率差为百分点。缺数据或分母为零留空。对照由人工录入，不能推断因果。',
    'Helios minus standard DSH; rate differences in percentage points. Missing data or zero denominators are blank. Manual controls; not causal evidence.'))
  return { rows, notes, headers: [L('指标', 'Metric'), 'Helios', ordinary, L('差值', 'Difference')] }
}

export function formatValue(value: number | null, blank = '—') {
  if (value === null) return blank
  return String(Number(value.toFixed(6)))
}

export function exportCohort(r: CohortReport, language: HeliosLanguage, format: 'md' | 'csv', hourly: number | null = null) {
  const { rows, headers, notes } = comparison(r, language, hourly)
  const code = cohortCode.parse(r.code)
  const meta = [code, String(r.size), String(r.days), r.createdAt, r.asOf, String(r.revision), formatValue(hourly, '')]
  const cells = (row: typeof rows[number]) => [row.label, ...[row.helios, row.control, row.delta].map(v => formatValue(v, format === 'csv' ? '' : '—'))]
  if (format === 'csv') {
    const quote = (s: string) => `"${s.replaceAll('"', '""')}"`
    return [['batch', 'size', 'lookback_days', 'locked_at', 'as_of', 'control_revision', 'hourly_usd', 'key', ...headers, 'notes'],
      ...rows.map(row => [...meta, row.key, ...cells(row), notes.join(' / ')])].map(line => line.map(quote).join(',')).join('\r\n') + '\r\n'
  }
  const table = (line: string[]) => `| ${line.join(' | ')} |`
  return [`# ${pick(language, '固定试点批次', 'Fixed pilot cohort')} ${code}`,
    '', pick(language, `每组 ${r.size} 个样本 · 建批回看 ${r.days} 天 · 对照版本 ${r.revision}`,
      `${r.size} samples per arm · ${r.days}-day lookback · control revision ${r.revision}`),
    '', `${pick(language, '锁定', 'Locked')}: ${r.createdAt} · ${pick(language, '统计时点', 'As of')}: ${r.asOf}`,
    ...(hourly === null ? [] : ['', `${pick(language, '综合时薪', 'Hourly rate')} (USD): ${hourly}`]),
    '', table(headers), '| --- | ---: | ---: | ---: |', ...rows.map(row => table(cells(row))), '', ...notes.map(s => `- ${s}`), ''].join('\n')
}
