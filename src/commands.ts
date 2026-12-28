import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { readConfig } from './config.js'
import { approvalTokenFor } from './approval-token.js'
import { requiredRiskAcknowledgements, riskReasonText } from './risk.js'
import { verificationResult, verificationRoute } from './verification.js'
import { applyClarificationAnswers } from './clarify.js'
import { buildDeliverySummary, renderAgents, renderRun, renderRunList, renderWorkflows, runCenterItem } from './format.js'
import { deliveryModeSchema, type RunStatus } from './domain.js'
import { pick } from './language.js'
import { renderPilot } from './pilot-format.js'
import { effortHelp, parseEffortCommand, renderEffort } from './effort-command.js'
import { qualityHelp, parseQualityCommand, renderQuality } from './quality-command.js'
import { cohortQuerySchema } from './cohort.js'
import { exportCohort } from './cohort-comparison.js'
import { renderUsage } from './usage-format.js'
import { pilotQuerySchema } from './pilot.js'
import type { RunQuery } from './run-store.js'
import type { EvidenceEntry } from './run-evidence.js'
import { sessionCwd, type HeliosService } from './runner.js'
import { approveExecution, describeExecution, projectAgentOverrides, projectExecution, readTrustStore, revokeExecution, untrustedExecution } from './trust.js'
import { deliveryTokenFor } from './delivery-confirmation.js'

const runStatuses = ['queued', 'running', 'waiting_approval', 'paused', 'completed', 'cancelled', 'failed']

function tokenize(input: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quoted = false
  let escaped = false
  let present = false
  for (const char of input) {
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (char === '\\') {
      escaped = true
      present = true
      continue
    }
    if (char === '"') {
      quoted = !quoted
      present = true
      continue
    }
    if (!quoted && /\s/.test(char)) {
      if (present) tokens.push(current)
      current = ''
      present = false
      continue
    }
    current += char
    present = true
  }
  if (escaped) current += '\\'
  if (quoted) throw new Error('Unterminated quoted argument.')
  if (present) tokens.push(current)
  return tokens
}

function readDeliveryConfirmation(rest: string[], runId: string | undefined) {
  const at = rest.indexOf('--confirm')
  if (at < 0) return { args: rest, token: undefined }
  const token = rest[at + 1]
  if (!runId || at < 2 || at + 2 !== rest.length || !token || !/^[a-f0-9]{64}$/.test(token)) {
    throw new Error('Delivery confirmation requires --run <id> and a final --confirm <token>. Preview the current delivery first.')
  }
  const args = [...rest.slice(0, at), ...rest.slice(at + 2)]
  if (args.includes('--confirm')) throw new Error('Duplicate delivery confirmation. Preview the current delivery first.')
  return { args, token }
}

const HELP = `Helios commands:
  /helios run [--role <role>] [--branch <branch>] [--workflow <id>] <task>
                                     Start a run; role (frontend/backend/fullstack) and branch fall back to the session start bar or default role
  /helios status [runId]             Show the latest or selected run
  /helios runs                       List runs in this session
  /helios runs --all [--attention]   List runs across sessions
  /helios attention                  List runs waiting for human action
  ${effortHelp}
  ${qualityHelp}
  /helios cohort [<code> [--csv]]    List fixed pilot batches or print the aggregate Markdown/CSV snapshot
  /helios pilot [--days <1-365>] [--workspace "path"] [--json]  Aggregate requirements across sessions in this profile (default: 30 days)
  /helios inspect <runId> [--json]   Inspect any persisted run
  /helios evidence <runId> [--before <seq>] [--json]  Show the latest 20 recorded facts, newest first
  /helios approve [feedback]         Preview approval; review any L4 --ack-risk items before repeating the --run / --confirm command
  /helios reject <feedback>          Preview rework; repeat the returned --run / --confirm command to reject
  /helios clarify <json>             Preview answers; repeat the returned --run / --confirm command to record them
  /helios pause                      Pause and interrupt the active stage
  /helios resume [feedback]          Resume a paused run
  /helios resume --run <id> --baseline <pauseId> <number>  Confirm a displayed repository branch and commit
  /helios resume --run <id> --refresh-baseline <pauseId>  Recheck branches and continue if resolved
  /helios retry [feedback]           Retry the failed stage with one more attempt
  /helios skip [reason]              Skip paused or failed testing without a verdict (not allowed for L4)
  /helios cancel                     Cancel the current run
  /helios delete [--run <id>]        Preview deletion and affected cohorts; use the returned --confirm command
  /helios apply                      Apply isolated changes to source repositories
  /helios discard                    Discard isolated changes and remove worktrees
  /helios rebase [--run <runId>] [branch...]  Rebase delivery worktrees onto the selected source branch (or current HEAD)
  /helios merge                      Fast-forward the source branch to the delivery commit (legacy runs apply a patch)
  /helios fix                        Resolve a rebase conflict with a child agent
  /helios abort                      Cancel the current rebase/merge and keep the changes
  /helios revalidate                 Confirm replay and restart checks (L4 without checks reruns the final stage, possibly development)
  /helios branches                   Refresh the source branches available for rebase
  /helios changes                    Refresh the changed-file list
  /helios agents                     List effective Agent definitions
  /helios workflows                  List effective workflows
  /helios artifact [stage] [--path [attempt]]
                                     Print an artifact, or return its file path
  /helios summary [runId]            Print the run result summary
  /helios trust [--accept|--revoke]  Review the external commands, CLIs and discovery roots this project's .helios.yml declares; --accept records approval for the exact values, --revoke clears this project's approvals

  Delivery writes first preview the current state; repeat the returned --run / --confirm command to execute.`

