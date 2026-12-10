import type { Contract, ContractRow } from './domain.js'

export interface ContractFinding {
  severity: 'high' | 'medium' | 'low'
  message: string
}

export interface ContractEvaluation {
  totalCells: number
  undefinedCells: string[]
  undefinedCombos: Array<Record<string, string>>
  findings: ContractFinding[]
  truncated: boolean
  domainTruncated: boolean
}

const CELL_LIMIT = 5000
const UNDEFINED_LIMIT = 100

function cellLabel(contract: Contract, combo: Record<string, string>): string {
  return contract.dimensions
    .map(dimension => dimension.name + '=' + (combo[dimension.id] ?? '?'))
    .join(' 且 ')
}

/**
 * Check a decision table for completeness and referential integrity.
 *
 * Dimensions define the value domain; every row must assign every dimension to
 * a declared value; every combination without a row is an undefined cell.
 * The check is deterministic and never guesses a missing rule.
 */
export function evaluateContract(contract: Contract): ContractEvaluation {
  const findings: ContractFinding[] = []
  const ids = new Set<string>()
  const domain = new Map<string, Set<string>>()
  for (const dimension of contract.dimensions) {
    if (ids.has(dimension.id)) {
      findings.push({ severity: 'high', message: '维度 id 重复：' + dimension.id })
      continue
    }
    ids.add(dimension.id)
    if (new Set(dimension.values).size !== dimension.values.length) {
      findings.push({ severity: 'medium', message: '维度 ' + dimension.name + ' 存在重复取值' })
    }
    domain.set(dimension.id, new Set(dimension.values))
  }
  const seen = new Set<string>()
  const covered = new Set<string>()
  for (const row of contract.rows) {
    const missing = contract.dimensions.filter(dimension => row.when[dimension.id] === undefined)
    if (missing.length) {
      findings.push({ severity: 'high', message: '规则未覆盖维度 ' + missing.map(dimension => dimension.name).join('、') + '：' + row.then })
      continue
    }
    const unknown = contract.dimensions.filter(dimension => !domain.get(dimension.id)?.has(row.when[dimension.id] ?? ''))
    if (unknown.length) {
      findings.push({
        severity: 'high',
        message: '规则引用了未声明的取值：' + unknown.map(dimension => dimension.name + '=' + (row.when[dimension.id] ?? '')).join('、'),
      })
      continue
    }
    const key = keyOf(contract, row)
    if (seen.has(key)) {
      findings.push({ severity: 'medium', message: '重复规则：' + cellLabel(contract, row.when) })
      continue
    }
    seen.add(key)
    covered.add(key)
  }
  const combos = cartesian(contract)
  const totalCells = combos.length
  const domainCells = contract.dimensions.reduce((total, dimension) => total * dimension.values.length, 1)
  const domainTruncated = domainCells > CELL_LIMIT
  const undefinedCells: string[] = []
  const undefinedCombos: Array<Record<string, string>> = []
  let truncated = false
  for (const combo of combos) {
    const key = keyOf(contract, { when: combo })
    if (covered.has(key)) continue
    if (undefinedCells.length >= UNDEFINED_LIMIT) { truncated = true; break }
    undefinedCells.push(cellLabel(contract, combo))
    undefinedCombos.push(combo)
  }
  if (domainTruncated) truncated = true
  if (undefinedCells.length) {
    findings.push({
      severity: 'medium',
      message: '决策表有 ' + undefinedCells.length + ' 个未定义组合，需要澄清或显式标记为假设。',
    })
  }
  return { totalCells, undefinedCells, undefinedCombos, findings, truncated, domainTruncated }
}

function keyOf(contract: Contract, row: Pick<ContractRow, 'when'>): string {
  return contract.dimensions.map(dimension => dimension.id + '=' + (row.when[dimension.id] ?? '')).join('|')
}

function cartesian(contract: Contract): Array<Record<string, string>> {
  let combos: Array<Record<string, string>> = [{}]
  for (const dimension of contract.dimensions) {
    const next: Array<Record<string, string>> = []
    for (const combo of combos) {
      for (const value of dimension.values) {
        next.push({ ...combo, [dimension.id]: value })
        if (next.length > CELL_LIMIT) return next.slice(0, CELL_LIMIT)
      }
    }
    combos = next
  }
  return combos
}

/** One-line contract description for cards and summaries. */
export function contractSummary(contract: Contract): string {
  const parts = [contract.dimensions.length + ' 个维度', contract.rows.length + ' 条规则']
  if (contract.undefinedCells.length) parts.push(contract.undefinedCells.length + ' 个未定义组合')
  return parts.join(' · ')
}
