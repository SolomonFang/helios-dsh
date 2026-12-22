import { pick, type HeliosLanguage } from '../language.js'
import { checkRequirementCard } from '../card-check.js'
import { collectSpec, fetchDoc } from '../spec.js'
import { fetchExternalContext } from '../external-context.js'
import { expandBranchCandidates, findIssueNumber, parseIdentityInput, parseRequirementIdentity, type ParsedIdentity, type RequirementIdentityInput } from '../identity.js'
import { captureWorkspaceBaseline } from '../revision.js'
import { discoverRepositories as discoverRepositoriesFromRoots } from '../repository.js'
import { enrichRepositoryDiscovery } from '../projects.js'
import type { ProjectRegistry } from '../project-schema.js'
import { runStageKind } from '../stage-kind.js'
import type { AgentDefinition, ContextConfig, DeliveryMode, ExternalContext, IdentityConfig, ResolvedConfig, RunIdentity, RunSnapshot, SpecConfig, WorkflowDefinition } from '../domain.js'
import { workflowForMode } from '../workflow-mode.js'

export async function resolveRunIdentity(task: string, settings: IdentityConfig, supplied: ParsedIdentity | undefined, baseBranch: string, language: HeliosLanguage): Promise<{ identity?: RunIdentity; cardText?: string }> {
  let cardText: string | undefined
  const parsed = supplied ?? parseRequirementIdentity(task, settings.titlePattern)
  if (!parsed) {
    if (settings.require) {
      throw new Error(pick(language,
        '无法从任务文本解析需求号与迭代号。请在标题中使用「er-123456【260100】【平台】标题」格式，或提供「需求号：」「迭代号：」两行；也可在配置中设置 identity.require=false。',
        'Could not read the requirement id and iteration id from the task. Use a title such as "er-123456【260100】【platform】title", or add "Requirement:" and "Iteration:" lines; set identity.require=false to opt out.',
      ))
    }
    return {}
  }
  const identity: RunIdentity = {
    requirementId: parsed.requirementId,
    iterationId: parsed.iterationId,
    ...(parsed.platform ? { platform: parsed.platform } : {}),
    title: parsed.title,
    baselineCandidates: expandBranchCandidates(parsed, settings.branchPatterns),
    baselineBranch: baseBranch,
    warnings: [],
  }
  if (settings.cardCheck.enabled) {
    const card = await checkRequirementCard(parsed, settings.cardCheck)
    if (!card.ok) {
      throw new Error(pick(language,
        `需求卡校验失败：${card.error ?? 'unknown error'}。请确认 ${parsed.requirementId} 可访问，或检查 identity.cardCheck.command 配置。`,
        `Requirement card check failed: ${card.error ?? 'unknown error'}. Confirm ${parsed.requirementId} is reachable, or check identity.cardCheck.command.`,
      ))
    }
    cardText = card.body
    identity.card = {
      issueNumber: card.issueNumber ?? parsed.requirementId,
      title: card.title ?? '',
      project: card.project ?? settings.cardCheck.project,
      ...(card.status ? { status: card.status } : {}),
      ...(card.priority ? { priority: card.priority } : {}),
      checkedAt: new Date().toISOString(),
    }
    if (card.mismatch) {
      const message = pick(language,
        `需求卡与任务不一致（${card.mismatchReason ?? 'title'}）：卡面「${card.title}」/ 任务「${parsed.title}」（迭代 ${parsed.iterationId}）。`,
        `The requirement card does not match the task (${card.mismatchReason ?? 'title'}): card "${card.title}" vs task "${parsed.title}" (iteration ${parsed.iterationId}).`,
      )
      if (settings.cardCheck.mismatch === 'block') throw new Error(message)
      identity.warnings.push(message)
    }
  }
  return { identity, ...(cardText ? { cardText } : {}) }
}

export async function watchRequirementPackage(run: RunSnapshot, stageId: string, settings: SpecConfig, language: HeliosLanguage): Promise<void> {
if (!run.spec) return
if (runStageKind(run, stageId) === 'requirements' && (run.stages[stageId]?.history.length ?? 0) <= 1) return
  if (!settings.enabled || !settings.watchRevision) return
  const source = run.spec.sources.find(item => item.kind === 'prd' && item.status === 'ok')
  if (!source?.ref) return
  const fresh = await fetchDoc({ cli: settings.cli, timeoutMs: settings.timeoutMs }, source.ref)
  if (fresh.status !== 'ok' || !fresh.revision || fresh.revision === source.revision) return
  const intake = await collectSpec({ task: source.ref + '\n' + run.task, settings, language })
  if (!intake.error) run.spec = intake.bundle
  run.specDrift = { from: source.revision, to: fresh.revision, detectedAt: new Date().toISOString() }
  delete run.contractFreeze
  throw new Error(pick(language,
    `PRD 已更新（revision ${source.revision} → ${fresh.revision}），已冻结的契约与已通过的阶段可能过期。请检查变更后 resume，或取消并重新启动。`,
    `The PRD changed (revision ${source.revision} → ${fresh.revision}); frozen contracts and approved stages may be stale. Review the change and resume, or cancel and restart.`,
  ))
}

