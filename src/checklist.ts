import type { ChecklistItem, Contract, SpecFinding } from './domain.js'
import { pick, type HeliosLanguage } from './language.js'

/**
 * Generate the requirements-quality checklist.
 *
 * The checklist answers a different question than acceptance criteria do:
 * criteria ask "does the code satisfy the requirement", while these items ask
 * "is the requirement itself implementable and unambiguous". Items are derived
 * only from evaluations the host already produced, so nothing here depends on a
 * model deciding whether its own requirements are good.
 *
 * Ownership is split on purpose:
 * - `host` items are settled by the plugin; a failure is a detectable defect.
 * - `reviewer` items can only be closed by a human. The model never writes them,
 *   so an implementer cannot approve its own requirements.
 */
export interface QualityChecklistInput {
  acceptanceCriteria: ReadonlyArray<{ id: string; text: string }>
  contract?: Contract | undefined
  /** Undefined decision-table combinations already enumerated by the host. */
  undefinedCombos?: ReadonlyArray<Record<string, string>> | undefined
  spec?: Pick<{ blankSections: string[]; findings: SpecFinding[] }, 'blankSections' | 'findings'> | undefined
  limit?: number
}

const DEFAULT_LIMIT = 20
const MAX_UNDEFINED_ITEMS = 10

/** Wording that makes a criterion impossible to verify from outside. */
const VAGUE_TERMS = [
  '良好', '优化', '尽快', '合理', '稳定', '流畅', '及时', '高效', '完美',
  '简单易用', '大幅度', '适当', '友好', '清晰', '人性化',
  'reasonable', 'as much as possible', 'improved', 'faster', 'stable',
  'smooth', 'efficient', 'friendly', 'appropriate', 'sufficient',
]

interface Draft {
  kind: ChecklistItem['kind']
  question: string
  source: string
  owner: ChecklistItem['owner']
  status: ChecklistItem['status']
}

/**
 * Build the checklist for one requirements stage output.
 *
 * Ordering is deliberate: detectable defects first, then conflicts, gaps,
 * assumptions and finally ambiguity, so a truncated list keeps the findings
 * that are cheapest to act on.
 */
export function buildQualityChecklist(input: QualityChecklistInput, language: HeliosLanguage = 'zh'): ChecklistItem[] {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const limit = input.limit ?? DEFAULT_LIMIT
  const drafts: Draft[] = []
  const criteria = input.acceptanceCriteria

  drafts.push({
    kind: 'completeness',
    question: L(
      '全部验收标准都有稳定 ID 和非空文本。',
      'Every acceptance criterion has a stable ID and non-empty text.',
    ),
    source: 'acceptanceCriteria',
    owner: 'host',
    status: criteria.length > 0 && criteria.every(criterion => criterion.id.trim() && criterion.text.trim()) ? 'met' : 'open',
  })

  const ids = criteria.map(criterion => criterion.id.trim())
  drafts.push({
    kind: 'conflict',
    question: L(
      '验收标准 ID 唯一。',
      'Acceptance criterion IDs are unique.',
    ),
    source: 'acceptanceCriteria',
    owner: 'host',
    status: new Set(ids).size === ids.length ? 'met' : 'open',
  })

  if (input.contract) {
    const undefinedCount = input.contract.undefinedCells.length
    drafts.push({
      kind: 'completeness',
      question: L(
        `决策表的每一种取值组合都有定义（共 ${input.contract.dimensions.length} 个维度）。`,
        `Every combination of the decision table is defined (${input.contract.dimensions.length} dimensions).`,
      ),
      source: 'contract',
      owner: 'host',
      status: undefinedCount === 0 ? 'met' : 'open',
    })
  }

  for (const finding of input.spec?.findings ?? []) {
    if (finding.severity === 'info') continue
    drafts.push({
      kind: finding.code.startsWith('spec.contradiction') ? 'conflict' : 'completeness',
      question: L(
        `需求包检查发现问题（${finding.code}）：${finding.message} 这一点是否已经确认或排除？`,
        `The requirement package check reported ${finding.code}: ${finding.message} Has this been confirmed or ruled out?`,
      ),
      source: finding.code,
      owner: 'reviewer',
      status: 'open',
    })
  }

  for (const section of input.spec?.blankSections ?? []) {
    drafts.push({
      kind: 'completeness',
      question: L(
        `「${section}」章节在需求文档中是未填写状态，本次是否确实不需要？`,
        `The "${section}" section is empty in the requirement document. Is it genuinely out of scope for this change?`,
      ),
      source: `blank-section:${section}`,
      owner: 'reviewer',
      status: 'open',
    })
  }

  for (const combo of (input.undefinedCombos ?? []).slice(0, MAX_UNDEFINED_ITEMS)) {
    const label = Object.entries(combo).map(([key, value]) => `${key}=${value}`).join(' / ')
    drafts.push({
      kind: 'assumption',
      question: L(
        `决策表组合「${label}」还没有定义行为，缺少时按什么规则处理？`,
        `The decision-table combination "${label}" has no defined behaviour. What rule applies when it occurs?`,
      ),
      source: `contract:${label}`,
      owner: 'reviewer',
      status: 'open',
    })
  }

  for (const criterion of criteria) {
    const term = VAGUE_TERMS.find(candidate => criterion.text.toLowerCase().includes(candidate.toLowerCase()))
    if (!term) continue
    drafts.push({
      kind: 'ambiguity',
      question: L(
        `验收标准 ${criterion.id} 用了「${term}」这类无法判定的措辞，改成什么可观察的现象才算通过？`,
        `Acceptance criterion ${criterion.id} uses "${term}", which cannot be judged. What observable outcome proves it passes?`,
      ),
      source: criterion.id,
      owner: 'reviewer',
      status: 'open',
    })
  }

  return drafts.slice(0, Math.max(1, limit)).map((draft, index) => ({
    id: `CHK-${String(index + 1).padStart(3, '0')}`,
    ...draft,
  }))
}

/** Items a human still has to settle; recorded with the approval decision. */
export function openChecklistItems(items: ReadonlyArray<ChecklistItem>): ChecklistItem[] {
  return items.filter(item => item.status === 'open')
}

/** Ids of the items still open, in checklist order. */
export function openChecklistIds(items: ReadonlyArray<ChecklistItem>): string[] {
  return openChecklistItems(items).map(item => item.id)
}
