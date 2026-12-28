import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AggregatedStageOutput } from './aggregate.js'
import {
  protectedChangeFindings,
  findProtectedChanges,
  coverageMismatchProblem,
  crossCheckCoverage,
  reviewChangeSetProblem,
} from './checks.js'
import { buildQualityChecklist, openChecklistItems } from './checklist.js'
import { buildClarifications } from './clarify.js'
import { checkDesignConsistency } from './consistency.js'
import { evaluateContract } from './contract.js'
import { evaluateCoverage, repositoryCoverageGaps } from './coverage.js'
import type { AgentDefinition, RepositoryExecution, ResolvedConfig, RunSnapshot, StageFinding } from './domain.js'
import { acceptanceBaseline, changeRepositoryPaths, requirementsOutput } from './evidence.js'
import { buildGapLedger } from './gaps.js'
import { evaluatePrinciples } from './principles.js'
import { pick, type HeliosLanguage } from './language.js'
import { publishInterfaces } from './publish.js'
import { checkPlanTasks } from './tasks.js'
import { isDesignStage, isRequirementsStage, isReviewStage } from './stage-kind.js'
import { findingSource } from './finding-evidence.js'

type GateFinding = Pick<StageFinding, 'severity' | 'message'> & Partial<Pick<StageFinding, 'file' | 'line' | 'code' | 'repository'>>

function withGateEvidence(finding: GateFinding, file: string, source: unknown): StageFinding {
  return { ...finding, file: finding.file ?? file, code: finding.code ?? findingSource(source) }
}

function gateError(message: string, source: unknown): Error {
  return new Error(`${message}\n\n${findingSource(source)}`)
}

export interface StageGateContext {
  language: HeliosLanguage
  config: (agent: Agent) => ResolvedConfig
  refreshChanges: () => Promise<void>
}

export async function enforceDesignGates(
  agent: Agent,
  run: RunSnapshot,
  designLike: boolean,
  aggregated: AggregatedStageOutput,
  context: StageGateContext,
  repositoryExecutions: ReadonlyArray<RepositoryExecution> = [],
): Promise<void> {
  // When a project has no PRD package the matrix is optional, but a matrix the
  // design did return is still real evidence: validate and keep it so review
  // can cross-check the diff instead of silently ignoring the declared scope.
  if (designLike && (run.spec || aggregated.output.coverage)) {
    if (!aggregated.output.coverage) {
      throw gateError('Design must return coverage.cells so every required end is accounted for.', { coverage: null })
    }
    const evaluation = evaluateCoverage(aggregated.output.coverage, context.language)
    for (const finding of evaluation.findings) {
      if (aggregated.output.findings.length >= 50) break
      aggregated.output.findings.push(withGateEvidence(finding, 'coverage.cells', {
        missing: evaluation.missing,
        cells: aggregated.output.coverage.cells,
      }))
    }
    if (evaluation.missing.length) {
      throw gateError('Coverage matrix is missing required ends: ' + evaluation.missing.join(', '), { cells: aggregated.output.coverage.cells, missing: evaluation.missing })
    }
    const repositoryGaps = repositoryCoverageGaps(repositoryExecutions, context.language)
    if (repositoryGaps.length) {
      const details: string[] = []
      for (const gap of repositoryGaps) details.push(`${gap.sourcePath}: ${gap.missing.join(', ')}`)
      const detail = details.join('; ')
      throw gateError(pick(context.language,
        `改动面矩阵必须逐仓覆盖全部必需端，以下仓库缺失：${detail}`,
        `The coverage matrix must cover every required end per repository; missing: ${detail}`,
      ), repositoryGaps)
    }
    if (aggregated.output.coverage) {
      run.coverage = aggregated.output.coverage
    }
  }
  const interfaceSource = designLike ? run.spec?.sources.find(source => source.kind === 'interface-doc') : undefined
  if (interfaceSource) {
    if (!aggregated.output.interfaces?.length) {
      throw gateError('Design must return interfaces (name, method, path, request/response fields) because the requirement links an interface document.', { interfaces: aggregated.output.interfaces ?? [] })
    }
    const settings = context.config(agent).publish
    const publish = await publishInterfaces({
      endpoints: aggregated.output.interfaces,
      target: interfaceSource.ref,
      ...(run.identity ? { identity: run.identity } : {}),
      settings: { ...settings, mode: settings.mode === 'off' ? 'off' : 'preview' },
      language: context.language,
    })
    if (publish.status === 'already-written' && run.publish && run.publish.hash && run.publish.hash !== publish.hash) {
      aggregated.warnings.push(pick(context.language,
        '接口契约已变化，但目标文档已存在 Helios 契约段，未自动更新；请删除旧段后重跑。',
        'The interface contract changed, but the target document already has a Helios section; delete it and rerun to update.',
      ))
    }
    run.publish = publish
    if (publish.status === 'failed') throw gateError('接口文档回写失败：' + publish.reason, publish)
    if (publish.reason) aggregated.warnings.push(publish.reason)
  }
}

