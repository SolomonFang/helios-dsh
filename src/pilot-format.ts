import { pick, type HeliosLanguage } from './language.js'
import { firstSubmissions, type PilotReport, type PilotRow } from './pilot.js'
import { renderUsage } from './usage-format.js'

function ratio(count: number, total: number) {
  return total ? `${count}/${total} (${(100 * count / total).toFixed(1)}%)` : '—'
}

export function renderPilot(report: PilotReport, language: HeliosLanguage) {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const { total, days } = report
  const title = L(`试点评估 · 近 ${days} 天首次启动`, `Pilot · first started in the last ${days} days`)
  const header = `${title} · ${report.from} → ${report.asOf}`
  if (!total.samples) return `${header}\n${L('没有符合条件的样本。', 'No matching samples.')}`
  const describe = (r: PilotRow) => {
    const effort = r.effort
    const q = r.quality
    const recorded = effort?.recordedSamples ? `${effort.seconds} s` : '—'
    const unit = effort?.secondsPerVerifiedApply == null ? '—' : `${+effort.secondsPerVerifiedApply.toFixed(2)} s`
    const name = r.risk === 'all' ? L('全部', 'All') : r.risk === 'unknown' ? L('风险未知', 'Unknown risk') : r.risk
    const median = r.medianApplyMs === null ? '—' : r.medianApplyMs < 60_000
      ? `${+(r.medianApplyMs / 1000).toFixed(3)} s` : `${+(r.medianApplyMs / 60_000).toFixed(1)} min`
    return [
      L(`${name} · ${r.samples} 个样本 / ${r.runs} 次运行`, `${name} · ${r.samples} samples / ${r.runs} runs`),
      L(`  已应用 ${ratio(r.applied, r.samples)}，完整验收后应用 ${ratio(r.verifiedApplied, r.samples)}，缺验收快照 ${r.unratedApplied}`,
        `  Applied ${ratio(r.applied, r.samples)}, applied with full acceptance ${ratio(r.verifiedApplied, r.samples)}, unrecorded acceptance ${r.unratedApplied}`),
      L(`  首次最终验收通过 ${ratio(r.firstApproved, firstSubmissions(r))}（驳回 ${r.firstRejected}，待定 ${r.firstPending}，中断 ${r.firstInterrupted}）`,
        `  First final acceptance ${ratio(r.firstApproved, firstSubmissions(r))} (rejected ${r.firstRejected}, pending ${r.firstPending}, interrupted ${r.firstInterrupted})`),
      L(`  首次应用耗时中位数 ${median} (n=${r.timed})，人工决策 ${r.decisions}，返工请求 ${r.reworkRequests}`,
        `  Median time to first apply ${median} (n=${r.timed}), decisions ${r.decisions}, rework requests ${r.reworkRequests}`),
      L(`  未结束 ${r.open}，完成未应用 ${r.completed}，失败 ${r.failed}，取消 ${r.cancelled}，丢弃 ${r.discarded}`,
        `  Open ${r.open}, completed without apply ${r.completed}, failed ${r.failed}, cancelled ${r.cancelled}, discarded ${r.discarded}`),
      ...(r.usage ? [`  ${renderUsage(r.usage, language)}`] : []),
      ...(q && r.applied ? [
        L(`  7 日复核 ${q.reviewed}/${r.applied}，待复核 ${q.due}，观察中 ${q.observing}，时间未知 ${q.unknown}`,
          `  7-day reviews ${q.reviewed}/${r.applied}, due ${q.due}, observing ${q.observing}, unknown time ${q.unknown}`),
        L(`  已复核中有缺陷 ${ratio(q.affected, q.reviewed)}，严重缺陷样本 ${q.severeSamples}，应用时 L1/L2 出现严重缺陷 ${q.lowRiskSevere}，完整验收且无缺陷 ${q.cleanVerified}`,
          `  Defect-affected among reviewed ${ratio(q.affected, q.reviewed)}, severe samples ${q.severeSamples}, severe at L1/L2 ${q.lowRiskSevere}, verified and clean ${q.cleanVerified}`),
      ] : []),
      ...(effort ? [L(`  已记录人工投入 ${recorded}，完整确认 ${effort.confirmedSamples}/${r.samples}，计时中 ${effort.activeTimers}，每个完整验收后应用的人工投入 ${unit}`,
        `  Logged human effort ${recorded}, confirmed ${effort.confirmedSamples}/${r.samples}, active timers ${effort.activeTimers}, effort per verified apply ${unit}`)] : []),
    ].join('\n')
  }
  return [header, ...[total, ...report.byRisk].map(describe),
    L(`同工作区、迭代、需求号合并，取最高风险。信息不足的 ${total.standalone} 次运行各算一个样本。耗时含等待，不是人工工时。`,
      `Grouped by workspace, iteration and requirement at highest risk. ${total.standalone} runs counted separately for missing identity or workspace. Elapsed time includes waits, not active labor.`),
  ].join('\n\n')
}
