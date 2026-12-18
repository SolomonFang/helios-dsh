import type { CheckFinding } from './checks.js'
import type { Contract } from './domain.js'
import { pick, type HeliosLanguage } from './language.js'

/**
 * Cross-artifact consistency between the requirements baseline and the design.
 *
 * Everything here is decidable from the artifacts the host already holds, so it
 * never costs a model call and never depends on the agent noticing its own
 * omission. The check is deliberately narrow: it answers "does the design
 * account for what the requirements committed to", not "is the design good".
 */
export interface DesignConsistencyInput {
  /** Acceptance criteria the requirements stage committed to. */
  acceptanceCriteria: ReadonlyArray<{ id: string; text: string }>
  /** Upstream decision-table contract, when the requirement produced one. */
  contract?: Contract | undefined
  /** The design artifact later stages will read. */
  artifact: string
}

const MAX_FINDINGS = 20
const MIN_ARTIFACT_LENGTH = 200

/**
 * Report design omissions that would otherwise surface only at review time,
 * after a full development pass has already been paid for.
 */
export function checkDesignConsistency(input: DesignConsistencyInput, language: HeliosLanguage = 'zh'): CheckFinding[] {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const findings: CheckFinding[] = []
  const push = (severity: CheckFinding['severity'], message: string) => {
    if (findings.length < MAX_FINDINGS) findings.push({ severity, message })
  }
  const artifact = input.artifact ?? ''

  if (artifact.trim().length < MIN_ARTIFACT_LENGTH) {
    push('high', L(
      `设计产物为空或过短（少于 ${MIN_ARTIFACT_LENGTH} 字符），后续阶段拿不到可执行方案。`,
      `The design artifact is empty or too short (under ${MIN_ARTIFACT_LENGTH} characters), so later stages receive no executable plan.`,
    ))
    return findings
  }

  const ids = input.acceptanceCriteria.map(criterion => criterion.id.trim()).filter(Boolean)
  if (!ids.length) {
    // Without a baseline there is nothing to check against, and that absence is
    // itself the finding: the design was approved against no stated criteria.
    push('high', L(
      '需求阶段没有产出验收标准，设计无法被逐条核对。',
      'The requirements stage produced no acceptance criteria, so the design cannot be checked against anything.',
    ))
  }

  const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))]
  if (duplicates.length) {
    push('high', L(
      `验收标准 ID 重复：${duplicates.slice(0, 5).join('、')}。后续阶段无法区分这些标准。`,
      `Duplicate acceptance criterion IDs: ${duplicates.slice(0, 5).join(', ')}. Later stages cannot tell these criteria apart.`,
    ))
  }

  const missing = [...new Set(ids)].filter(id => !containsIdentifier(artifact, id))
  if (missing.length) {
    push('high', L(
      `设计没有逐条落地 ${missing.length} 条验收标准：${missing.slice(0, 5).join('、')}${missing.length > 5 ? ` 等 ${missing.length} 条` : ''}。每条标准都应在设计产物中出现并写明实现位置与验证方式。`,
      `The design does not address ${missing.length} acceptance criteria: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length} in total` : ''}. Every criterion should appear in the design with its implementation location and verification method.`,
    ))
  }

  for (const dimension of input.contract?.dimensions ?? []) {
    // A dimension counts as covered when either its machine id or its display
    // name appears, because agents legitimately write the human label.
    if (containsIdentifier(artifact, dimension.id) || artifact.includes(dimension.name)) continue
    push('medium', L(
      `设计没有提到契约维度「${dimension.name}」（${dimension.id}），该维度的组合无法核对落地位置。`,
      `The design never mentions contract dimension "${dimension.name}" (${dimension.id}), so its combinations cannot be traced.`,
    ))
  }

  const undefinedCells = input.contract?.undefinedCells.length ?? 0
  if (undefinedCells > 0) {
    push('medium', L(
      `上游契约仍有 ${undefinedCells} 个未定义组合，设计不应在未确认的行为上继续推进；请先澄清，或把这些组合记为显式假设。`,
      `The upstream contract still has ${undefinedCells} undefined combinations; the design should not proceed on unconfirmed behaviour. Clarify them or record them as explicit assumptions.`,
    ))
  }

  return findings
}

/** Match a machine identifier on token boundaries so `AC-1` never matches `AC-10`. */
export function containsIdentifier(text: string, id: string): boolean {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^A-Za-z0-9_-])${escaped}([^A-Za-z0-9_-]|$)`).test(text)
}