export async function enforceReviewCrossCheck(agent: Agent, run: RunSnapshot, stageId: string, profile: AgentDefinition, aggregated: AggregatedStageOutput, context: StageGateContext): Promise<void> {
  const reviewLike = isReviewStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind)
  if (!reviewLike) return
  const settings = context.config(agent).checks
  if (!settings.enabled) return
  await context.refreshChanges()
  const files = (run.changes?.sets ?? []).flatMap(set => set.files.map(file => ({
    path: file.path,
    repository: set.sourcePath,
    ...(file.diffPreview?.text ? { diff: file.diffPreview.text } : {}),
  })))
  if (run.coverage) {
      const problem = reviewChangeSetProblem(run.changes, context.language)
      if (problem) throw gateError(problem, run.changes ?? null)
      const mismatches = crossCheckCoverage(run.coverage, files, settings.endPatterns, context.language)
      const mismatchEvidence = mismatches.map(finding => withGateEvidence(finding, 'coverage.cells', { coverage: run.coverage, files }))
      const mismatchProblem = coverageMismatchProblem(mismatches, settings.onMismatch, context.language)
      if (mismatchProblem) throw gateError(mismatchProblem, mismatchEvidence)
      for (const finding of mismatchEvidence) {
        if (aggregated.output.findings.length >= 50) break
        aggregated.output.findings.push(finding)
      }
  }
  const scopeFindings = protectedChangeFindings(run.changes, settings.protectedPaths, context.language)
  if (!scopeFindings.length) {
    delete run.protectedChanges
    return
  }
  const scopeEvidence = scopeFindings.map(finding => withGateEvidence(finding, 'checks.protectedPaths', { changes: run.changes }))
  if (settings.onProtectedChange === 'gate') {
    run.protectedChanges = findProtectedChanges(run.changes, settings.protectedPaths)
  } else {
    delete run.protectedChanges
  }
  const detail = scopeEvidence.map(item => item.message).join(context.language === 'zh' ? '；' : '; ')
  if (settings.onProtectedChange === 'block') {
    throw gateError(context.language === 'zh'
      ? `改动触及受保护的基础设施文件，已按 checks.onProtectedChange=block 阻止评审通过：${detail}`
      : `The delivery touches protected infrastructure files; checks.onProtectedChange=block rejected the review: ${detail}`,
    { checks: settings, changes: run.changes })
  }
  for (const finding of scopeEvidence) {
    if (aggregated.output.findings.length >= 50) break
    aggregated.output.findings.push(finding)
  }
}

export function enforceContractGate(run: RunSnapshot, stageId: string, profile: AgentDefinition, aggregated: AggregatedStageOutput, language: HeliosLanguage): void {
  if (aggregated.output.contract) {
    const evaluation = evaluateContract(aggregated.output.contract)
    aggregated.output.contract.undefinedCells = evaluation.undefinedCells
    for (const finding of evaluation.findings) {
      if (aggregated.output.findings.length >= 50) break
      aggregated.output.findings.push(withGateEvidence(finding, 'contract', aggregated.output.contract))
    }
    const invalid = evaluation.findings.filter(finding => finding.severity === 'high')
    if (invalid.length) {
      throw gateError(pick(language,
        `决策表契约无效：${invalid.map(finding => finding.message).join('；')}`,
        `Invalid decision-table contract: ${invalid.map(finding => finding.message).join('; ')}`), aggregated.output.contract)
    }
    if (evaluation.domainTruncated) {
      throw gateError(pick(language,
        '决策表取值组合超过 5000 格，无法完整校验；请缩小取值域或拆分为多张契约后重试。',
        'The decision table exceeds 5,000 combinations and cannot be checked completely. Reduce the value domains or split the contract before retrying.'), aggregated.output.contract)
    }
    if (isRequirementsStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind)) {
      run.clarifications = buildClarifications(aggregated.output.contract, evaluation, language)
    }
    if (evaluation.undefinedCells.length) {
      aggregated.warnings.push(pick(language,
        `决策表有 ${evaluation.undefinedCells.length} 个未定义组合（共 ${evaluation.totalCells} 个），需要澄清或显式标记为假设。`,
        `The decision table has ${evaluation.undefinedCells.length} undefined combinations out of ${evaluation.totalCells}; clarify them or record them as assumptions.`,
      ))
    }
  }
}

/**
 * Build the requirements-quality checklist once the requirements output is final.
 *
 * The checklist is derived from evaluations the host already ran, so it costs no
 * extra model call. Its items are never written by the agent: `host` items are
 * decided here, and `reviewer` items stay open until a human settles them.
 */
