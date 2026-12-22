import type { Coverage } from './domain.js'

/** Ends every PRD-driven design must account for. */
export const REQUIRED_ENDS = [
  'entry',
  'frontend',
  'bff',
  'service',
  'config',
  'ddl',
  'message',
  'permission',
  'i18n',
  'gray',
  'telemetry',
  'openapi',
] as const

export const END_LABELS: Record<string, { zh: string; en: string }> = {
  entry: { zh: '入口/路由', en: 'entry/route' },
  frontend: { zh: '前端页面', en: 'frontend' },
  bff: { zh: 'BFF/网关', en: 'BFF/gateway' },
  service: { zh: '下游服务', en: 'downstream service' },
  config: { zh: '配置项', en: 'configuration' },
  ddl: { zh: 'DDL/索引', en: 'DDL/index' },
  message: { zh: '消息/定时任务', en: 'message/scheduler' },
  permission: { zh: '权限', en: 'permission' },
  i18n: { zh: '多语言', en: 'i18n' },
  gray: { zh: '灰度开关', en: 'feature flag' },
  telemetry: { zh: '监控/埋点', en: 'telemetry' },
  openapi: { zh: '外部契约', en: 'external contract' },
}

export interface CoverageFinding {
  severity: 'high' | 'medium' | 'low'
  message: string
}

export interface CoverageEvaluation {
  missing: string[]
  counts: { change: number; 'no-change': number; 'not-applicable': number }
  findings: CoverageFinding[]
}

export interface RepositoryCoverageInput {
  sourcePath: string
  output?: { coverage?: Coverage | undefined } | undefined
}

/** Required ends a single repository's own design output did not account for. */
export function repositoryCoverageGaps(
  executions: ReadonlyArray<RepositoryCoverageInput>,
  language: 'zh' | 'en' = 'zh',
): Array<{ sourcePath: string; missing: string[] }> {
  const gaps: Array<{ sourcePath: string; missing: string[] }> = []
  for (const execution of executions) {
    if (!execution.output) continue
    const missing = evaluateCoverage(execution.output.coverage ?? { cells: [] }, language).missing
    if (missing.length) gaps.push({ sourcePath: execution.sourcePath, missing })
  }
  return gaps
}

export function endLabel(end: string, language: 'zh' | 'en'): string {
  const label = END_LABELS[end]
  return label ? label[language] : end
}

/**
 * Check that a design covered every required end exactly once.
 *
 * Extra ends are allowed; duplicates are reported; a missing required end is
 * returned to the caller, which refuses to start development on an incomplete
 * impact map.
 */
export function evaluateCoverage(coverage: Coverage, language: 'zh' | 'en' = 'zh'): CoverageEvaluation {
  const findings: CoverageFinding[] = []
  const seen = new Set<string>()
  const present = new Set<string>()
  const counts = { change: 0, 'no-change': 0, 'not-applicable': 0 }
  for (const cell of coverage.cells) {
    const key = cell.end + '|' + (cell.repository ?? '')
    if (seen.has(key)) {
      findings.push({ severity: 'medium', message: (language === 'zh' ? '改动面矩阵重复声明了端：' : 'Coverage matrix declares the end twice: ') + endLabel(cell.end, language) })
      continue
    }
    seen.add(key)
    present.add(cell.end)
    counts[cell.decision] += 1
    if (!END_LABELS[cell.end]) {
      findings.push({ severity: 'low', message: (language === 'zh' ? '改动面矩阵包含未知端：' : 'Coverage matrix contains an unknown end: ') + cell.end })
    }
  }
  const missing = REQUIRED_ENDS.filter(end => !present.has(end))
  if (missing.length) {
    findings.push({
      severity: 'high',
      message: (language === 'zh' ? '改动面矩阵缺少必需的端：' : 'Coverage matrix is missing required ends: ') + missing.map(end => endLabel(end, language)).join(language === 'zh' ? '、' : ', '),
    })
  }
  return { missing: [...missing], counts, findings }
}
