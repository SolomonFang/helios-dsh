import type { AcceptanceCriterion, AgentDefinition, ResolvedConfig, RunSnapshot, StageFinding, StageOutput, ValidationCheck } from './domain.js'

import { contractSummary } from './contract.js'
import { clarificationValue } from './clarify.js'
import { pick, type HeliosLanguage } from './language.js'
import { summariseGaps } from './gaps.js'
import { roleLabel } from './roles.js'
import { acceptanceGaps, isTestingStageId, reviewResult, verificationPlan, verificationResult } from './verification.js'
import { deliveryDecision, type DeliveryAction, type DeliveryDecision } from './integration-rules.js'
import { runStageKind } from './stage-kind.js'
import { riskReasonText } from './risk.js'
import { stageRecovery } from './stage-recovery.js'

export function formatAcceptanceCriterion(criterion: AcceptanceCriterion, language: HeliosLanguage = 'zh'): string {
  const evidence = criterion.evidence.map(item => `${item.kind}${item.reference ? `:${item.reference}` : ''}${item.repository ? ` @ ${item.repository}` : ''} ${item.detail}`).join('; ')
  return `${criterion.id} [${criterion.status}] ${criterion.text}${evidence ? `\n${pick(language, '证据', 'Evidence')}：${evidence}` : ''}`
}

