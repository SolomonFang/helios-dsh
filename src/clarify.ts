import type { Contract, ContractRow, Clarification } from './domain.js'
import { clipText } from './aggregate.js'
import type { ContractEvaluation } from './contract.js'
import { pick, type HeliosLanguage } from './language.js'

function differsInOneDimension(contract: Contract, left: Record<string, string>, right: Record<string, string>): boolean {
  let differences = 0
  for (const dimension of contract.dimensions) {
    if ((left[dimension.id] ?? '') !== (right[dimension.id] ?? '')) differences += 1
  }
  return differences === 1
}

function mostFrequent(values: string[]): string | undefined {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  let best: string | undefined
  let bestCount = 0
  for (const [value, count] of counts) {
    if (count > bestCount) { best = value; bestCount = count }
  }
  return best
}

/**
 * Turn undefined decision-table cells into a short list of questions.
 *
 * Each question proposes the behaviour of the nearest defined rules as its
 * default, so a human can accept without inventing an answer. Neighbours are
 * rows that differ in exactly one dimension.
 */
export function buildClarifications(
  contract: Contract,
  evaluation: ContractEvaluation,
  language: HeliosLanguage,
  limit = 3,
): Clarification[] {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const fallback = L('维持现状（与最接近的已定义规则一致）', 'keep the current behaviour (same as the nearest defined rule)')
  const clarifications: Clarification[] = []
  for (const combo of evaluation.undefinedCombos.slice(0, limit)) {
    const neighbours = contract.rows.filter(row => differsInOneDimension(contract, row.when, combo))
    const thens: string[] = []
    for (const neighbour of neighbours) if (!thens.includes(neighbour.then)) thens.push(neighbour.then)
    const label = contract.dimensions
      .map(dimension => dimension.name + '=' + (combo[dimension.id] ?? '?'))
      .join(L(' 且 ', ' and '))
    const options = [...thens.slice(0, 4), fallback].filter((value, index, all) => all.indexOf(value) === index).slice(0, 5)
    clarifications.push({
      id: 'CL-' + String(clarifications.length + 1),
      question: L('当「' + label + '」时，期望的展示或行为是什么？', 'When "' + label + '", what behaviour is expected?'),
      options,
      default: mostFrequent(neighbours.map(row => row.then)) ?? fallback,
      status: 'assumed',
      answer: '',
    })
  }
  return clarifications
}

export function clarificationValue(item: Clarification): string {
  return item.status === 'answered' ? item.answer : item.default
}

export function clarificationPayload(items: Clarification[], answers: Record<string, string>): string {
  return JSON.stringify(Object.fromEntries(items.map(item => [item.id, answers[item.id] ?? clarificationValue(item)])))
}

export function applyClarificationAnswers(items: Clarification[], input: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(input)
  } catch {
    throw new Error('Clarification answers must be a JSON object keyed by clarification ID.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Clarification answers must be a JSON object keyed by clarification ID.')
  const values = parsed as Record<string, unknown>
  const knownIds = new Set(items.map(item => item.id))
  const unknownId = Object.keys(values).find(id => !knownIds.has(id))
  if (unknownId) throw new Error(`Unknown clarification ID: ${unknownId}`)
  const answers = items.map(item => {
    const answer = values[item.id]
    if (typeof answer !== 'string' || !item.options.includes(answer)) {
      throw new Error(`${item.id} requires one of its listed options.`)
    }
    return { item, answer }
  })
  for (const { item, answer } of answers) {
    item.status = 'answered'
    item.answer = answer
  }
  return answers.filter(({ item }) => item.answer !== item.default).map(({ item }) => item.id)
}

export function formatClarificationFeedback(items: Clarification[], language: HeliosLanguage): string {
  return pick(language, '澄清选择：', 'Clarification decisions:') + '\n' + items.map(item => `${item.id}: ${clarificationValue(item)}`).join('\n')
}

export interface ClarificationRecordInput {
  /** Questions the requirements stage left open, with their proposed defaults. */
  items: ReadonlyArray<Clarification>
  /** Human input that resumed this stage, when the run had one. */
  feedback?: string | undefined
}

const RECORD_FEEDBACK_CHARS = 2000

/**
 * Render the clarification history as a section of the specification artifact.
 *
 * The history already lives in the run snapshot, but every later stage reads
 * the artifact, not the snapshot: a decision that never reaches the artifact is
 * invisible to them and to whoever reviews the delivery months later.
 *
 * Only what the host actually knows is recorded. A structured choice is a
 * decision; a question nobody answered is a proposed default, and saying a
 * human decided it would be false. The free-text answer that resumed a paused
 * stage is kept verbatim for the same reason.
 */
export function renderClarificationRecord(input: ClarificationRecordInput, language: HeliosLanguage): string {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const answered = input.items.filter(item => item.status === 'answered')
  const feedback = input.feedback?.trim()
  if (!input.items.length && !feedback) return ''
  const lines = [
    L('## 澄清记录', '## Clarification record'),
    '',
    L(
      '本节的问答来自需求阶段的决策表缺口分析；记为「人的决定」的条目属于本次需求，后续阶段按它执行，不再重新讨论。',
      'These questions come from the decision-table gap analysis in the requirements stage. Entries marked as a human decision are part of this requirement, and later stages follow them instead of reopening the question.',
    ),
    '',
  ]
  for (const item of input.items) {
    lines.push(`- **${item.id}** ${item.question}`)
    lines.push(item.status === 'answered'
      ? L(`  - 人的决定：${item.answer}`, `  - Human decision: ${item.answer}`)
      : L(`  - 建议默认：${item.default}`, `  - Proposed default: ${item.default}`))
  }
  if (feedback && !answered.length) {
    lines.push('', L('人的答复（原文）：', 'Human reply, verbatim:'), '', clipText(feedback, RECORD_FEEDBACK_CHARS))
  }
  return lines.join('\n')
}

/**
 * Append the clarification record to an artifact exactly once.
 *
 * An artifact that already carries the record, or a section the model wrote
 * itself, is left untouched, so the artifact never ends up with two competing
 * decision lists.
 */
export function withClarificationRecord(artifact: string, input: ClarificationRecordInput, language: HeliosLanguage): string {
  const section = renderClarificationRecord(input, language)
  if (!section) return artifact
  const heading = pick(language, '## 澄清记录', '## Clarification record')
  if (artifact.includes(heading)) return artifact
  const trimmed = artifact.trimEnd()
  return trimmed ? `${trimmed}\n\n${section}` : section
}
