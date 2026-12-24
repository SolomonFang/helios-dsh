import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, normalize, resolve } from 'node:path'
import type { RunSnapshot, StageOutput } from './domain.js'
import { runCrossEndSignal } from './cross-end.js'
import { pick, type HeliosLanguage } from './language.js'
import { isRequirementsStage, isReviewStage, isTestingStage } from './stage-kind.js'
import { findingFile, findingSource } from './finding-evidence.js'

/**
 * Latest requirements-like attempt by execution time.
 *
 * A custom workflow may declare more than one requirements-preset stage or
 * revisit one; taking the first stage in object order would silently compare a
 * later stage against an older baseline.
 */
function latestRequirementsExecution(run: RunSnapshot, excludeStageId?: string): StageOutput | undefined {
  let best: { output: StageOutput; at: number } | undefined
  for (const [id, definition] of Object.entries(run.workflow.stages)) {
    if (id === excludeStageId || !isRequirementsStage(id, run.agents[definition.agent]?.preset, definition.kind)) continue
    const execution = run.stages[id]?.history.findLast(item => item.output)
    if (!execution?.output) continue
    const at = Date.parse(execution.endedAt ?? execution.startedAt)
    const time = Number.isFinite(at) ? at : 0
    if (!best || time >= best.at) best = { output: execution.output, at: time }
  }
  return best?.output
}

/** The completed requirements-like output that defines the acceptance baseline. */
export function acceptanceBaseline(run: RunSnapshot, stageId: string): StageOutput | undefined {
  const output = latestRequirementsExecution(run, stageId)
  return output?.outcome === 'completed' ? output : undefined
}

/** Latest requirements-like output, including the one that selected change targets. */
export function requirementsOutput(run: RunSnapshot): StageOutput | undefined {
  return latestRequirementsExecution(run)
}

/** Repositories later stages must change, preferring explicit roles when present. */
export function changeRepositoryPaths(output: StageOutput): string[] {
  const roles = output.repositoryRoles ?? []
  return roles.length
    ? roles.filter(entry => entry.role === 'change').map(entry => entry.path)
    : output.repositoryPaths
}

