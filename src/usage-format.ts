import { pick, type HeliosLanguage } from './language.js'
import type { Usage } from './usage.js'

/** Subtotals, not a bill or a projection of the missing attempts. */
export function renderUsage(u: Usage, language: HeliosLanguage) {
  const tokens = u.measured ? String(u.totalTokens) : '—'
  const cost = u.priced ? `USD ${Number(u.estimatedUsd.toPrecision(8))}` : '—'
  const observed = u.attempts ? `${u.measured}/${u.attempts}` : '—'
  const priced = u.attempts ? `${u.priced}/${u.attempts}` : '—'
  return pick(language,
    `阶段实测 Token ${tokens}（${observed} 次尝试）· 估算费用 ${cost}（${priced}）· 无记录的子 Agent ${u.unobserved}，缺用量的历史执行 ${u.missingExecutions}`,
    `Stage tokens ${tokens} (${observed} attempts measured) · estimated cost ${cost} (${priced} priced) · unobserved subagents ${u.unobserved}, unmetered historical executions ${u.missingExecutions}`)
}
