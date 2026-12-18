import type { CheckFinding } from './checks.js'
import type { PrincipleRule } from './domain.js'
import { matchesAny } from './glob.js'
import { pick, type HeliosLanguage } from './language.js'

/**
 * Evaluate a project's declared principles against the actual delivery.
 *
 * A principle is only worth declaring if the host can decide it, so every rule
 * here reads data the plugin already holds: the changed-file list, the publish
 * record and the requirement's own links. Nothing depends on a model agreeing
 * that its work respects the principle.
 */
export interface PrincipleInput {
  rules: ReadonlyArray<PrincipleRule>
  /** Changed files from the real diff, with the repository they belong to. */
  files: ReadonlyArray<{ path: string; repository?: string }>
  publish?: { status: string } | undefined
  /** True when the requirement links an interface document that must be written back. */
  interfaceRequired: boolean
}

export function evaluatePrinciples(input: PrincipleInput, language: HeliosLanguage = 'zh'): CheckFinding[] {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const findings: CheckFinding[] = []

  for (const rule of input.rules) {
    if (rule.kind === 'forbidden-paths') {
      const violations = input.files
        .filter(file => matchesAny(file.path, rule.paths))
        .map(file => file.repository ? `${file.repository}: ${file.path}` : file.path)
      if (!violations.length) continue
      findings.push({
        severity: 'high',
        message: L(
          `违反项目原则「${rule.id}」${rule.description ? `（${rule.description}）` : ''}：改动触及了不允许修改的文件 ${violations.slice(0, 3).join('、')}${violations.length > 3 ? ` 等 ${violations.length} 个` : ''}。`,
          `Principle "${rule.id}"${rule.description ? ` (${rule.description})` : ''} is violated: the change touches files that may not be modified — ${violations.slice(0, 3).join(', ')}${violations.length > 3 ? ` and ${violations.length} in total` : ''}.`,
        ),
      })
      continue
    }
    if (rule.kind === 'max-changed-files') {
      if (input.files.length <= rule.limit) continue
      findings.push({
        severity: 'medium',
        message: L(
          `违反项目原则「${rule.id}」${rule.description ? `（${rule.description}）` : ''}：本次改动 ${input.files.length} 个文件，超过上限 ${rule.limit} 个，需要拆分或说明范围。`,
          `Principle "${rule.id}"${rule.description ? ` (${rule.description})` : ''} is exceeded: this change touches ${input.files.length} files, above the limit of ${rule.limit}. Split it or justify the scope.`,
        ),
      })
      continue
    }
    // Explicit rather than falling through: a fourth kind must not silently be
    // treated as publish-required.
    if (rule.kind !== 'publish-required') continue
    if (!input.interfaceRequired) continue
    if (input.publish?.status === 'written' || input.publish?.status === 'already-written') continue
    findings.push({
      severity: 'high',
      message: L(
        `违反项目原则「${rule.id}」${rule.description ? `（${rule.description}）` : ''}：需求链接了接口文档，但本次没有把接口契约写回文档（当前状态：${input.publish?.status ?? '未回写'}）。`,
        `Principle "${rule.id}"${rule.description ? ` (${rule.description})` : ''} is violated: the requirement links an interface document, but the contract was not written back (current state: ${input.publish?.status ?? 'not published'}).`,
      ),
    })
  }
  return findings
}

/** One line per rule, for the stage prompt and the run card. */
export function describePrinciples(rules: ReadonlyArray<PrincipleRule>, language: HeliosLanguage = 'zh'): string[] {
  return rules.map(rule => {
    const detail = rule.kind === 'forbidden-paths'
      ? pick(language, `不得修改 ${rule.paths.join('、')}`, `do not modify ${rule.paths.join(', ')}`)
      : rule.kind === 'max-changed-files'
        ? pick(language, `改动文件不超过 ${rule.limit} 个`, `at most ${rule.limit} changed files`)
        : pick(language, '接口契约必须写回接口文档', 'the interface contract must be written back to the interface document')
    return rule.description ? `- ${rule.id}: ${rule.description}（${detail}）` : `- ${rule.id}: ${detail}`
  })
}