export function formatFinding(finding: StageFinding | string, language: HeliosLanguage = 'zh'): string {
  const normalized: StageFinding = typeof finding === 'string' ? { severity: 'info', message: finding } : finding
  const location = normalized.file
    ? pick(language, `（${normalized.file}${normalized.line ? `:${normalized.line}` : ''}）`, ` (${normalized.file}${normalized.line ? `:${normalized.line}` : ''})`)
    : ''
  const longestFence = Math.max(0, ...[...normalized.code?.matchAll(/`{3,}/g) ?? []].map(match => match[0].length))
  const fence = '`'.repeat(Math.max(3, longestFence + 1))
  const code = normalized.code?.trim() ? `\n${fence}\n${normalized.code}\n${fence}` : ''
  return `${normalized.repository ? `${normalized.repository} ` : ''}[${normalized.severity.toUpperCase()}] ${normalized.message}${location}${code}`
}

export function formatValidationCheck(check: ValidationCheck): string {
  return `${check.repository ? `${check.repository} ` : ''}${check.name} [${check.status}]${check.command ? ` · ${check.command}` : ''}${check.verification ? ` · host:${check.verification.callId}` : ''}${check.output ? `\n${check.output}` : ''}`
}

export function commandWithRunId(command: string, runId: string): string {
  const match = /^\/helios\s+(approve|reject|clarify|resume|retry|skip|pause|cancel|delete|apply|discard|rebase|merge|fix|abort|revalidate|branches|changes)(?:\s+([\s\S]*))?$/.exec(command.trim())
  if (!match) return command
  const [, action, rest = ''] = match
  // Only a leading --run is a pin: the command parser reads that first
  // argument. A feedback body that merely mentions "--run" must not disable
  // pinning, or a multi-run session would act on its latest run instead.
  if (/^--run\s+\S+(?:\s|$)/.test(rest)) return command
  return `/helios ${action} --run ${runId}${rest ? ` ${rest}` : ''}`
}

export function attentionKindOf(run: RunSnapshot): 'approval' | DeliveryDecision['attention'] | 'retry' | 'clarification' | 'baseline' | 'paused' {
  if (run.status === 'completed') return deliveryDecision(run).attention
  if (run.status === 'paused' && run.baselineBlock) return 'baseline'
  const output = run.stages[run.currentStage]?.history.findLast(execution => execution.output)?.output
  return run.status === 'waiting_approval' ? 'approval'
    : run.status === 'failed' || (run.status === 'paused' && run.error) ? 'retry'
      : run.status === 'paused' && output?.outcome === 'needs_clarification' ? 'clarification'
        : run.status === 'paused' ? 'paused' : undefined
}

export function runCenterItem(run: RunSnapshot) {
  const current = run.stages[run.currentStage]
  const output = current?.history.findLast(execution => execution.output)?.output
  const attentionKind = attentionKindOf(run)
  return {
    id: run.id,
    sessionId: run.sessionId,
    task: run.task,
    ...(run.identity?.title?.trim() ? { title: run.identity.title } : {}),
    status: run.status,
    currentStage: run.currentStage,
    currentStageKind: runStageKind(run, run.currentStage) ?? null,
    workflowId: run.workflowId,
    mode: run.mode,
    workspace: run.preflight?.workspace ?? '',
    repositories: run.repositoryTargets.map(target => target.sourcePath),
    requirementId: run.identity?.requirementId,
    iterationId: run.identity?.iterationId,
    platform: run.identity?.platform,
    deliveryState: run.deliveryState,
    integrationStatus: run.integration?.status,
    attentionKind,
    riskLevel: run.risk?.level,
    summary: output?.summary,
    error: run.error,
    updatedAt: run.updatedAt,
    createdAt: run.createdAt,
    ...(run.writeVersion === undefined ? {} : { writeVersion: run.writeVersion }),
  }
}

export type RunCenterItem = ReturnType<typeof runCenterItem> & { attentionSince?: string | undefined; writeVersion?: number | undefined }

/** Tool output must stay JSON: optional fields become null instead of undefined. */
function identityJson(identity: NonNullable<RunSnapshot['identity']>) {
  return {
    ...identity,
    platform: identity.platform ?? null,
    baselineBranch: identity.baselineBranch ?? null,
    card: identity.card
      ? { ...identity.card, status: identity.card.status ?? null, priority: identity.card.priority ?? null }
      : null,
  }
}

export function publicRun(run: RunSnapshot) {
  const stage = run.stages[run.currentStage]
  const execution = stage?.history.at(-1)
  return {
    id: run.id,
    workflow: run.workflowId,
    mode: run.mode,
    role: run.role ?? null,
    baseBranch: run.baseBranch ?? null,
    identity: run.identity ? identityJson(run.identity) : null,
    ...(run.spec ? { spec: { ...run.spec, content: run.spec.content ?? null, interfaceContent: run.spec.interfaceContent ?? null } } : {}),
    status: run.status,
    currentStage: run.currentStage,
    visits: stage?.visits ?? 0,
    maxVisits: run.workflow.stages[run.currentStage]?.maxVisits ?? 0,
    repositories: run.repositoryDiscovery?.repositories ?? [],
    repositoryWarnings: run.repositoryDiscovery?.warnings ?? [],
    repositoryTargets: run.repositoryTargets.map(target => ({
      sourcePath: target.sourcePath,
      path: target.path,
      isolated: target.isolated,
      ...(target.baseBranch ? { baseBranch: target.baseBranch } : {}),
      ...(target.baseRevision ? { baseRevision: target.baseRevision } : {}),
      ...(target.checkpointed && target.deliveryBranch && target.deliveryBase && target.deliveryHead
        ? { deliveryBranch: target.deliveryBranch, baseSha: target.deliveryBase, deliverySha: target.deliveryHead } : {}),
      ...(target.setup ? { setup: target.setup } : {}),
      ...(target.warning ? { warning: target.warning } : {}),
    })),
    ...(run.deliveryState ? { deliveryState: run.deliveryState } : {}),
    ...(run.preflight ? { preflight: run.preflight } : {}),
    verificationPlan: verificationPlan(run),
    ...(run.status === 'completed' ? { verificationResult: verificationResult(run) } : {}),
    approvalCount: run.approvalHistory?.length ?? 0,
    ...(run.risk ? { risk: run.risk } : {}),
    skippedStages: Object.entries(run.stages).flatMap(([id, state]) => state.skip ? [id] : []),
    ...(execution?.output?.summary ? { summary: execution.output.summary } : {}),
    ...(run.error ? { error: run.error } : {}),
    ...(run.feedback ? { feedback: run.feedback } : {}),
  }
}

export function buildDeliverySummary(run: RunSnapshot, language: HeliosLanguage = 'zh'): string {
  const L = (zh: string, en: string) => pick(language, zh, en)
  const actual = verificationResult(run)
  const { attention, notice, risk } = deliveryDecision(run)
  const delivery = notice === 'inProgress' ? L('集成中', 'integration in progress')
    : attention === 'recover' ? L('交付受阻，需检查集成状态', 'delivery blocked; inspect integration')
      : attention === 'verify' ? L('交付需重新验证', 'delivery requires verification')
        : L('隔离变更待应用', 'isolated changes await apply')
  const status = {
    not_run: L('未执行', 'not run'), running: L('执行中', 'running'), passed: L('已通过', 'passed'),
    failed: L('未通过', 'failed'), blocked: L('环境阻塞', 'blocked'), stale: L('已过期', 'stale'), skipped: L('已跳过', 'skipped'),
    inconclusive: L('证据不足', 'inconclusive'), performed: L('已执行', 'performed'),
  }
  const gaps = acceptanceGaps(run).map(gap => L(
    { review: '缺少当前评审通过依据', testing: actual.testing === 'not_run' ? '未执行测试' : `测试${status[actual.testing]}`, finalApproval: '未最终人工验收', delivery }[gap],
    { review: 'missing current review evidence', testing: actual.testing === 'not_run' ? 'testing was not recorded' : `testing: ${status[actual.testing]}`, finalApproval: 'final human acceptance was not recorded', delivery }[gap],
  ))
  const durationSeconds = Math.floor((Date.parse(run.workflowCompletedAt ?? '') - Date.parse(run.createdAt)) / 1000)
  const minutes = Math.floor(durationSeconds / 60)
  const duration = !(durationSeconds >= 0) ? L('未知', 'Unknown') : minutes
    ? L(`${minutes} 分 ${durationSeconds % 60} 秒`, `${minutes}m ${durationSeconds % 60}s`)
    : L(`${durationSeconds} 秒`, `${durationSeconds}s`)
  const revision = Object.values(run.stages)
    .flatMap(stage => stage.history)
    .filter(execution => execution.revision)
    .sort((left, right) => Date.parse(right.endedAt ?? right.startedAt) - Date.parse(left.endedAt ?? left.startedAt))[0]?.revision
  const lines = [
    L('# Helios 运行结果摘要', '# Helios run result summary'),
    '',
    L(`- 任务：${run.task}`, `- Task: ${run.task}`),
    ...(risk ? [`- ${L('风险提示', 'Risk')}: ${risk.level} · ${risk.reasons.map(reason => riskReasonText(reason, language)).join('; ')}`] : []),
    L(`- 工作流：${run.workflowId}`, `- Workflow: ${run.workflowId}`),
    ...(() => {
      const coverage = Object.values(run.stages)
        .flatMap(state => state.history)
        .map(item => item.output?.coverage)
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
        .at(-1)
      if (!coverage) return []
      const change = coverage.cells.filter(cell => cell.decision === 'change').length
      return [L(
        `- 改动面：${coverage.cells.length} 个端，其中 ${change} 个需要改动`,
        `- Impact map: ${coverage.cells.length} ends, ${change} changed`,
      )]
    })(),
    ...(() => {
      const summary = summariseGaps(run.gaps, language)
      return summary ? [`- ${summary}`] : []
    })(),
    ...(() => {
      // Only the latest attempt of the development stage: summing every attempt
      // would count a retried batch twice and make the number hard to read.
      const batches = Object.entries(run.stages)
        .filter(([id]) => id === 'development' || run.agents[run.workflow.stages[id]?.agent ?? '']?.preset === 'helios-development')
        .flatMap(([, state]) => state.history.at(-1)?.batches ?? [])
      if (!batches.length) return []
      const failed = batches.filter(batch => batch.status === 'failed').length
      const reused = batches.filter(batch => batch.status === 'reused').length
      const promptChars = batches.reduce((total, batch) => total + (batch.promptChars ?? 0), 0)
      return [L(
        `- 最近一轮开发批次：${batches.length} 个${failed ? `，其中 ${failed} 个失败` : ''}${reused ? `，复用 ${reused} 个` : ''}；本轮批次提示词 ${promptChars} 字符`,
        `- Latest development round: ${batches.length} batch(es)${failed ? `, ${failed} failed` : ''}${reused ? `, ${reused} reused` : ''}; batch prompt chars: ${promptChars}`,
      )]
    })(),
    ...(() => {
      const contract = Object.values(run.stages)
        .flatMap(state => state.history)
        .map(item => item.output?.contract)
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
        .at(-1)
      if (!contract) return []
      return [L(
        `- 决策表：${contractSummary(contract)}${contract.undefinedCells.length ? `（未定义：${contract.undefinedCells.slice(0, 3).join('；')}）` : ''}`,
        `- Decision table: ${contractSummary(contract)}${contract.undefinedCells.length ? ` (undefined: ${contract.undefinedCells.slice(0, 3).join('; ')})` : ''}`,
      )]
    })(),
    ...(run.clarifications.length ? [L(
      `- 假设与澄清：${run.clarifications.map(item => `${item.question} → ${item.status === 'answered' ? '人工选择' : '默认'}：${clarificationValue(item)}`).join('；')}`,
      `- Assumptions and clarifications: ${run.clarifications.map(item => `${item.question} → ${item.status === 'answered' ? 'human choice' : 'default'}: ${clarificationValue(item)}`).join('; ')}`,
    )] : []),
    ...(run.contractFreeze ? [L(
      `- 冻结契约：${run.contractFreeze.hash.slice(0, 8)}（${run.contractFreeze.endpoints.length} 个接口，文档 revision ${run.contractFreeze.revision || '-'}）`,
      `- Frozen contract: ${run.contractFreeze.hash.slice(0, 8)} (${run.contractFreeze.endpoints.length} endpoints, document revision ${run.contractFreeze.revision || '-'})`,
    )] : []),
    ...(run.specDrift ? [L(
      `- PRD 变更：revision ${run.specDrift.from} → ${run.specDrift.to}（${run.specDrift.detectedAt}）`,
      `- PRD drift: revision ${run.specDrift.from} → ${run.specDrift.to} (${run.specDrift.detectedAt})`,
    )] : []),
    ...(run.publish ? [L(
      `- 接口文档：${run.publish.status}（${run.publish.endpoints} 个接口，revision ${run.publish.revisionBefore || '-'} → ${run.publish.revisionAfter || '-'}）`,
      `- Interface document: ${run.publish.status} (${run.publish.endpoints} endpoints, revision ${run.publish.revisionBefore || '-'} → ${run.publish.revisionAfter || '-'})`,
    )] : []),
    ...(run.publish?.rollback ? [L(
      `- 接口文档恢复：${run.publish.rollback.status === 'succeeded' ? '已自动恢复并读回确认' : '自动恢复失败，需要人工处理'}（revision ${run.publish.rollback.revisionBefore || '-'} → ${run.publish.rollback.revisionAfter || '-'}）`,
      `- Interface-document rollback: ${run.publish.rollback.status === 'succeeded' ? 'restored and verified' : 'failed; manual recovery required'} (revision ${run.publish.rollback.revisionBefore || '-'} → ${run.publish.rollback.revisionAfter || '-'})`,
    )] : []),
    ...(run.spec ? [L(
      `- 需求包：${run.spec.sources.length} 个资源，${run.spec.blankSections.length} 项未填写，${run.spec.findings.length} 条提示，PRD rev ${run.spec.sources.find(source => source.kind === 'prd' && source.status === 'ok')?.revision || '-'}`,
      `- Requirement package: ${run.spec.sources.length} sources, ${run.spec.blankSections.length} empty sections, ${run.spec.findings.length} notes, PRD rev ${run.spec.sources.find(source => source.kind === 'prd' && source.status === 'ok')?.revision || '-'}`,
    )] : []),
    ...(run.externalContext ? [L(
      run.externalContext.status === 'ok'
        ? `- 外部事实：已查询（${run.externalContext.text.length} 字，${run.externalContext.command}）`
        : `- 外部事实：查询失败（${run.externalContext.reason}）`,
      run.externalContext.status === 'ok'
        ? `- External facts: fetched (${run.externalContext.text.length} characters, ${run.externalContext.command})`
        : `- External facts: lookup failed (${run.externalContext.reason})`,
    )] : []),
    ...(run.identity ? [L(
      `- 需求：${run.identity.requirementId}（迭代 ${run.identity.iterationId}${run.identity.platform ? `，平台 ${run.identity.platform}` : ''}${run.identity.baselineBranch ? `，基线 ${run.identity.baselineBranch}` : ''}）`,
      `- Requirement: ${run.identity.requirementId} (iteration ${run.identity.iterationId}${run.identity.platform ? `, platform ${run.identity.platform}` : ''}${run.identity.baselineBranch ? `, baseline ${run.identity.baselineBranch}` : ''})`,
    )] : []),
    L(`- 交付模式：${run.mode}`, `- Delivery mode: ${run.mode}`),
    ...(run.role ? [L(`- 当前用户角色：${roleLabel(run.role, 'zh')}`, `- Current user role: ${roleLabel(run.role, 'en')}`)] : []),
    ...(run.baseBranch ? [L(`- 开发基线分支：${run.baseBranch}`, `- Base branch for development: ${run.baseBranch}`)] : []),
    L(`- 流程完成时间：${run.workflowCompletedAt ?? '未知'}`, `- Workflow completed at: ${run.workflowCompletedAt ?? 'Unknown'}`),
    L(`- 代码评审：${status[reviewResult(run)]}`, `- Code review: ${status[reviewResult(run)]}`),
    L(`- 测试阶段：${status[actual.testing]}`, `- Testing stage: ${status[actual.testing]}`),
    L(`- 最终人工验收：${status[actual.finalApproval]}`, `- Final human acceptance: ${status[actual.finalApproval]}`),
    L(`- 验收缺口：${gaps.length ? gaps.join('、') : '无，测试和最终人工验收均已记录'}`, `- Acceptance gaps: ${gaps.length ? gaps.join(', ') : 'none; testing and final human acceptance are recorded'}`),
    L(`- 流程耗时（含等待）：${duration}`, `- Workflow duration (including waits): ${duration}`),
    L(`- 最后记录代码版本：${revision ?? '无记录'}`, `- Last recorded code revision: ${revision ?? 'none'}`),
    L(`- 审批及跳过记录：${run.approvalHistory.length} 条`, `- Approval and skip records: ${run.approvalHistory.length}`),
    `- ${L('隔离交付状态', 'Isolated delivery status')}: ${run.deliveryState === 'pending' ? delivery : run.deliveryState ?? L('非隔离运行', 'not isolated')}`,
    L(
      `- 目标仓库：${run.repositoryTargets.map(target => [target.sourcePath, target.sourceBranch?.replace(/^refs\/heads\//, '') ?? target.baseBranch, target.deliveryHead, target.isolated ? '（Worktree）' : '（原工作区）'].filter(Boolean).join(' ')).join('、') || '主工作区'}`,
      `- Target repositories: ${run.repositoryTargets.map(target => [target.sourcePath, target.sourceBranch?.replace(/^refs\/heads\//, '') ?? target.baseBranch, target.deliveryHead, target.isolated ? '(worktree)' : '(original workspace)'].filter(Boolean).join(' ')).join(', ') || 'main workspace'}`,
    ),
    '',
    L('## 阶段结果', '## Stage results'),
  ]
  for (const [stageId, definition] of Object.entries(run.workflow.stages)) {
    const state = run.stages[stageId]
    const execution = state?.history.findLast(item => item.output)
    lines.push('', `### ${stageId}`)
    if (state?.skip) {
      lines.push(
        L(`- 状态：人工跳过${state.skip.reason ? `（${state.skip.reason}）` : ''}`, `- Status: skipped by a human${state.skip.reason ? ` (${state.skip.reason})` : ''}`),
        L(`- 去向：${state.skip.target}`, `- Target: ${state.skip.target}`),
      )
      continue
    }
    if (!definition.enabled) {
      lines.push(L('- 状态：已跳过', '- Status: skipped'))
      continue
    }
    lines.push(L(`- 执行次数：${state?.visits ?? 0}`, `- Attempts: ${state?.visits ?? 0}`))
    if (!execution?.output) {
      lines.push(L('- 状态：无产物', '- Status: no artifact'))
      continue
    }
    lines.push(L(`- 结果：${execution.output.outcome}`, `- Outcome: ${execution.output.outcome}`), L(`- 摘要：${execution.output.summary}`, `- Summary: ${execution.output.summary}`))
    if (execution.revision) lines.push(L(`- 代码版本：${execution.revision}`, `- Code revision: ${execution.revision}`))
    for (const repository of execution.repositoryExecutions ?? []) {
      if (repository.revision) lines.push(L(`- 仓库版本：${repository.sourcePath} ${repository.revision}`, `- Repository revision: ${repository.sourcePath} ${repository.revision}`))
    }
    if (execution.output.findings?.length) {
      lines.push(L('- 发现：', '- Findings:'), ...execution.output.findings.map(finding => `  - ${formatFinding(finding, language)}`))
    }
    if (execution.output.checks?.length) {
      lines.push(L('- 验证证据：', '- Validation evidence:'), ...execution.output.checks.map(check => `  - ${formatValidationCheck(check)}`))
    }
    if (execution.output.acceptanceCriteria?.length) {
      lines.push(L('- 验收标准：', '- Acceptance criteria:'), ...execution.output.acceptanceCriteria.map(criterion => `  - ${formatAcceptanceCriterion(criterion, language)}`))
    }
  }
  if (run.approvalHistory?.length) {
    lines.push('', L('## 人工决策', '## Human decisions'))
    for (const decision of run.approvalHistory) {
      const action = decision.action === 'approved' ? L('批准', 'approved')
        : decision.action === 'rejected' ? L('驳回', 'rejected')
          : L('人工跳过', 'skipped')
      lines.push(
        '',
        `### ${decision.stage} · ${action}`,
        L(`- 时间：${decision.decidedAt}`, `- Time: ${decision.decidedAt}`),
        L(`- 执行次数：第 ${decision.attempt} 次`, `- Attempt: ${decision.attempt}`),
        L(`- 结果与去向：${decision.outcome} → ${decision.target}`, `- Outcome and target: ${decision.outcome} → ${decision.target}`),
        ...(decision.riskAcknowledgements?.length ? [`- ${L('已确认风险', 'Risks confirmed')}: ${decision.riskAcknowledgements.map(key => riskReasonText(key, language)).join('; ')}`] : []),
        ...(decision.deferredCriteria?.length ? [`- ${L('已确认待人工验收', 'Deferred criteria confirmed')}: ${decision.deferredCriteria.join(', ')}`] : []),
        ...(decision.scopeChanges?.length ? [`- ${L('已确认受保护基础设施改动', 'Protected infrastructure changes confirmed')}: ${decision.scopeChanges.map(item => `${item.repository}:${item.path}`).join('; ')}`] : []),
        ...(decision.revision ? [L(`- 代码版本：${decision.revision}`, `- Code revision: ${decision.revision}`)] : []),
        ...(decision.feedback ? [L(`- 意见：${decision.feedback}`, `- Feedback: ${decision.feedback}`)] : []),
      )
    }
  }
  if (run.preflight?.warnings.length) {
    lines.push('', L('## 启动时风险提醒', '## Startup warnings'), ...run.preflight.warnings.map(warning => `- ${warning}`))
  }
  return lines.join('\n')
}

const deliveryHints: Record<DeliveryAction, string> = {
  merge: 'apply the reviewed delivery',
  rebase: 'rebase onto the source branch',
  discard: 'remove the isolated changes',
  fix: 'resolve the conflict with AI',
  abort: 'cancel the edit and check recovery',
  revalidate: 'rerun applicable checks',
}

function deliveryNext(run: RunSnapshot): string {
  const { attention, actions, notice, recoveryActions } = deliveryDecision(run)
  if (notice === 'inProgress') return `Integration is running. Check progress with /helios status ${run.id}.`
  const next: DeliveryAction[] = attention === 'apply' ? ['merge', 'rebase', 'discard']
    : attention === 'verify' ? ['revalidate', 'discard'] : recoveryActions
  const hints = next.filter(key => actions[key].enabled).map(key => `/helios ${key} --run ${run.id} (${deliveryHints[key]})`)
  return hints.length ? `Next: preview ${hints.join(' or ')}, then repeat the selected command with its returned --confirm token.` : `Delivery is blocked. Inspect the recorded targets with /helios summary ${run.id}.`
}

export function renderRun(run: RunSnapshot): string {
  const value = publicRun(run)
  const lines = [
    `Run: ${value.id}`,
    `Workflow: ${value.workflow}`,
    `Mode: ${value.mode}`,
    ...(value.role ? [`Role: ${roleLabel(value.role, 'en')}`] : []),
    ...(value.baseBranch ? [`Base branch: ${value.baseBranch}`] : []),
    `Status: ${value.status}`,
    ...(run.risk ? [`Risk: ${run.risk.level} · ${run.risk.reasons.join(', ')}`] : []),
    `Verification plan: testing stage ${value.verificationPlan.testing}, final human approval ${value.verificationPlan.finalApproval}`,
    ...(value.verificationResult ? [`Verification result: testing stage ${value.verificationResult.testing}, final human approval ${value.verificationResult.finalApproval}`] : []),
    ...(value.skippedStages.length ? [`Skipped stages: ${value.skippedStages.join(', ')}`] : []),
    `Stage: ${value.currentStage} (${value.visits}/${value.maxVisits})`,
  ]
  if (run.repositoryDiscovery) lines.push(`Repositories: ${run.repositoryDiscovery.repositories.length} discovered`)
  if (value.summary) lines.push(`Summary: ${value.summary}`)
  if (value.error) lines.push(`Error: ${value.error}`)
  if (value.feedback) lines.push(`Feedback: ${value.feedback}`)
  if (run.changes) lines.push(`Changed files: ${run.changes.totalFiles} (+${run.changes.totalAdditions}/-${run.changes.totalDeletions})`)
  if (run.integration && run.integration.status !== 'idle') {
    lines.push(`Integration: ${run.integration.action ?? 'operation'} ${run.integration.status}`)
    if (run.integration.conflicts.length) lines.push(`Conflicts: ${run.integration.conflicts.map(conflict => conflict.path).join(', ')}`)
    if (run.integration.message) lines.push(`Integration detail: ${run.integration.message}`)
  }
  if (run.status === 'waiting_approval') lines.push('Next: /helios approve or /helios reject <feedback>')
  if (run.status === 'paused' && run.baselineBlock) {
    const block = run.baselineBlock
    lines.push(`Baseline for ${block.sourcePath} (requested ${block.requested}):`)
    block.choices.forEach(({ branch, head }, i) => lines.push(`  ${branch} @ ${head}: /helios resume --run ${run.id} --baseline ${block.id} ${i + 1}`))
    lines.push(`Recheck branches and continue if resolved: /helios resume --run ${run.id} --refresh-baseline ${block.id}`)
  } else if (run.status === 'paused' && run.isolationBlockedPaths?.length) {
    const resume = `/helios resume --run ${run.id}`
    lines.push(`To recheck isolation, run ${resume}`)
    if (run.isolationBlockId) lines.push(`To allow writes in the listed original directories for this run, use ${resume} --allow-original ${run.isolationBlockId}`)
  } else if (run.status === 'paused') {
    const recovery = stageRecovery(run)
    if (recovery?.command) lines.push(`Next: /helios ${recovery.command} --run ${run.id}${recovery.feedback === 'required' ? ' <feedback>' : ' [feedback]'}`)
    else if (recovery) lines.push('This run cannot be resumed automatically; start a new run with the retained evidence.')
  }
  if (run.status === 'failed') {
    const recovery = stageRecovery(run)
    lines.push(recovery?.command ? `Next: /helios retry --run ${run.id} [feedback] or start a new run` : 'This failed run cannot be retried; start a new run with the retained evidence.')
  }
  const recovery = stageRecovery(run)
  if (recovery?.skipTarget) {
    lines.push(`To finish without a testing verdict, run /helios skip --run ${run.id} [reason]`)
  }
  if (run.status === 'completed') {
    lines.push(run.deliveryState === 'pending' ? deliveryNext(run) : `Next: /helios summary ${run.id} to view the run result summary.`)
  }
  return lines.join('\n')
}

export function renderRunList(runs: RunSnapshot[]): string {
  if (!runs.length) return 'No Helios runs.'
  return runs.map((run) => {
    const stage = run.stages[run.currentStage]
    return `${run.id}  ${run.status}  ${run.workflowId}/${run.currentStage}  ${stage?.visits ?? 0} visit(s)\n  ${run.task}`
  }).join('\n')
}

export function renderAgents(config: ResolvedConfig): string {
  return Object.entries(config.agents).map(([id, agent]: [string, AgentDefinition]) => [
    `${id}: ${agent.description}`,
    `  preset=${agent.preset}, backend=${agent.backend}, model=${agent.provider && agent.model ? `${agent.provider}/${agent.model}` : 'inherit'}`,
  ].join('\n')).join('\n')
}

export function renderWorkflows(config: ResolvedConfig): string {
  return Object.entries(config.workflows).map(([id, workflow]) => {
    const stages = Object.entries(workflow.stages).map(([stageId, stage]) => `${stageId}(${stage.agent}${stage.enabled ? '' : ', skipped'})`).join(' -> ')
    return `${id}: entry=${workflow.entry}\n  ${stages}`
  }).join('\n')
}

export function latestOutput(run: RunSnapshot, stageId: string): StageOutput | undefined {
  return run.stages[stageId]?.history.findLast((execution) => execution.output)?.output
}
