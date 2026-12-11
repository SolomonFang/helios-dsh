import type { Contract, ContractRow, Clarification } from './domain.js'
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
