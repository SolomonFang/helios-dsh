import type { CheckFinding } from './checks.js'
import type { Coverage, Gap, GapDraft, PlanTask } from './domain.js'
import { pick, type HeliosLanguage } from './language.js'

/**
 * Turn a review's proposed gaps into a validated rework ledger.
 *
 * The model classifies each gap and names its source; the host checks that the
 * source exists and assigns the id and round. That keeps the ledger countable
 * across rounds without letting an unverifiable reference into the record.
 */
export interface GapLedgerInput {
  drafts: ReadonlyArray<GapDraft>
  /** Review round this ledger belongs to; the host owns it, not the model. */
  round: number
  acceptanceCriteria: ReadonlyArray<{ id: string }>
  tasks: ReadonlyArray<PlanTask>
  coverage?: Coverage | undefined
  previousGaps?: ReadonlyArray<Gap> | undefined
}

export interface GapLedger {
  gaps: Gap[]
  findings: CheckFinding[]
}

const MAX_GAPS = 30
const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'] as const

export function buildGapLedger(input: GapLedgerInput, language: HeliosLanguage = 'zh'): GapLedger {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const findings: CheckFinding[] = []
  const criteria = new Set(input.acceptanceCriteria.map(criterion => criterion.id))
  const tasks = new Set(input.tasks.map(task => task.id))
  const ends = new Set((input.coverage?.cells ?? []).map(cell => cell.end))
  const kept: GapDraft[] = []
  const seen = new Set<string>()
  const gapKey = (draft: GapDraft) => `${draft.kind}\u0000${draft.source}\u0000${draft.detail}`

  for (const draft of input.drafts) {
    const source = draft.source.trim()
    const problem = sourceProblem(source, criteria, tasks, ends, language)
    if (problem) {
      findings.push({ severity: 'medium', message: problem })
      continue
    }
    const normalized = { ...draft, source }
    const key = gapKey(normalized)
    if (seen.has(key)) continue
    seen.add(key)
    kept.push(normalized)
  }

  const ordered = kept
    .map((draft, index) => ({ draft, index }))
    .sort((left, right) => {
      const order = SEVERITY_ORDER.indexOf(left.draft.severity) - SEVERITY_ORDER.indexOf(right.draft.severity)
      return order !== 0 ? order : left.index - right.index
    })
    .map(item => item.draft)
    .slice(0, MAX_GAPS)

  if (input.drafts.length > MAX_GAPS) {
    findings.push({
      severity: 'medium',
      message: L(
        `缺口条目超过 ${MAX_GAPS} 条，只记录前 ${MAX_GAPS} 条；先把最关键的改完再评一次。`,
        `More than ${MAX_GAPS} gaps were reported; only the first ${MAX_GAPS} are recorded. Fix the most important ones and review again.`,
      ),
    })
  }

  const previous = new Map((input.previousGaps ?? []).map(gap => [gapKey(gap), gap.id]))
  const used = new Set<string>()
  let sequence = Math.max(0, ...(input.previousGaps ?? []).map(gap => Number(gap.id.slice(4)) || 0)) + 1
  return {
    gaps: ordered.map(draft => {
      const existing = previous.get(gapKey(draft))
      let id = existing
      if (!id) {
        while (used.has(`GAP-${String(sequence).padStart(3, '0')}`)) sequence += 1
        id = `GAP-${String(sequence++).padStart(3, '0')}`
      }
      used.add(id)
      return { ...draft, id, round: input.round }
    }),
    findings,
  }
}

/** Reject a source reference that would not let a reader find anything. */
function sourceProblem(source: string, criteria: Set<string>, tasks: Set<string>, ends: Set<string>, language: HeliosLanguage): string | undefined {
  const L = (zh: string, en: string) => pick(language, zh, en)
  if (!source) return L('缺口没有给出引用来源。', 'A gap was reported without a source reference.')
  if (source.startsWith('AC-')) {
    return criteria.has(source)
      ? undefined
      : L(`缺口引用了验收基线里不存在的标准：${source}。`, `The gap cites an acceptance criterion that is not in the baseline: ${source}.`)
  }
  if (/^T\d{3}$/.test(source)) {
    return tasks.has(source)
      ? undefined
      : L(`缺口引用了不存在的任务：${source}。`, `The gap cites a task that does not exist: ${source}.`)
  }
  if (source.startsWith('coverage:')) {
    const end = source.slice('coverage:'.length)
    return ends.has(end)
      ? undefined
      : L(`缺口引用了改动面矩阵里没有的端：${end}。`, `The gap cites an end that is not in the impact map: ${end}.`)
  }
  if (source.startsWith('spec:') || source.startsWith('plan:')) {
    const reference = source.slice(source.indexOf(':') + 1).trim()
    return reference
      ? undefined
      : L(
        `缺口引用缺少章节或对象：${source}`,
        `The gap source has no section or object after its prefix: ${source}`,
      )
  }
  return L(
    `缺口引用格式无法识别：${source}。请用 AC-xxx、Txxx、coverage:<端> 或 spec:/plan: 前缀。`,
    `The gap source could not be interpreted: ${source}. Use AC-xxx, Txxx, coverage:<end> or a spec:/plan: prefix.`,
  )
}

/** One line per kind, for the run summary. */
export function summariseGaps(gaps: ReadonlyArray<Gap>, language: HeliosLanguage = 'zh'): string | undefined {
  if (!gaps.length) return undefined
  const counts = new Map<string, number>()
  for (const gap of gaps) counts.set(gap.kind, (counts.get(gap.kind) ?? 0) + 1)
  const parts = [...counts.entries()].map(([kind, count]) => `${kind} ${count}`)
  return pick(language,
    `最近一轮缺口 ${gaps.length} 条（${parts.join('、')}）`,
    `Latest round: ${gaps.length} gap(s) (${parts.join(', ')})`,
  )
}