export async function runRepositoryPreflight(run: RunSnapshot, input: {
workspace: string
repositoryRoots: string[]
language: HeliosLanguage
registry: { registry: ProjectRegistry; error?: string }
save: () => void
}): Promise<void> {
  try {
    const workspace = input.workspace
    const baseline = run.baseRevision
      ? { revision: run.baseRevision, dirty: run.initiallyDirty ?? false }
      : await captureWorkspaceBaseline(workspace)
    const language = input.language
    const registry = input.registry
    const discovered = await discoverRepositoriesFromRoots(workspace, input.repositoryRoots, language)
    const discovery = await enrichRepositoryDiscovery(discovered, registry.registry, language)
    const warnings = [...discovery.warnings]
    if (registry.error) warnings.push(registry.error)
    if (baseline?.dirty) warnings.push(pick(language, '启动前工作区已有未提交修改，后续评审和测试可能包含任务之外的改动。', 'The workspace had uncommitted changes before the run; review and testing may include changes unrelated to the task.'))
    if (!baseline?.revision) warnings.push(pick(language, '未获得 Git 基线，本次运行无法执行代码版本一致性检查。', 'No Git baseline was found; this run cannot verify code-version consistency.'))
    if (discovery.repositories.length > 1) {
      warnings.push(pick(language, '需求 Agent 选择仓库后，开发、评审和测试将逐仓执行；干净 Git 仓库默认使用隔离 Worktree。', 'After the requirements agent selects repositories, development, review and testing run per repository; clean Git repositories use an isolated worktree by default.'))
    }
    const scanningWarnings = [
      '仓库扫描进行中；完成后可在运行状态中查看候选仓库。',
      'Repository scan is running; candidates will appear in the run status when it completes.',
    ]
    const previousWarnings = run.preflight?.warnings.filter(warning => !scanningWarnings.includes(warning)) ?? []
    run.repositoryDiscovery = discovery
    if (baseline?.revision) run.baseRevision = baseline.revision
    if (baseline) run.initiallyDirty = baseline.dirty
    if (run.preflight) {
      run.preflight.repositoryCount = discovery.repositories.length
      run.preflight.repositoryScanComplete = discovery.complete
      run.preflight.hasGitBaseline = Boolean(baseline?.revision)
      run.preflight.warnings = [...new Set([...previousWarnings, ...warnings])]
    }
    input.save()
  } catch (error) {
    if (run.preflight) {
      run.preflight.repositoryScanComplete = false
      run.preflight.warnings = [...new Set([...run.preflight.warnings, pick(input.language, '仓库扫描失败：', 'Repository scan failed: ') + (error instanceof Error ? error.message : String(error))])]
    }
    input.save()
  }
}

export async function fetchRunExternalContext(settings: ContextConfig, requirementId: string, workspace: string, language: HeliosLanguage): Promise<ExternalContext | undefined> {
  if (!settings.enabled) return undefined
  return fetchExternalContext(requirementId, settings, language, workspace)
}

function externalContextFailure(reason: string, language: HeliosLanguage): Error {
  return new Error(pick(language,
    `外部事实查询失败：${reason}。请检查 context.command，或设置 context.onError=warn。`,
    `External fact lookup failed: ${reason}. Check context.command or set context.onError=warn.`))
}

/** Load external facts once for an older run that started without them. */
export async function loadRunExternalContext(run: RunSnapshot, settings: ContextConfig, workspace: string, language: HeliosLanguage, save: () => void): Promise<void> {
  if (!settings.enabled) return
  const requirementId = run.identity?.requirementId ?? findIssueNumber(run.task) ?? ''
  const result = await fetchRunExternalContext(settings, requirementId, workspace, language)
  if (!result) return
  run.externalContext = result
  save()
  if (result.status === 'failed' && settings.onError === 'block') throw externalContextFailure(result.reason, language)
}

export interface PreparedRunIntake {
  workflow: WorkflowDefinition
  agents: Record<string, AgentDefinition>
  identity?: RunIdentity
  spec?: RunSnapshot['spec']
  externalContext?: ExternalContext
  preflightWarnings: string[]
}