export function enforceRequirementsChecklist(
  agent: Agent,
  run: RunSnapshot,
  stageId: string,
  profile: AgentDefinition,
  aggregated: AggregatedStageOutput,
  context: StageGateContext,
): void {
  if (!isRequirementsStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind)) return
  const settings = context.config(agent).checks
  if (!settings.checklist.enabled) return
  const contract = aggregated.output.contract
  const evaluation = contract ? evaluateContract(contract) : undefined
  const spec = run.spec ? { blankSections: run.spec.blankSections, findings: run.spec.findings } : undefined
  run.qualityChecklist = buildQualityChecklist({
    acceptanceCriteria: aggregated.output.acceptanceCriteria,
    ...(contract ? { contract } : {}),
    ...(evaluation ? { undefinedCombos: evaluation.undefinedCombos } : {}),
    ...(spec ? { spec } : {}),
    limit: settings.checklist.maxItems,
  }, context.language)
}

/**
 * Check the design against the requirements baseline before development starts.
 *
 * A design that silently drops an acceptance criterion is far cheaper to catch
 * here than at review, where the cost is a whole development pass. Findings are
 * always recorded; only `checks.consistency.onFinding=block` fails the stage,
 * because the product rule is "surface it, do not block by default".
 */
export function enforceDesignConsistency(
  agent: Agent,
  run: RunSnapshot,
  stageId: string,
  profile: AgentDefinition,
  aggregated: AggregatedStageOutput,
  context: StageGateContext,
): void {
  if (!isDesignStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind)) return
  const settings = context.config(agent).checks
  // The breakdown is run data, not a check result, so record it either way.
  // Assign even when empty: a redesign that legitimately drops the breakdown
  // must not leave the previous plan frozen and still driving development.
  run.tasks = aggregated.output.tasks ?? []
  if (!settings.consistency.enabled) return
  const baseline = acceptanceBaseline(run, stageId)
  const consistencyFindings = checkDesignConsistency({
    acceptanceCriteria: baseline?.acceptanceCriteria ?? [],
    contract: requirementsOutput(run)?.contract,
    artifact: aggregated.output.artifact,
  }, context.language)
  const taskFindings = aggregated.output.tasks?.length ? checkPlanTasks({
      tasks: aggregated.output.tasks,
      acceptanceCriteria: baseline?.acceptanceCriteria ?? [],
      coverage: aggregated.output.coverage ?? run.coverage,
      repositories: changeRepositoryPaths(requirementsOutput(run) ?? baseline ?? aggregated.output),
    }, context.language) : []
  if (!aggregated.output.tasks?.length && settings.consistency.requireTasks) {
    taskFindings.push({
      severity: 'high',
      message: pick(context.language,
        '设计没有给出任务分解，而 checks.consistency.requireTasks=true 要求必须提供。',
        'The design returned no task breakdown, but checks.consistency.requireTasks=true requires one.',
      ),
    })
  }
  const findings = [...consistencyFindings, ...taskFindings]
  for (const finding of findings) {
    if (aggregated.output.findings.length >= 50) break
    const taskRelated = taskFindings.includes(finding)
    aggregated.output.findings.push(withGateEvidence(finding, taskRelated ? 'tasks' : 'design.artifact', taskRelated ? aggregated.output.tasks : aggregated.output.artifact))
  }
  const open = openChecklistItems(run.qualityChecklist)
  if (open.length) {
    aggregated.warnings.push(pick(context.language,
      `需求质量清单还有 ${open.length} 项待人工确认（${open.slice(0, 3).map(item => item.id).join('、')}${open.length > 3 ? ' 等' : ''}）；批准设计即视为接受这些未确认项。`,
      `${open.length} requirements-quality checklist item(s) are still open (${open.slice(0, 3).map(item => item.id).join(', ')}${open.length > 3 ? ' and more' : ''}); approving the design accepts them as unresolved.`,
    ))
  }
  if (settings.consistency.onFinding !== 'block') return
  const blocking = findings.filter(finding => finding.severity === 'high')
  if (!blocking.length) return
  throw gateError(pick(context.language,
    `设计与需求基线不一致，已按 checks.consistency.onFinding=block 阻止进入开发：${blocking.slice(0, 3).map(finding => finding.message).join('；')}`,
    `The design contradicts the requirements baseline; checks.consistency.onFinding=block rejected the stage: ${blocking.slice(0, 3).map(finding => finding.message).join('; ')}`,
  ), { artifact: aggregated.output.artifact, tasks: aggregated.output.tasks ?? [], blocking })
}

/**
 * Record the review's gap ledger so rework is a checklist, not a paragraph.
 *
 * The review classifies each gap and cites where the promise lives; the host
 * validates the citation, assigns ids and the round, and hands the result to
 * the development stage. A review that asks for changes without itemising any
 * gap is itself reported, because unitemised rework cannot be counted or
 * re-checked.
 */
