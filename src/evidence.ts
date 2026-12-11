import type { RunSnapshot, StageOutput } from './domain.js'
import { latestOutput } from './format.js'
import { runCrossEndSignal } from './cross-end.js'
import { pick, type HeliosLanguage } from './language.js'
import { isRequirementsStage, isReviewStage, isTestingStage } from './stage-kind.js'

/** The completed requirements-like output that defines the acceptance baseline. */
export function acceptanceBaseline(run: RunSnapshot, stageId: string): StageOutput | undefined {
  const entry = Object.entries(run.workflow.stages).find(([id, definition]) =>
    id !== stageId
    && isRequirementsStage(id, run.agents[definition.agent]?.preset)
    && latestOutput(run, id)?.outcome === 'completed',
  )
  return entry ? latestOutput(run, entry[0]) : undefined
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
  const requirementsStage = isRequirementsStage(stageId, preset)
  if (requirementsStage && output.outcome === 'completed' && !output.acceptanceCriteria.length) {
    throw new Error(L(
      '需求阶段判定完成时必须给出至少一条验收标准（acceptanceCriteria 不能为空）。',
      'Requirements cannot complete without at least one acceptance criterion.',
    ))
  }
  if (requirementsStage && output.outcome === 'completed' && (run.spec?.decisionTables ?? 0) > 0 && !output.contract) {
    throw new Error(L(
      `需求包含 ${run.spec?.decisionTables} 张决策表；需求阶段必须返回 contract.dimensions 与 contract.rows，才能校验未定义的组合。`,
      `The requirement package contains ${run.spec?.decisionTables} decision table(s); the requirements stage must return contract.dimensions and contract.rows so undefined combinations can be checked.`,
    ))
  }
  if (requirementsStage && output.outcome === 'completed') {
    // A cross-platform requirement needs the counterpart implementation as
    // evidence. Skipping it is allowed only with an explicit, verifiable reason.
    const signal = runCrossEndSignal(run)
    const excluded = (output.repositoryExclusions ?? []).filter(entry => entry.reason.trim().length >= 12)
    if (signal.required && output.repositoryPaths.length <= 1 && !excluded.length) {
      throw new Error(L(
        `这是端间差异（${signal.labels.join('、') || '跨端'}）；判定完成前必须与对端实现对照，或在 repositoryExclusions 写明可核验理由${signal.anchors.length ? `（可用锚点：${signal.anchors.join('、')}）` : ''}。`,
        `This is a cross-platform discrepancy (${signal.labels.join(', ') || 'cross-platform'}); completed requires either a comparison with a counterpart repository or repositoryExclusions carrying a verifiable reason${signal.anchors.length ? `; anchors: ${signal.anchors.join(', ')}` : ''}.`,
      ))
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
    const changed = output.acceptanceCriteria.filter(criterion => expected.get(criterion.id) !== criterion.text)
    if (changed.length) {
      const detail = changed.slice(0, 3).map(criterion => [
        `- ${criterion.id}`,
        `  baseline: ${previewText(expected.get(criterion.id) ?? '')}`,
        `  returned: ${previewText(criterion.text)}`,
      ].join('\n')).join('\n')
      const more = changed.length > 3 ? `\n- …and ${changed.length - 3} more` : ''
      throw new Error(L(
        `验收标准文本在需求之后不得修改：${changed.map(criterion => criterion.id).join('、')}\n${detail}${more}\n验收标准文本必须原样沿用；要补充细化请写进 summary、findings 或 artifact。`,
        `Acceptance criterion text must not change after requirements: ${changed.map(criterion => criterion.id).join(', ')}\n${detail}${more}\nRestore the baseline text verbatim; put refinement in summary, findings or the artifact instead.`,
      ))
    }
  }
  const applicable = output.acceptanceCriteria.filter(criterion => criterion.status !== 'not_applicable')
  // `deferred` is a verification gap the stage hands to a human gate: the work
  // and review evidence must still exist, but the stage cannot run the check.
  const incompleteCriteria = (kinds: Array<'code' | 'review' | 'test'>) => applicable
    .filter(criterion => (criterion.status !== 'met' && criterion.status !== 'deferred')
      || kinds.some(kind => !criterion.evidence.some(evidence => evidence.kind === kind)))
    .map(criterion => `${criterion.id}${language === 'zh' ? '（缺 ' : ' (missing '}${missingKinds(criterion, kinds)}${language === 'zh' ? '）' : ')'}`)
  if (isReviewStage(stageId, preset) && output.outcome === 'approved') {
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
  if (isTestingStage(stageId, preset) && output.outcome === 'passed') {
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
