import type { CoverageCell, Coverage } from './domain.js'
import { matchesAny } from './glob.js'
import { pick, type HeliosLanguage } from './language.js'

/** Default file patterns per end; user configuration is merged over these. */
export const DEFAULT_END_PATTERNS: Record<string, string[]> = {
  entry: ['**/routes/**', '**/router/**', '**/menu/**', '**/*route*'],
  frontend: ['**/*.tsx', '**/*.jsx', '**/*.vue', '**/pages/**', '**/components/**', '**/*.css', '**/*.scss'],
  bff: ['**/bff/**', '**/gateway/**'],
  service: ['**/service/**', '**/controller/**', '**/impl/**', '**/api/**'],
  config: ['**/*.yml', '**/*.yaml', '**/*.properties', '**/*.env*'],
  ddl: ['**/*.sql', '**/migration/**', '**/liquibase/**'],
  message: ['**/consumer/**', '**/listener/**', '**/job/**', '**/scheduler/**'],
  permission: ['**/permission/**', '**/auth/**', '**/security/**'],
  i18n: ['**/locales/**', '**/i18n/**', '**/lang/**'],
  gray: ['**/gray/**', '**/toggle/**', '**/feature/**'],
  telemetry: ['**/metrics/**', '**/telemetry/**', '**/monitor/**', '**/log/**'],
  openapi: ['**/openapi/**', '**/swagger/**'],
}

export interface CheckFinding {
  severity: 'high' | 'medium' | 'low'
  message: string
}

function patternsFor(end: string, overrides: Record<string, string[]>): string[] {
  return overrides[end] ?? DEFAULT_END_PATTERNS[end] ?? []
}

/**
 * Compare the declared impact map with the files that actually changed.
 *
 * A declared-change end with no matching file, and a no-change end with a
 * matching file, are both contradictions between the plan and the delivery.
 * Repository-scoped cells only match files from the same repository.
 */
export function crossCheckCoverage(
  coverage: Coverage,
  files: Array<string | { path: string; repository?: string }>,
  overrides: Record<string, string[]> = {},
  language: HeliosLanguage = 'zh',
): CheckFinding[] {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const findings: CheckFinding[] = []
  const uniqueFiles = files.map(file => typeof file === 'string' ? { path: file } : file)
    .filter((file, index, all) => all.findIndex(candidate => candidate.path === file.path && candidate.repository === file.repository) === index)
  for (const cell of coverage.cells) {
    const patterns = patternsFor(cell.end, overrides)
    if (!patterns.length) continue
    const touched = uniqueFiles
      .filter(file => !cell.repository || file.repository === cell.repository)
      .map(file => file.path)
      .filter(file => matchesAny(file, patterns))
    if (cell.decision === 'change' && !touched.length) {
      findings.push({
        severity: 'medium',
        message: L(
          `改动面声明「${cell.end}」需要改动，但 diff 中没有匹配的文件（依据：${cell.reason}）。`,
          `The impact map marks "${cell.end}" as changed, but no diff file matches its patterns (rationale: ${cell.reason}).`,
        ),
      })
    }
    if (cell.decision !== 'change' && touched.length) {
      findings.push({
        severity: 'medium',
        message: L(
          `改动面声明「${cell.end}」不改动，但 diff 触及了 ${touched.slice(0, 3).join('、')}${touched.length > 3 ? ' 等 ' + touched.length + ' 个文件' : ''}。`,
          `The impact map marks "${cell.end}" as unchanged, but the diff touches ${touched.slice(0, 3).join(', ')}${touched.length > 3 ? ' and ' + touched.length + ' files' : ''}.`,
        ),
      })
    }
  }
  return findings
}