/**
 * Review and record approvals for the external commands a project declares.
 *
 * This is deliberately a human-only surface: the settings it approves make the
 * plugin run an external program, and the model has no command or tool that can
 * reach it.
 */
function trustCommand(ctx: Context, agent: Agent, flag: string | undefined, service: HeliosService): CommandResult {
  const language = service.language()
  const L = (zh: string, en: string) => pick(language, zh, en)
  const cwd = sessionCwd(ctx, agent)
  const projectPath = join(cwd, '.helios.yml')
  if (!existsSync(projectPath)) {
    return {
      kind: 'success',
      text: L(
        `当前项目没有 .helios.yml：${projectPath}\n没有需要授权的项目级设置。`,
        `This project has no .helios.yml: ${projectPath}\nThere is no gated project-level setting to approve.`,
      ),
    }
  }
  let declared
  try {
    declared = projectExecution(readConfig(projectPath))
  } catch (error) {
    return { kind: 'error', text: `Invalid ${projectPath}: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!declared.length) {
    return { kind: 'success', text: L('该项目没有声明任何需要授权的设置。', 'This project declares no gated setting.') }
  }
  if (flag === '--revoke') {
    revokeExecution(cwd)
    return {
      kind: 'success',
      text: L(
        `已清除 ${cwd} 的授权；这些设置在重新授权前不会生效。`,
        `Cleared the approvals for ${cwd}; those settings stay inactive until approved again.`,
      ),
    }
  }
  if (flag === '--accept') {
    approveExecution(cwd, declared)
    const lines = declared.map(setting => `  ${describeExecution(setting)}`).join('\n')
    return {
      kind: 'success',
      text: L(
        `已授权 ${cwd} 使用以下项目设置（按当前值锁定，改动后会重新需要授权）：\n${lines}`,
        `Approved these project settings for ${cwd}, pinned to their current values; editing them requires a new approval:\n${lines}`,
      ),
    }
  }
  if (flag && flag !== '--list') throw new Error('Usage: /helios trust [--list|--accept|--revoke]')
  const overrides = projectAgentOverrides(readConfig(projectPath))
  const pending = new Set(untrustedExecution(cwd, declared, readTrustStore()).map(setting => setting.surface))
  const lines = declared.map(setting =>
    `${pending.has(setting.surface) ? L('待授权', 'pending') : L('已授权', 'approved')}  ${describeExecution(setting)}`)
  return {
    kind: 'success',
    text: [
      L(`项目 ${cwd} 在 .helios.yml 中声明的需授权设置：`, `Settings that require approval, declared by ${cwd} in .helios.yml:`),
      ...lines,
      pending.size
        ? L('待授权的设置当前不会生效；确认来源可信后运行 /helios trust --accept。', 'Pending settings stay inactive. Run /helios trust --accept once you trust their source.')
        : L('全部已授权。', 'All approved.'),
      ...(overrides.length
        ? [
          '',
          L('该项目还覆盖了以下 Agent 定义（不受授权门禁约束，但会进入有 Shell 权限的子 Agent）：', 'The project also overrides these agent definitions (not gated by approval, but passed to a child agent with shell access):'),
          ...overrides.map(item => `  ${item.agent}: ${item.fields.join(' / ')}`),
        ]
        : []),
    ].join('\n'),
  }
}

function evidenceLine({ seq, fact }: EvidenceEntry) {
  const prefix = `#${seq} ${fact.at} · `
  if (fact.kind === 'delivery') return [prefix + fact.state, ...fact.revisions.map(item => `  ${item.repository}: ${item.revision}`)].join('\n')
  if (fact.kind === 'approval_requested' || fact.kind === 'approval_interrupted') return `${prefix}${fact.stage} #${fact.attempt} · ${fact.kind}`
  if (fact.kind === 'baseline') return `${prefix}baseline · ${fact.sourcePath}: ${fact.requested} → ${fact.branch} @ ${fact.head}`
  if (fact.kind === 'rebase') return `${prefix}rebase · ${fact.repository}: ${fact.fromHead} → ${fact.toHead}`
  if (fact.kind === 'accept_rebase') return `${prefix}accept_rebase · ${fact.repository}: ${fact.head}`
  const verdict = fact.kind === 'decision' ? fact.action : fact.status
  const note = fact.kind === 'decision' ? fact.feedback : fact.error ?? fact.summary
  return [
    `${prefix}${fact.stage} #${fact.attempt} · ${verdict}${fact.outcome ? ` · ${fact.outcome}` : ''}`,
    ...(fact.kind === 'execution' && fact.risk ? [`  ${fact.risk.level}: ${fact.risk.reasons.join(', ')}`] : []),
    ...(fact.kind === 'decision' && fact.riskAcknowledgements ? [`  L4 ✓ ${fact.riskAcknowledgements.join(', ')}`] : []),
    ...(fact.kind === 'decision' && fact.deferredCriteria?.length ? [`  deferred ✓ ${fact.deferredCriteria.join(', ')}`] : []),
    ...(fact.kind === 'decision' && fact.scopeChanges?.length ? [`  scope ✓ ${fact.scopeChanges.map(item => item.path).join(', ')}`] : []),
    ...fact.revisions.map(({ repository, revision }) => `  ${repository}: ${revision}`),
    ...(note ? [`  ${note.replace(/\s+/g, ' ').slice(0, 240)}`] : []),
  ].join('\n')
}

async function deliveryPreview(service: HeliosService, agent: Agent, action: string, runId?: string, branches?: string[]): Promise<CommandResult> {
  const run = await service.get(agent, runId)
  const token = deliveryTokenFor(run)
  if (!token) throw new Error('This run has no pending isolated delivery to confirm.')
  const command = `/helios ${action} --run ${run.id}${branches?.length ? ` ${branches.join(' ')}` : ''} --confirm ${token}`
  return { kind: 'success', text: [
    pick(service.language(), '尚未执行交付写入。请核对当前状态与恢复影响，再执行确认命令。', 'No delivery write was executed. Review the current state and recovery impact before confirming.'),
    renderRun(run), command,
  ].join('\n') }
}

export function registerCommands(ctx: Context, service: HeliosService): void {
  ctx.commands.register({
    name: 'helios',
    description: 'Run and control configurable multi-agent delivery workflows',
    input: { hint: 'run [--role <frontend|backend|fullstack>] [--branch <branch>] <task> | runs --all | attention | pilot | cohort | quality <runId> | effort <runId> | inspect <runId> | evidence <runId> | approve | clarify | retry | skip | cancel | delete | apply | discard | rebase [branch...] | merge | fix | abort | revalidate | branches | changes | summary | trust' },
    recordInput: false,
    async handler({ agent, rawInput }): Promise<CommandResult> {
      try {
        const input = rawInput.trim()
        const [action = 'help', ...rest] = input.split(/\s+/)
        const remainder = input.slice(action.length).trim()
        const controlRunId = rest[0] === '--run' ? rest[1] : undefined
        const controlFeedback = controlRunId ? remainder.replace(/^--run\s+\S+\s*/, '') : remainder
        switch (action) {
          case 'help':
            return { kind: 'success', text: HELP }
          case 'run': {
            let workflow = 'default'
            let role: string | undefined
            let branch: string | undefined
            let task = remainder
            while (task.startsWith('--')) {
              const option = /^--(workflow|mode|role|branch|base-branch)\s+(\S+)(?:\s+|$)/.exec(task)
              if (!option) break
              if (option[1] === 'workflow') {
                workflow = option[2] ?? ''
              } else if (option[1] === 'mode') {
                if (option[2] !== 'standard') throw new Error('Delivery modes fast/strict have been removed; Helios now runs one team workflow. Omit --mode.')
              } else if (option[1] === 'role') {
                role = option[2] ?? ''
              } else {
                branch = option[2] ?? ''
              }
              task = task.slice(option[0].length)
            }
            const run = await service.start(agent, task, workflow, { ...(role ? { role } : {}), ...(branch ? { baseBranch: branch } : {}) })
            return { kind: 'success', text: `Started Helios run.\n${renderRun(run)}\nUse /helios status to follow progress.` }
          }
          case 'status':
            return { kind: 'success', text: renderRun(await service.get(agent, rest[0])) }
          case 'runs': {
            const args = tokenize(remainder)
            if (args[0] !== '--all') {
              if (args.includes('--json')) throw new Error('--json is only supported with /helios runs --all.')
              const runs = await service.listRuns(agent)
              return { kind: 'success', text: renderRunList(runs) }
            }
            const query: RunQuery = {}
            let json = false
            for (let index = 1; index < args.length; index += 1) {
              const option = args[index]
              const value = args[index + 1]
              if (option === '--json') json = true
              else if (option === '--attention') query.attention = true
              else if (option === '--status') {
                if (!runStatuses.includes(value ?? '')) throw new Error(`Invalid status: ${value ?? '(missing)'}`)
                query.status = value as RunStatus
                index += 1
              } else if (option === '--workspace' && value) {
                query.workspace = value
                index += 1
              } else if (option === '--repository' && value) {
                query.repository = value
                index += 1
              } else if (option === '--mode' && value) {
                const parsed = deliveryModeSchema.safeParse(value)
                if (!parsed.success) throw new Error('Mode must be fast, standard, or strict.')
                query.mode = parsed.data
                index += 1
              } else {
                throw new Error(`Invalid runs option: ${option}`)
              }
            }
            if (json) {
              const items = await service.listAllRunItems(agent, query)
              return { kind: 'success', text: JSON.stringify({ runs: items, attentionCount: await service.attentionCount(agent) }) }
            }
            const runs = await service.listAllRuns(agent, query)
            const text = runs.length ? runs.map(run => `${runCenterItem(run).attentionKind ? '!' : ' '} ${run.id}  ${run.status}  ${run.sessionId}\n  ${run.task}`).join('\n') : 'No Helios runs.'
            return { kind: 'success', text }
          }
          case 'cohort': {
            const [code, format] = rest
            const query = cohortQuerySchema.safeParse(code ? { action: 'show', code } : { action: 'list' })
            if (!query.success || rest.length > 2 || (format && format !== '--csv')) throw new Error('Usage: /helios cohort [<code> [--csv]]')
            const result = await service.cohort(agent, query.data)
            if (result.report) return { kind: 'success', text: exportCohort(result.report, service.language(), format === '--csv' ? 'csv' : 'md') }
            return { kind: 'success', text: result.batches.map(b => `${b.createdAt} · n=${b.size} · /helios cohort ${b.code}`).join('\n')
              || pick(service.language(), '暂无批次。请在运行中心创建固定试点批次。', 'No batches. Create a fixed pilot cohort in the Run Center.') }
          }
          case 'quality': {
            const input = parseQualityCommand(remainder)
            if (input.due) {
              const page = await service.dueReviews(agent, input.after)
              const lines = page.items.map(item => `${item.dueAt}  /helios quality ${item.runId}`)
              if (page.after) lines.push(`/helios quality --due --after ${page.after}`)
              return { kind: 'success', text: input.json ? JSON.stringify(page) : lines.join('\n') || 'No reviews due. 暂无到期复核。' }
            }
            const report = await service.quality(agent, input.query)
            return { kind: 'success', text: input.json ? JSON.stringify(report) : renderQuality(report, service.language()) }
          }
          case 'effort': {
            const { query, json } = parseEffortCommand(rest)
            const report = await service.effort(agent, query)
            return { kind: 'success', text: json ? JSON.stringify(report) : renderEffort(report, service.language()) }
          }
          case 'pilot': {
            const usage = 'Usage: /helios pilot [--days <1-365>] [--workspace "path"] [--json]'
            const args = tokenize(remainder)
            let days: number | undefined
            let workspace: string | undefined
            let json = false
            for (let i = 0; i < args.length; i++) {
              const key = args[i]
              const value = args[i + 1]
              if (key === '--json' && !json) json = true
              else if (key === '--days' && days === undefined && value && /^[1-9]\d{0,2}$/.test(value)) {
                days = Number(value)
                i++
              } else if (key === '--workspace' && workspace === undefined && value && !value.startsWith('--')) {
                workspace = value
                i++
              } else throw new Error(usage)
            }
            const query = pilotQuerySchema.safeParse({ days: days ?? 30, ...(workspace ? { workspace } : {}) })
            if (!query.success) throw new Error(usage)
            const report = await service.pilot(agent, query.data)
            return { kind: 'success', text: json ? JSON.stringify(report) : renderPilot(report, service.language()) }
          }
          case 'attention': {
            const items = await service.listAllRunItems(agent, { attention: true })
            return { kind: 'success', text: JSON.stringify({ runs: items, attentionCount: await service.attentionCount(agent) }) }
          }
          case 'inspect': {
            if (!rest[0]) throw new Error('Usage: /helios inspect <runId> [--json]')
            const run = await service.inspectRun(agent, rest[0])
            return { kind: 'success', text: rest[1] === '--json' ? JSON.stringify(run) : renderRun(run) }
          }
          case 'evidence': {
            const [, runId, cursor, json] = /^(?!-)(\S+)(?:\s+--before\s+([1-9]\d*))?(?:\s+(--json))?$/.exec(remainder) ?? []
            if (!runId || (cursor && !Number.isSafeInteger(Number(cursor)))) throw new Error('Usage: /helios evidence <runId> [--before <seq>] [--json]')
            const page = await service.evidence(agent, runId, cursor ? Number(cursor) : undefined)
            if (json) return { kind: 'success', text: JSON.stringify(page) }
            const lines = page.entries.map(evidenceLine)
            if (!lines.length) lines.push(pick(service.language(), '没有更多证据记录。', 'No more evidence records.'))
            if (page.metrics.usage) {
              const language = service.language()
              lines.unshift(renderUsage(page.metrics.usage, language), ...page.metrics.stages.flatMap(row => row.usage
                ? [`  ${row.stage}${row.agent && row.agent !== row.stage ? ` (${row.agent})` : ''} · ${renderUsage(row.usage, language)}`] : []))
            }
            if (page.before) lines.push(`${pick(service.language(), '更早记录', 'Older records')}: /helios evidence ${runId} --before ${page.before}`)
            return { kind: 'success', text: lines.join('\n') }
          }
          case 'approve':
          case 'clarify':
          case 'reject': {
            if (rest[0] === '--run' && !controlRunId) throw new Error('Missing --run ID.')
            if (/^--(?:ack-risk|confirm)(?:\s|$)/.test(controlFeedback)) {
              const [, riskKeys, token, feedback = ''] = /^(?:--ack-risk\s+([a-z]+(?:,[a-z]+)*)\s+)?--confirm\s+(\S+)(?:\s+([\s\S]*))?$/.exec(controlFeedback) ?? []
              if (!controlRunId || !token) throw new Error('Confirmation requires --run <id> --confirm <version>.')
              if (riskKeys && action !== 'approve') throw new Error('--ack-risk is only valid for approval.')
              if (action === 'clarify') {
                const rework = /^--rework\s+/.test(feedback)
                const run = await service.clarify(agent, feedback.replace(/^--rework\s+/, ''), controlRunId, token, rework)
                return { kind: 'success', text: renderRun(run) }
              }
              const run = action === 'approve'
                ? await service.approve(agent, controlRunId, feedback, token, riskKeys?.split(','))
                : await service.reject(agent, feedback, controlRunId, token)
              return { kind: 'success', text: renderRun(run) }
            }
            const run = await service.get(agent, controlRunId)
            const token = approvalTokenFor(run)
            const latest = run.stages[run.currentStage]?.history.at(-1)
            if (!token || !latest?.output) throw new Error('No current approval target. Refresh the run before deciding.')
            const answers = run.clarifications.map(item => ({ ...item }))
            if (action === 'clarify') {
              if (!answers.length) throw new Error('This run has no clarification choices to record.')
              applyClarificationAnswers(answers, controlFeedback)
            }
            const required = action === 'approve' ? requiredRiskAcknowledgements(run) : []
            const ack = required.length ? ` --ack-risk ${required.join(',')}` : ''
            const command = `/helios ${action} --run ${run.id}${ack} --confirm ${token}`
            return { kind: 'success', text: [
              pick(service.language(), '尚未执行。请核对以下审批对象后复制确认命令：', 'No decision recorded. Review the target, then copy the confirmation command:'),
              `${run.id} · ${run.task} · ${run.currentStage} #${latest.attempt}`,
              latest.output.summary,
              ...(required.length ? [pick(service.language(), 'L4：请核对每项风险及其验证证据，确认后再执行。', 'L4: verify every risk and its evidence before confirming.'),
                ...required.map(key => `  ${key} · ${riskReasonText(key, service.language())}`),
                ...(verificationResult(run).testing !== 'passed'
                  ? [pick(service.language(), '当前版本没有测试通过记录。确认风险不代表测试通过。', 'No passing test for this version. Confirmation is not a test pass.')]
                  : verificationRoute(run).flatMap(({ id, kind, stage }) => kind === 'testing'
                    ? stage.history.at(-1)?.output?.checks.filter(check => check.name.startsWith('[risk:')).map(check => `  ${id} · ${check.name} · ${check.status} · ${check.verification?.callId ?? '—'}`) ?? []
                    : [])),
              ] : []),
              ...answers.map(item => `${item.id} · ${item.question} → ${item.status === 'answered' ? item.answer : item.default}`),
              ...Object.entries(latest.repositoryRevisions).map(([path, revision]) => `${path}: ${revision}`),
              `${command}${controlFeedback ? ` ${controlFeedback}` : ''}`,
            ].join('\n') }
          }
          case 'pause':
            return { kind: 'success', text: renderRun(await service.pause(agent, controlRunId ?? rest[0])) }
          case 'resume':
            return { kind: 'success', text: renderRun(await service.resume(agent, controlFeedback, controlRunId)) }
          case 'retry':
            return { kind: 'success', text: renderRun(await service.retry(agent, controlFeedback, controlRunId)) }
          case 'skip':
            return { kind: 'success', text: renderRun(await service.skip(agent, controlFeedback, controlRunId)) }
          case 'cancel':
            return { kind: 'success', text: renderRun(await service.cancel(agent, controlRunId ?? rest[0])) }
          case 'delete': {
            if (controlRunId && rest.length === 4 && rest[2] === '--confirm' && /^[a-f0-9]{64}$/.test(rest[3]!)) {
              const run = await service.delete(agent, controlRunId, rest[3])
              return { kind: 'success', text: `Deleted Helios run ${run.id}.` }
            }
            if (rest.length && !(rest.length === 1 && !rest[0]!.startsWith('--')) && !(rest.length === 2 && controlRunId && !controlRunId.startsWith('--'))) {
              throw new Error('Usage: /helios delete [--run <id>] [--confirm <token>]')
            }
            const run = await service.get(agent, controlRunId ?? rest[0])
            const impact = await service.deletionImpact(agent, run.id)
            const L = (zh: string, en: string) => pick(service.language(), zh, en)
            return { kind: 'success', text: [
              L('尚未删除。请核对任务和影响后再执行确认命令。', 'Nothing deleted. Review this run and its impact before confirming.'),
              `${run.id} · ${run.task.replace(/\s+/g, ' ').slice(0, 160)}`,
              L('将永久删除运行历史、人工投入和复核，清理残留隔离工作树；不会撤销已应用的改动。', 'Permanently delete run history, effort and reviews, and clean up residual isolated worktrees. Applied code is not reverted.'),
              impact.codes.length ? `${L('以下固定批次将缺失成员，无法比较', 'These cohorts will have missing members and cannot be compared')}: ${impact.codes.join(', ')}` : L('没有关联的固定批次。', 'No linked cohorts.'),
              `/helios delete --run ${run.id} --confirm ${impact.token}`,
            ].join('\n') }
          }
          case 'apply':
          case 'merge': {
            const { token, args } = readDeliveryConfirmation(rest, controlRunId)
            if (!token) return deliveryPreview(service, agent, action, controlRunId ?? args[0])
            return { kind: 'success', text: renderRun(action === 'apply' ? await service.apply(agent, controlRunId, token) : await service.merge(agent, controlRunId, token)) }
          }
          case 'discard': {
            const { token, args } = readDeliveryConfirmation(rest, controlRunId)
            if (!token) return deliveryPreview(service, agent, action, controlRunId ?? args[0])
            return { kind: 'success', text: renderRun(await service.discard(agent, controlRunId, token)) }
          }
          case 'rebase': {
            const { token, args } = readDeliveryConfirmation(rest, controlRunId)
            const branchText = controlRunId ? args.slice(2).join(' ') : args.slice(1).join(' ')
            const branches = branchText ? branchText.split(/\s+/).filter(Boolean) : undefined
            if (!token) return deliveryPreview(service, agent, action, controlRunId ?? args[0], branches)
            return { kind: 'success', text: renderRun(await service.rebase(agent, controlRunId, branches, token)) }
          }
          case 'fix': {
            const { token, args } = readDeliveryConfirmation(rest, controlRunId)
            if (!token) return deliveryPreview(service, agent, action, controlRunId ?? args[0])
            return { kind: 'success', text: renderRun(await service.fix(agent, controlRunId, token)) }
          }
          case 'abort': {
            const { token, args } = readDeliveryConfirmation(rest, controlRunId)
            if (!token) return deliveryPreview(service, agent, action, controlRunId ?? args[0])
            return { kind: 'success', text: renderRun(await service.abort(agent, controlRunId, token)) }
          }
          case 'revalidate': {
            const { token, args } = readDeliveryConfirmation(rest, controlRunId)
            if (!token) return deliveryPreview(service, agent, action, controlRunId ?? args[0])
            return { kind: 'success', text: renderRun(await service.revalidate(agent, controlRunId, token)) }
          }
          case 'branches':
            return { kind: 'success', text: renderRun(await service.refreshBranches(agent, controlRunId ?? rest[0])) }
          case 'changes':
            return { kind: 'success', text: renderRun(await service.refreshChanges(agent, controlRunId ?? rest[0])) }
          case 'agents':
            return { kind: 'success', text: renderAgents(service.config(agent)) }
          case 'workflows':
            return { kind: 'success', text: renderWorkflows(service.config(agent)) }
          case 'artifact': {
            const run = await service.get(agent, controlRunId)
            const args = controlRunId ? rest.slice(2) : rest
            const pathRequest = args.includes('--path')
            if (pathRequest && !/^(?:[a-z][a-z0-9-]{0,31} )?--path(?: [1-9]\d*)?$/.test(args.join(' '))) {
              return { kind: 'error', text: 'Usage: /helios artifact [stage] [--path [attempt]]' }
            }
            const stage = args[0] === '--path' || !args[0] ? run.currentStage : args[0]
            const pathIndex = args.indexOf('--path')
            const attempt = pathRequest && args[pathIndex + 1] ? Number(args[pathIndex + 1]) : undefined
            const execution = run.stages[stage]?.history.findLast(item => item.output && (attempt === undefined || item.attempt === attempt))
            const output = execution?.output
            if (!output) return { kind: 'error', text: `No artifact for stage ${stage}.` }
            if (pathRequest) return { kind: 'success', text: await service.artifactPath(agent, { runId: run.id, stage, attempt: execution.attempt }) }
            return { kind: 'success', text: `# ${stage}\n\n${output.artifact}` }
          }
          case 'summary': {
            const run = await service.get(agent, rest[0])
            if (run.status !== 'completed') return { kind: 'error', text: `Run ${run.id} is ${run.status}; the run result summary is available after completion.` }
            return { kind: 'success', text: buildDeliverySummary(run, service.language()) }
          }
          case 'trust':
            return trustCommand(ctx, agent, rest[0], service)
          default:
            return { kind: 'error', text: `Unknown action: ${action}\n\n${HELP}` }
        }
      } catch (error) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}
