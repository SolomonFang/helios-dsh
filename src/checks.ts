import type { ChangeList, ChecksConfig, CoverageCell, Coverage } from './domain.js'
import { matchesAny } from './glob.js'
import { pick, type HeliosLanguage } from './language.js'
import { findingFile, findingSource } from './finding-evidence.js'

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

/**
 * Shared test, build and CI plumbing. These files normally affect every future
 * change, so an edit made to unblock a single task deserves an explicit human
 * decision instead of riding along as an ordinary product diff.
 */
export const DEFAULT_PROTECTED_PATTERNS = [
  '**/test-setup.*',
  '**/setupTests.*',
  '**/jest.setup.*',
  '**/vitest.setup.*',
  '**/.mocharc.*',
  '**/jest.config.*',
  '**/vitest.config.*',
  '**/karma.conf.*',
  '**/playwright.config.*',
  '**/cypress.config.*',
  '**/webpack.config.*',
  '**/rspack.config.*',
  '**/vite.config.*',
  '**/tsconfig*.json',
  '**/.babelrc*',
  '**/babel.config.*',
  '**/package.json',
  '**/package-lock.json',
  '**/pnpm-lock.yaml',
  '**/yarn.lock',
  '**/.github/**',
  '**/.gitlab-ci.yml',
  '**/Jenkinsfile',
]

export interface ProtectedChange {
  path: string
  repository: string
}

/** Changed files matching shared infrastructure patterns, stable by repository and path. */
export function findProtectedChanges(changes: ChangeList | undefined, extraPatterns: string[] = []): ProtectedChange[] {
  const patterns = [...DEFAULT_PROTECTED_PATTERNS, ...extraPatterns]
  const seen = new Set<string>()
  const found: ProtectedChange[] = []
  for (const set of changes?.sets ?? []) {
    if (set.error || set.truncated) continue
    for (const file of set.files) {
      if (!matchesAny(file.path, patterns)) continue
      const key = `${set.sourcePath}\u0000${file.path}`
      if (seen.has(key)) continue
      seen.add(key)
      found.push({ path: file.path, repository: set.sourcePath })
    }
  }
  return found
}

export function protectedChangeFindings(
  changes: ChangeList | undefined,
  extraPatterns: string[],
  language: HeliosLanguage = 'zh',
): CheckFinding[] {
  const changesByRepository = new Map<string, string[]>()
  for (const change of findProtectedChanges(changes, extraPatterns)) {
    const paths = changesByRepository.get(change.repository) ?? []
    paths.push(change.path)
    changesByRepository.set(change.repository, paths)
  }
  return [...changesByRepository].map(([repository, paths]) => ({
    severity: 'medium',
    file: findingFile(paths[0], 'checks.protectedPaths'),
    code: findingSource({ paths, repository }),
    message: language === 'zh'
      ? `改动触及受保护的基础设施文件（${repository}）：${paths.slice(0, 5).join('、')}${paths.length > 5 ? ` 等 ${paths.length} 个文件` : ''}。这类改动可能影响后续全部交付，需要人工确认是否属于当前需求范围。`
      : `The delivery touches protected infrastructure files (${repository}): ${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` and ${paths.length} files` : ''}. Such changes can affect every later delivery and need explicit human confirmation that they belong to this requirement.`,
  }))
}

export interface CheckFinding {
  severity: 'high' | 'medium' | 'low'
  message: string
  file?: string
  code?: string
}

export function reviewChangeSetProblem(changes: ChangeList | undefined, language: HeliosLanguage = 'zh'): string | undefined {
  const L = (zh: string, en: string) => pick(language, zh, en)
  if (!changes) {
    return L('真实 diff 尚未采集，不能执行改动面评审；请先刷新变更后重试。', 'The real diff is unavailable, so the coverage review cannot run; refresh changes and retry.')
  }
  const failed = changes.sets.filter(set => set.error)
  if (failed.length) {
    return L(
      `真实 diff 采集失败，不能跳过改动面评审：${failed.map(set => `${set.sourcePath}: ${set.error}`).join('；')}`,
      `The real diff could not be collected, so the coverage review cannot be skipped: ${failed.map(set => `${set.sourcePath}: ${set.error}`).join('; ')}`,
    )
  }
  if (changes.truncated) {
    return L('真实 diff 文件清单被截断，不能据此完成改动面评审；请缩小交付范围或提高清单上限。', 'The real diff file list is truncated, so it cannot support a complete coverage review; reduce the delivery scope or raise the file-list limit.')
  }
  const sensitive = changes.sets.flatMap(set => set.files
    .filter(file => file.diffPreview?.reason === 'sensitive')
    .map(file => `${set.sourcePath}: ${file.path}`))
  if (sensitive.length) {
    return L(
      `交付含有未向评审披露内容的敏感文件，不能判定为完整评审：${sensitive.slice(0, 3).join('；')}。请移除敏感更改后重试。`,
      `Sensitive files were withheld from review, so this is not a complete review: ${sensitive.slice(0, 3).join('; ')}. Remove the sensitive changes and retry.`,
    )
  }
  return undefined
}

export function coverageMismatchProblem(
  findings: CheckFinding[],
  policy: ChecksConfig['onMismatch'],
  language: 'zh' | 'en' = 'zh',
): string | undefined {
  if (policy !== 'block' || !findings.length) return undefined
  const detail = findings.slice(0, 3).map(finding => finding.message).join(language === 'zh' ? '；' : '; ')
  return language === 'zh'
    ? `改动面与真实 diff 不一致，已按 checks.onMismatch=block 阻止评审通过：${detail}`
    : `The impact map differs from the real diff; checks.onMismatch=block rejected the review: ${detail}`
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
    const touchedFiles = uniqueFiles
      .filter(file => !cell.repository || file.repository === cell.repository)
      .filter(file => matchesAny(file.path, patterns))
    const touched = touchedFiles.map(file => file.path)
    const file = findingFile(touched[0], `coverage.cells.${cell.end}`)
    const code = findingSource({ cell, files: touchedFiles })
    const messageFiles = touched.map(path => path.length <= 400 ? path : path.slice(0, 400) + '…')
    if (cell.decision === 'change' && !touched.length) {
      findings.push({
        severity: 'medium',
        file,
        code,
        message: L(
          `改动面声明「${cell.end}」需要改动，但 diff 中没有匹配的文件（依据：${cell.reason}）。`,
          `The impact map marks "${cell.end}" as changed, but no diff file matches its patterns (rationale: ${cell.reason}).`,
        ),
      })
    }
    if (cell.decision !== 'change' && touched.length) {
      findings.push({
        severity: 'medium',
        file,
        code,
        message: L(
          `改动面声明「${cell.end}」不改动，但 diff 触及了 ${messageFiles.slice(0, 3).join('、')}${touched.length > 3 ? ' 等 ' + touched.length + ' 个文件' : ''}。`,
          `The impact map marks "${cell.end}" as unchanged, but the diff touches ${messageFiles.slice(0, 3).join(', ')}${touched.length > 3 ? ' and ' + touched.length + ' files' : ''}.`,
        ),
      })
    }
  }
  return findings
}