/** Resolve identity, PRD package, external facts and start-time warnings before a run is created. */
export async function prepareRunIntake(input: {
  task: string
  baseBranch: string
  workspace: string
  workflowId: string
  selectedMode: DeliveryMode
  enabledFor: ((stageId: string) => boolean | undefined) | undefined
  intake: RequirementIdentityInput | undefined
  config: ResolvedConfig
  language: HeliosLanguage
}): Promise<PreparedRunIntake> {
  const { task, baseBranch, workspace, config, language } = input
  let suppliedIdentity: ParsedIdentity | undefined
  try {
    suppliedIdentity = parseIdentityInput(input.intake)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(pick(language,
      `AI 提取的需求卡字段无效：${message}。请同时提供 requirement_id、iteration_id 与 requirement_title，或全部省略。`,
      `Invalid requirement-card fields from the analyzing agent: ${message}. Supply requirement_id, iteration_id and requirement_title together, or omit all of them.`,
    ))
  }
  const resolvedIdentity = await resolveRunIdentity(task.trim(), config.identity, suppliedIdentity, baseBranch, language)
  const identity = resolvedIdentity.identity
  const specIntake = config.spec.enabled
    ? await collectSpec({
        task: task.trim(),
        ...(resolvedIdentity.cardText ? { extraText: resolvedIdentity.cardText } : {}),
        settings: config.spec,
        language,
      })
    : undefined
  const externalContext = await fetchRunExternalContext(config.context, identity?.requirementId ?? findIssueNumber(task.trim()) ?? '', workspace, language)
  if (externalContext?.status === 'failed' && config.context.onError === 'block') {
    throw externalContextFailure(externalContext.reason, language)
  }
  if (specIntake?.error && config.spec.onUnreadable === 'block') {
    throw new Error(pick(language,
      `需求包读取失败：${specIntake.error}。请确认 PRD 链接可访问且 lark-cli 已登录，或设置 spec.onUnreadable=warn。`,
      `Could not read the requirement package: ${specIntake.error}. Confirm the PRD link is reachable and lark-cli is signed in, or set spec.onUnreadable=warn.`,
    ))
  }
  const configuredWorkflow = config.workflows[input.workflowId]
  if (!configuredWorkflow) throw new Error(`Unknown workflow: ${input.workflowId}`)
  const workflow = input.workflowId === 'default' ? workflowForMode(configuredWorkflow, input.selectedMode, input.enabledFor) : configuredWorkflow
  const usedAgentIds = [...new Set(Object.values(workflow.stages).map((stage) => stage.agent))]
  const agents = Object.fromEntries(usedAgentIds.map((id) => {
    const definition = config.agents[id]
    if (!definition) throw new Error(`Unknown agent: ${id}`)
    return [id, definition]
  }))
  const preflightWarnings: string[] = []
  if (identity?.warnings.length) preflightWarnings.push(...identity.warnings)
  if (config.untrusted.length) {
    preflightWarnings.push(pick(language,
      `项目 .helios.yml 声明了 ${config.untrusted.length} 项外部命令、CLI 或仓库扫描根，但本机尚未授权，相关设置本次不生效：${config.untrusted.map(item => item.surface).join('、')}。确认来源可信后运行 /helios trust 查看，再用 /helios trust --accept 授权。`,
      `The project .helios.yml declares ${config.untrusted.length} external command, CLI or repository-discovery setting(s) this machine has not approved, so those settings are inactive for this run: ${config.untrusted.map(item => item.surface).join(', ')}. Run /helios trust to review them, then /helios trust --accept once you trust the source.`,
    ))
  }
  if (config.promptOverrides.length) {
    preflightWarnings.push(pick(language,
      `项目 .helios.yml 覆盖了 ${config.promptOverrides.length} 个 Agent 的定义（${config.promptOverrides.map(item => `${item.agent}: ${item.fields.join('/')}`).join('、')}）。这些提示词或预设会直接交给有 Shell 权限的子 Agent，请确认来源可信。`,
      `The project .helios.yml overrides ${config.promptOverrides.length} agent definition(s) (${config.promptOverrides.map(item => `${item.agent}: ${item.fields.join('/')}`).join(', ')}). Those prompts or presets reach a child agent with shell access; confirm the source is trusted.`,
    ))
  }
  for (const finding of specIntake?.bundle.findings ?? []) {
    if (finding.severity !== 'info') preflightWarnings.push(finding.message)
  }
  const forkAgents = usedAgentIds.filter(id => agents[id]?.backend === 'fork')
  if (forkAgents.length) {
    preflightWarnings.push(`backend=fork 的子 Agent（${forkAgents.join('、')}）不应用 agentPreset；preset 工具与提示词不会生效。`)
  }
  preflightWarnings.push(pick(language, '仓库扫描进行中；完成后可在运行状态中查看候选仓库。', 'Repository scan is running; candidates will appear in the run status when it completes.'))
  return {
    workflow,
    agents,
    ...(identity ? { identity } : {}),
    ...(specIntake ? { spec: specIntake.bundle } : {}),
    ...(externalContext ? { externalContext } : {}),
    preflightWarnings,
  }
}