/** Normalize an anchor/reference for tolerant cross-platform matching. */
function comparableAnchor(value: string): string {
  let text = value.trim()
  try {
    text = decodeURIComponent(text)
  } catch {
    // Keep the raw text when it is not valid percent-encoding.
  }
  return text
    .replace(/\\/gu, '/')
    .replace(/^\.\//u, '')
    .replace(/[.,;，。；:：、]+$/u, '')
    .replace(/\/+$/u, '')
    .toLowerCase()
}

function referenceHasAnchor(reference: string, anchor: string): boolean {
  const expected = comparableAnchor(anchor)
  return expected.length >= 3 && comparableAnchor(reference).includes(expected)
}

/** Canonicalize a selected repository path for duplicate/overlap checks. */
function comparableRepositoryPath(path: string): string {
  const absolute = resolve(path)
  let canonical = absolute
  try {
    canonical = realpathSync(absolute)
  } catch {
    // The model may name an undiscovered path; normalization still handles
    // trailing separators and relative segments.
  }
  const normalized = normalize(canonical)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** One-line preview of a long criterion so the failure names what changed. */
function previewText(text: string, limit = 220): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length <= limit ? flat : flat.slice(0, limit) + '…'
}

/** Which of the requested evidence kinds a criterion still lacks. */
function missingKinds(criterion: StageOutput['acceptanceCriteria'][number], kinds: Array<'code' | 'review' | 'test'>): string {
  const missing = kinds.filter(kind => !criterion.evidence.some(evidence => evidence.kind === kind))
  return [...missing, ...(criterion.status !== 'met' && criterion.status !== 'deferred' ? ['status=' + criterion.status] : [])].join(', ')
}

export function validateEvidence(run: RunSnapshot, stageId: string, preset: string, output: StageOutput, language: HeliosLanguage = 'en'): void {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const seen = new Map<string, number>()
  for (const criterion of output.acceptanceCriteria) {
    seen.set(criterion.id, (seen.get(criterion.id) ?? 0) + 1)
  }
  const duplicates = [...seen.entries()].filter(([, count]) => count > 1).map(([id]) => id)
  if (duplicates.length) {
    throw new Error(L(
      `验收标准 ID 重复：${duplicates.join('、')}。每条标准只能出现一次，后续阶段按 ID 原样沿用。`,
      `Duplicate acceptance criterion id: ${duplicates.join(', ')}. Each criterion may appear once; later stages reuse the id verbatim.`,
    ))
  }
  const ids = new Set(seen.keys())
  // A repository cannot be both a change target and a non-change target. The
  // requirements prompt keeps baselines out of repositoryPaths, but this guard
  // catches a contradictory structured output on every stage.
  const exclusions = new Set((output.repositoryExclusions ?? []).map(entry => comparableRepositoryPath(entry.path)))
  const overlap = output.repositoryPaths.filter(path => exclusions.has(comparableRepositoryPath(path)))
  if (overlap.length) {
    throw new Error(L(
      `仓库不能同时出现在 repositoryPaths 和 repositoryExclusions：${overlap.join('、')}。repositoryPaths 只放后续需要改动的仓库，基线/对照仓库请只放进 repositoryExclusions。`,
      `A repository cannot be both a change target and an exclusion: ${overlap.join(', ')}. repositoryPaths may contain only repositories that must change; keep baseline/counterpart repositories in repositoryExclusions only.`,
    ))
  }
  const requirementsStage = isRequirementsStage(stageId, preset, run.workflow.stages[stageId]?.kind)
  if (!requirementsStage && output.contract && requirementsOutput(run)?.contract) {
    throw new Error(L(
      '设计及后续阶段不得重新定义决策表：requirements 已提供 contract。请按上游维度 id/取值逐格说明实现与验证，不要返回新的 contract。',
      'Design and later stages must not redefine the decision table: requirements already provided the contract. Use the upstream dimension ids/values for per-cell implementation and verification instead of returning a new contract.',
    ))
  }
  if (requirementsStage && output.outcome === 'completed' && !output.acceptanceCriteria.length) {
    throw new Error(L(
      '需求阶段判定完成时必须给出至少一条验收标准（acceptanceCriteria 不能为空）。',
      'Requirements cannot complete without at least one acceptance criterion.',
    ))
  }
  // Requirements is the only stage whose text is not derived from an upstream
  // baseline, so it must supply the real wording that later stages reuse.
  if (requirementsStage && output.acceptanceCriteria.some(criterion => !criterion.text.trim())) {
    throw new Error(L(
      '需求阶段必须给出每条验收标准的完整文本（acceptanceCriteria[].text 不能为空）；后续阶段按该文本原样沿用。',
      'The requirements stage must provide the full text of every acceptance criterion; later stages reuse it verbatim.',
    ))
  }
  if (requirementsStage && output.outcome === 'completed' && (run.spec?.decisionTables ?? 0) > 0 && !output.contract) {
    throw new Error(L(
      `需求包含 ${run.spec?.decisionTables} 张决策表；需求阶段必须返回 contract.dimensions 与 contract.rows，才能校验未定义的组合。`,
      `The requirement package contains ${run.spec?.decisionTables} decision table(s); the requirements stage must return contract.dimensions and contract.rows so undefined combinations can be checked.`,
    ))
  }
  const roles = output.repositoryRoles ?? []
  if (requirementsStage && output.outcome === 'completed' && (output.repositoryPaths.length || (output.repositoryExclusions?.length ?? 0) || roles.length)) {
    if (!roles.length) {
      throw new Error(L(
        '需求阶段选择了仓库但没有返回 repositoryRoles。请为每个仓库返回 {path, role}，role 只能为 change、baseline 或 excluded；repositoryPaths 必须恰好等于 role=change 的仓库。',
        'The requirements stage selected repositories without repositoryRoles. Return {path, role} for every repository; role must be change, baseline or excluded, and repositoryPaths must equal the role=change set.',
      ))
    }
    const roleByPath = new Map<string, { path: string; role: string }>()
    const issues: string[] = []
    for (const entry of roles) {
      const key = comparableRepositoryPath(entry.path)
      const existing = roleByPath.get(key)
      if (existing && existing.role !== entry.role) {
        issues.push(L(
          `仓库 ${entry.path} 的 role 不一致（${existing.role} / ${entry.role}）。`,
          `Repository ${entry.path} has conflicting roles (${existing.role} / ${entry.role}).`,
        ))
      }
      roleByPath.set(key, entry)
    }
    const pathSet = new Set(output.repositoryPaths.map(comparableRepositoryPath))
    const exclusionEntries = output.repositoryExclusions ?? []
    const exclusionSet = new Set(exclusionEntries.map(entry => comparableRepositoryPath(entry.path)))
    for (const path of output.repositoryPaths) {
      const entry = roleByPath.get(comparableRepositoryPath(path))
      if (!entry) {
        issues.push(L(`仓库 ${path} 缺少 role。`, `Repository ${path} has no role.`))
      } else if (entry.role !== 'change') {
        issues.push(L(
          `仓库 ${path} 的 role=${entry.role}，但它出现在 repositoryPaths 中；只有 change 才能作为改动目标。`,
          `Repository ${path} is role=${entry.role} but appears in repositoryPaths; only change may be a change target.`,
        ))
      }
    }
    for (const entry of roles) {
      if (entry.role === 'change' && !pathSet.has(comparableRepositoryPath(entry.path))) {
        issues.push(L(
          `role=change 的仓库 ${entry.path} 未出现在 repositoryPaths。`,
          `Repository ${entry.path} is role=change but does not appear in repositoryPaths.`,
        ))
      }
    }
    for (const exclusion of exclusionEntries) {
      const entry = roleByPath.get(comparableRepositoryPath(exclusion.path))
      if (!entry) {
        issues.push(L(`排除仓 ${exclusion.path} 缺少 role。`, `Excluded repository ${exclusion.path} has no role.`))
      } else if (entry.role === 'change') {
        issues.push(L(
          `排除仓 ${exclusion.path} 的 role=change，不能同时作为排除仓。`,
          `Excluded repository ${exclusion.path} is role=change and cannot also be an exclusion.`,
        ))
      }
    }
    for (const entry of roles) {
      if (entry.role !== 'change' && !exclusionSet.has(comparableRepositoryPath(entry.path))) {
        issues.push(L(
          `role=${entry.role} 的仓库 ${entry.path} 未出现在 repositoryExclusions。`,
          `Repository ${entry.path} is role=${entry.role} but does not appear in repositoryExclusions.`,
        ))
      }
    }
    for (const entry of roles) {
      const key = comparableRepositoryPath(entry.path)
      if (!pathSet.has(key) && !exclusionSet.has(key)) {
        issues.push(L(
          `仓库 ${entry.path} 的 role 未对应 repositoryPaths 或 repositoryExclusions。`,
          `Repository ${entry.path} has a role but appears in neither repositoryPaths nor repositoryExclusions.`,
        ))
      }
    }
    if (issues.length) {
      throw new Error(L(
        `repositoryRoles 与仓库选择不一致：\n- ${issues.join('\n- ')}`,
        `repositoryRoles is inconsistent with the repository selection:\n- ${issues.join('\n- ')}`,
      ))
    }
  }
  if (requirementsStage && output.outcome === 'completed') {
    const signal = runCrossEndSignal(run)
    if (signal.required) {
      const comparisons = output.repositoryComparisons ?? []
      const comparisonPathSet = new Set(output.repositoryPaths.map(comparableRepositoryPath))
      const comparisonExclusionSet = new Set((output.repositoryExclusions ?? []).map(entry => comparableRepositoryPath(entry.path)))
      const issues: string[] = []
      if (!comparisons.length) {
        issues.push(L(
          '缺少 repositoryComparisons：必须记录至少一次对端对照。',
          'Missing repositoryComparisons: at least one counterpart comparison is required.',
        ))
      }
      for (const comparison of comparisons) {
        if (comparison.reference.trim().length < 3) {
          issues.push(L(
            `对端 ${comparison.path} 的 reference 太短，必须写实际读取的文件、接口或符号。`,
            `Comparison ${comparison.path} has a too-short reference; name the file, interface or symbol that was read.`,
          ))
        }
        if (comparison.detail.trim().length < 12) {
          issues.push(L(
            `对端 ${comparison.path} 的 detail 太短，必须写明差异或对照结论。`,
            `Comparison ${comparison.path} has a too-short detail; state the difference or conclusion.`,
          ))
        }
        const key = comparableRepositoryPath(comparison.path)
        if (!comparisonPathSet.has(key) && !comparisonExclusionSet.has(key)) {
          issues.push(L(
            `对端 ${comparison.path} 未出现在 repositoryPaths 或 repositoryExclusions 中。`,
            `Comparison repository ${comparison.path} appears in neither repositoryPaths nor repositoryExclusions.`,
          ))
        }
      }
      if (output.repositoryPaths.length <= 1 && !comparisons.some(comparison => comparisonExclusionSet.has(comparableRepositoryPath(comparison.path)))) {
        issues.push(L(
          '对端不在 repositoryPaths 中时，至少一条 repositoryComparisons 必须对应 repositoryExclusions 中的基线/排除仓库。',
          'When the counterpart is not a change target, at least one repositoryComparisons entry must match a repositoryExclusions path.',
        ))
      }
      if (signal.anchors.length && !comparisons.some(comparison => signal.anchors.some(anchor => referenceHasAnchor(comparison.reference, anchor)))) {
        issues.push(L(
          `repositoryComparisons 的 reference 必须包含至少一个可用锚点：${signal.anchors.join('、')}。`,
          `At least one repositoryComparisons reference must include an available anchor: ${signal.anchors.join(', ')}.`,
        ))
      }
      if (issues.length) {
        throw new Error(L(
          `这是端间差异（${signal.labels.join('、') || '跨端'}）；跨端对照证据不完整：\n- ${issues.join('\n- ')}`,
          `This is a cross-platform discrepancy (${signal.labels.join(', ') || 'cross-platform'}); cross-platform comparison evidence is incomplete:\n- ${issues.join('\n- ')}`,
        ))
      }
    }
  }
  const baseline = acceptanceBaseline(run, stageId)
  if (baseline) {
    const expected = new Map(baseline.acceptanceCriteria.map(criterion => [criterion.id, criterion.text]))
    const missing = [...expected.keys()].filter(id => !ids.has(id))
    const unexpected = [...ids].filter(id => !expected.has(id))
    if (missing.length || unexpected.length) {
      const open = language === 'zh' ? '（' : ' ('
      const close = language === 'zh' ? '）' : ')'
      const missingDetail = missing.slice(0, 5)
        .map(id => `${id}${open}${previewText(expected.get(id) ?? '')}${close}`)
        .join('; ')
      throw new Error(L(
        `验收标准必须沿用需求基线；missing: ${missingDetail || 'none'}；unexpected: ${unexpected.join(', ') || 'none'}。缺失通常是范围被悄悄收窄：恢复原标准（本仓库不适用用 not_applicable），新增项写进 findings。`,
        `Acceptance criteria must preserve the requirements baseline; missing: ${missingDetail || 'none'}; unexpected: ${unexpected.join(', ') || 'none'}. Missing criteria usually mean the scope was narrowed silently: restore them (mark not_applicable where this repository does not apply) and report new items as findings.`,
      ))
    }
    // Later stages do not own the criterion text: the requirements baseline
    // does. Whatever the model echoed back is discarded instead of compared,
    // because a re-rendered wording — added code ticks, `、` turned into `/`,
    // spaces inserted around a slash — is a presentation difference, not a
    // scope change, and must not fail an otherwise correct stage. Only the id
    // set is compared, so a dropped or invented criterion still fails.
    for (const criterion of output.acceptanceCriteria) {
      const source = expected.get(criterion.id)
      if (source !== undefined) criterion.text = source
    }
  }
  const applicable = output.acceptanceCriteria.filter(criterion => criterion.status !== 'not_applicable')
  // `deferred` is a verification gap the stage hands to a human gate: the work
  // and review evidence must still exist, but the stage cannot run the check.
  const incompleteCriteria = (kinds: Array<'code' | 'review' | 'test'>) => applicable
    .filter(criterion => (criterion.status !== 'met' && criterion.status !== 'deferred')
      || kinds.some(kind => !criterion.evidence.some(evidence => evidence.kind === kind)))
    .map(criterion => `${criterion.id}${language === 'zh' ? '（缺 ' : ' (missing '}${missingKinds(criterion, kinds)}${language === 'zh' ? '）' : ')'}`)
  if (isReviewStage(stageId, preset, run.workflow.stages[stageId]?.kind) && output.outcome === 'approved') {
    if (!output.acceptanceCriteria.length || !applicable.some(criterion => criterion.status === 'met')) {
      throw new Error(L(
        '评审通过需要至少一条 status=met 的适用验收标准；当前没有。',
        'Review approval requires at least one met applicable acceptance criterion.',
      ))
    }
    const incomplete = incompleteCriteria(['code', 'review'])
    if (incomplete.length) {
      throw new Error(L(
        `评审通过需要每条适用验收标准同时具备 code 与 review 证据：${incomplete.join('; ')}`,
        `Review approval requires code and review evidence for every applicable acceptance criterion: ${incomplete.join('; ')}`,
      ))
    }
    const blocking = output.findings.filter(finding => finding.severity === 'critical' || finding.severity === 'high')
    if (blocking.length) {
      const list = blocking.slice(0, 3).map(finding => `[${finding.severity}] ${previewText(finding.message, 120)}`).join('; ')
      throw new Error(L(
        `评审存在 ${blocking.length} 条 critical/high 级问题，不能通过：${list}${blocking.length > 3 ? ' …' : ''}`,
        `Review cannot be approved with ${blocking.length} critical/high severity finding(s): ${list}${blocking.length > 3 ? ' …' : ''}`,
      ))
    }
  }
  if (isTestingStage(stageId, preset, run.workflow.stages[stageId]?.kind) && output.outcome === 'passed') {
    if (!output.acceptanceCriteria.length || !applicable.some(criterion => criterion.status === 'met')) {
      throw new Error(L(
        '测试通过需要至少一条 status=met 的适用验收标准；当前没有。',
        'Testing cannot pass without at least one met applicable acceptance criterion.',
      ))
    }
    const incomplete = incompleteCriteria(['code', 'test'])
    if (incomplete.length) {
      throw new Error(L(
        `测试通过需要每条适用验收标准同时具备 code 与 test 证据：${incomplete.join('; ')}`,
        `Testing cannot pass without code and test evidence for every applicable acceptance criterion: ${incomplete.join('; ')}`,
      ))
    }
    if (!output.checks.some(check => check.status === 'passed')) {
      throw new Error(L(
        '测试通过需要至少一条 status=passed 的检查记录。',
        'Testing cannot pass without at least one passed validation check.',
      ))
    }
    const failed = output.checks.filter(check => check.status === 'failed')
    if (failed.length) {
      throw new Error(L(
        `测试存在 ${failed.length} 条 failed 检查，不能通过：${failed.slice(0, 3).map(check => check.name).join('; ')}`,
        `Testing cannot pass with ${failed.length} failed validation check(s): ${failed.slice(0, 3).map(check => check.name).join('; ')}`,
      ))
    }
  }
}

/** A code citation that no longer resolves inside the repository. */
export interface StaleEvidence {
  severity: 'medium'
  message: string
  file: string
  code: string
}

const CODE_EXTENSIONS = /\.(?:[cm]?[jt]sx?|vue|svelte|java|kt|kts|scala|py|go|rs|rb|php|cs|swift|sql|ya?ml|json|toml|gradle|xml|css|scss|less|md|sh)$/i
const MAX_REFERENCES = 200
const MAX_STALE = 20

/**
 * Report code evidence that cites a file missing from the final tree.
 *
 * Batching makes this failure mode real: a later batch can rename or delete the
 * file an earlier batch cited, and nothing else notices because evidence is only
 * validated structurally. Only references shaped like an in-repository path are
 * checked — interface names, symbols and prose are left alone.
 */
export function staleCodeEvidence(output: StageOutput, root: string, language: HeliosLanguage = 'en'): StaleEvidence[] {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const findings: StaleEvidence[] = []
  const seen = new Set<string>()
  let checked = 0
  for (const criterion of output.acceptanceCriteria) {
    if (criterion.status !== 'met') continue
    for (const evidence of criterion.evidence) {
      if (evidence.kind !== 'code') continue
      if (checked >= MAX_REFERENCES) return findings
      checked += 1
      if (!evidence.reference) continue
      const candidate = pathCandidate(evidence.reference)
      if (!candidate || seen.has(candidate)) continue
      seen.add(candidate)
      if (existsSync(resolve(root, candidate))) continue
      const messageCandidate = candidate.length <= 400 ? candidate : candidate.slice(0, 400) + '…'
      findings.push({
        severity: 'medium',
        file: findingFile(candidate, `acceptanceCriteria.${criterion.id}`),
        code: findingSource({ criterion: criterion.id, evidence }),
        message: L(
          `验收标准 ${criterion.id} 声称已满足，但证据引用的文件在最终树中不存在：${messageCandidate}。分批或重构可能让引用过期，请更新引用或确认改动仍在。`,
          `Acceptance criterion ${criterion.id} is marked met, but its evidence cites a file missing from the final tree: ${messageCandidate}. Batching or refactoring can leave the citation stale; update it or confirm the change still exists.`,
        ),
      })
      if (findings.length >= MAX_STALE) return findings
    }
  }
  return findings
}

/** Extract an in-repository relative path, or undefined for anything else. */
function pathCandidate(reference: string): string | undefined {
  const trimmed = reference.trim()
  if (!trimmed || trimmed.includes(' ') || isAbsolute(trimmed) || trimmed.includes('..')) return undefined
  // Strip a trailing line anchor such as `src/a.ts:12` or `src/a.ts#L12`.
  const withoutAnchor = trimmed.replace(/[:#](?:L)?\d+.*$/, '')
  if (!withoutAnchor || !CODE_EXTENSIONS.test(withoutAnchor)) return undefined
  return withoutAnchor
}