export function enforceReviewGaps(
  agent: Agent,
  run: RunSnapshot,
  stageId: string,
  profile: AgentDefinition,
  aggregated: AggregatedStageOutput,
  context: StageGateContext,
): void {
  if (!isReviewStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind)) return
  const drafts = aggregated.output.gaps ?? []
  if (!drafts.length) {
    if (aggregated.output.outcome === 'changes_requested') {
      run.gaps = []
      if (aggregated.output.findings.length < 50) {
        aggregated.output.findings.push(withGateEvidence({
          severity: 'high',
          message: pick(context.language,
            '评审要求修改，但没有返回任何缺口条目（gaps），返工无法按项执行与复核。',
            'The review asked for changes but returned no gap entries, so the rework cannot be executed or re-checked item by item.',
          ),
        }, 'gaps', []))
      }
    } else {
      // An approving review resolves the previous ledger; keeping it would make
      // the summary claim gaps that no longer exist.
      run.gaps = []
    }
    return
  }
  const ledger = buildGapLedger({
    drafts,
    round: Math.max(1, run.stages[stageId]?.visits ?? 1),
    acceptanceCriteria: acceptanceBaseline(run, stageId)?.acceptanceCriteria ?? aggregated.output.acceptanceCriteria,
    tasks: run.tasks,
    coverage: run.coverage,
    previousGaps: run.gaps,
  }, context.language)
  for (const finding of ledger.findings) {
    if (aggregated.output.findings.length >= 50) break
    aggregated.output.findings.push(withGateEvidence(finding, 'gaps', drafts))
  }
  if (aggregated.output.outcome === 'approved') {
    // An approving review that still lists gaps is contradictory. Keep the
    // content as findings, but do not leave a rework ledger that the summary
    // would report as outstanding work on a delivery nobody is reworking.
    for (const gap of ledger.gaps) {
      if (aggregated.output.findings.length >= 50) break
      aggregated.output.findings.push(withGateEvidence({ severity: gap.severity, message: `[${gap.id}] (${gap.source}) ${gap.detail}`.slice(0, 2000) }, `gaps.${gap.id}`, gap))
    }
    aggregated.warnings.push(pick(context.language,
      `评审通过，但仍报告了 ${ledger.gaps.length} 条缺口；已写入 findings 而不占用返工台账，请确认是否应当要求返工。`,
      `The review approved while still reporting ${ledger.gaps.length} gap(s). They are kept as findings rather than as a rework ledger; confirm whether changes should be requested instead.`,
    ))
    run.gaps = []
    return
  }
  run.gaps = ledger.gaps
}

/**
 * Check the delivery against the project principles frozen into the run.
 *
 * The principles are host-evaluable rules, not prompt text, so a violation is a
 * finding rather than a debate. `principles.onViolation=block` turns a high
 * violation into a failed review; the default only records it, matching the
 * product rule that the host surfaces problems instead of silently gating.
 */
export async function enforcePrinciples(
  agent: Agent,
  run: RunSnapshot,
  stageId: string,
  profile: AgentDefinition,
  aggregated: AggregatedStageOutput,
  context: StageGateContext,
): Promise<void> {
  if (!isReviewStage(stageId, profile.preset, run.workflow.stages[stageId]?.kind)) return
  if (!run.principles.length) return
  const settings = context.config(agent).principles
  if (!settings.enabled) return
  // The review gate is the first point with a real diff to judge; without one
  // the rules would be evaluated against nothing and could pass falsely.
  if (!run.changes) return
  const files = run.changes.sets.flatMap(set => set.files.map(file => ({ path: file.path, repository: set.sourcePath })))
  const findings = evaluatePrinciples({
    rules: run.principles,
    files,
    ...(run.publish ? { publish: run.publish } : {}),
    interfaceRequired: Boolean(run.spec?.sources.some(source => source.kind === 'interface-doc')),
  }, context.language)
  for (const finding of findings) {
    if (aggregated.output.findings.length >= 50) break
    aggregated.output.findings.push(withGateEvidence(finding, 'principles', { rules: run.principles, files, publish: run.publish }))
  }
  if (settings.onViolation !== 'block') return
  const blocking = findings.filter(finding => finding.severity === 'high')
  if (!blocking.length) return
  throw gateError(pick(context.language,
    `违反项目原则，已按 principles.onViolation=block 阻止评审通过：${blocking.slice(0, 3).map(finding => finding.message).join('；')}`,
    `A project principle was violated; principles.onViolation=block rejected the review: ${blocking.slice(0, 3).map(finding => finding.message).join('; ')}`,
  ), { rules: run.principles, files, publish: run.publish, blocking })
}
