import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandResult } from '@deepseek-ai/dsh-commands'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { readConfig } from './config.js'
import { buildDeliverySummary, renderAgents, renderRun, renderRunList, renderWorkflows, runCenterItem } from './format.js'
import { deliveryModeSchema, type DeliveryMode, type RunStatus } from './domain.js'
import { pick } from './language.js'
import type { RunQuery } from './run-store.js'
import { sessionCwd, type HeliosService } from './runner.js'
import { approveExecution, describeExecution, projectAgentOverrides, projectExecution, readTrustStore, revokeExecution, untrustedExecution } from './trust.js'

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

const HELP = `Helios commands:
  /helios run --role <role> --branch <branch> [--mode <mode>] [--workflow <id>] <task>
                                     Start a run; role is frontend, backend, or fullstack and branch is the local base branch
  /helios status [runId]             Show the latest or selected run
  /helios runs                       List runs in this session
  /helios runs --all [--attention]   List runs across sessions
  /helios attention                  List runs waiting for human action
  /helios inspect <runId> [--json]   Inspect any persisted run
  /helios approve [feedback]         Approve the current gate with optional feedback
  /helios reject <feedback>          Reject and route to its rework stage
  /helios clarify <json>             Record structured clarification choices
  /helios pause                      Pause and interrupt the active stage
  /helios resume [feedback]          Resume a paused run
  /helios retry [feedback]           Retry the failed stage with one more attempt
  /helios skip [reason]              Skip the testing stage of a paused or failed run and finish without a testing verdict
  /helios cancel                     Cancel the current run
  /helios delete                     Delete a terminal run from the run center
  /helios apply                      Apply isolated changes to source repositories
  /helios discard                    Discard isolated changes and remove worktrees
  /helios rebase [--run <runId>] [branch...]  Rebase delivery worktrees onto the selected source branch (or current HEAD)
  /helios merge                      Fast-forward the source branch to the delivery commit (legacy runs apply a patch)
  /helios fix                        Resolve a rebase conflict with a child agent
  /helios abort                      Cancel the current rebase/merge and keep the changes
  /helios revalidate                 Confirm a rebase whose conflict fix changed the approved content
  /helios branches                   Refresh the source branches available for rebase
  /helios changes                    Refresh the changed-file list
  /helios agents                     List effective Agent definitions
  /helios workflows                  List effective workflows
  /helios artifact [stage]           Print the latest stage artifact
  /helios summary [runId]            Print the run result summary
  /helios preview start <repo>       Start a registered repository (id, name or path) preview
  /helios preview stop <previewId>   Stop a running preview
  /helios preview list               List previews started by this Host
  /helios trust [--accept|--revoke]  Review the external commands, CLIs and discovery roots this project's .helios.yml declares; --accept records approval for the exact values, --revoke clears this project's approvals`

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

export function registerCommands(ctx: Context, service: HeliosService): void {
  ctx.commands.register({
    name: 'helios',
    description: 'Run and control configurable multi-agent delivery workflows',
    input: { hint: 'run --role <frontend|backend|fullstack> --branch <branch> <task> | runs --all | attention | inspect <runId> | approve | clarify | retry | skip | cancel | delete | apply | discard | rebase [branch...] | merge | fix | abort | revalidate | branches | changes | summary | preview start|stop|list' },
    recordInput: false,
    async handler({ agent, rawInput }): Promise<CommandResult> {
      try {
        const input = rawInput.trim()
        const [action = 'help', ...rest] = input.split(/\s+/)
        const remainder = input.slice(action.length).trim()
        const controlRunId = rest[0] === '--run' ? rest[1] : undefined
        const controlFeedback = controlRunId ? rest.slice(2).join(' ') : remainder
        switch (action) {
          case 'help':
            return { kind: 'success', text: HELP }
          case 'run': {
            let workflow = 'default'
            let mode: DeliveryMode | undefined
            let role: string | undefined
            let branch: string | undefined
            let task = remainder
            while (task.startsWith('--')) {
              const option = /^--(workflow|mode|role|branch|base-branch)\s+(\S+)(?:\s+|$)/.exec(task)
              if (!option) break
              if (option[1] === 'workflow') {
                workflow = option[2] ?? ''
              } else if (option[1] === 'mode') {
                const parsed = deliveryModeSchema.safeParse(option[2])
                if (!parsed.success) throw new Error('Mode must be fast, standard, or strict.')
                mode = parsed.data
              } else if (option[1] === 'role') {
                role = option[2] ?? ''
              } else {
                branch = option[2] ?? ''
              }
              task = task.slice(option[0].length)
            }
            if (!role || !branch) {
              throw new Error('Usage: /helios run --role <frontend|backend|fullstack> --branch <local-branch> [--mode fast|standard|strict] [--workflow <id>] <task>')
            }
            const run = await service.start(agent, task, workflow, mode, { role, baseBranch: branch })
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
          case 'attention': {
            const items = await service.listAllRunItems(agent, { attention: true })
            return { kind: 'success', text: JSON.stringify({ runs: items, attentionCount: await service.attentionCount(agent) }) }
          }
          case 'inspect': {
            if (!rest[0]) throw new Error('Usage: /helios inspect <runId> [--json]')
            const run = await service.inspectRun(agent, rest[0])
            return { kind: 'success', text: rest[1] === '--json' ? JSON.stringify(run) : renderRun(run) }
          }
          case 'approve':
            return { kind: 'success', text: renderRun(await service.approve(agent, controlRunId, controlFeedback)) }
          case 'reject':
            return { kind: 'success', text: renderRun(await service.reject(agent, controlFeedback, controlRunId)) }
          case 'clarify':
            return { kind: 'success', text: renderRun(await service.clarify(agent, controlFeedback, controlRunId)) }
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
            const run = await service.delete(agent, controlRunId ?? rest[0])
            return { kind: 'success', text: `Deleted Helios run ${run.id}.` }
          }
          case 'apply':
            return { kind: 'success', text: renderRun(await service.apply(agent, controlRunId ?? rest[0])) }
          case 'discard':
            return { kind: 'success', text: renderRun(await service.discard(agent, controlRunId ?? rest[0])) }
          case 'rebase': {
            const branchText = controlRunId ? controlFeedback : rest.slice(1).join(' ')
            const branches = branchText ? branchText.split(/\s+/).filter(Boolean) : undefined
            return { kind: 'success', text: renderRun(await service.rebase(agent, controlRunId ?? rest[0], branches)) }
          }
          case 'merge':
            return { kind: 'success', text: renderRun(await service.merge(agent, controlRunId ?? rest[0])) }
          case 'fix':
            return { kind: 'success', text: renderRun(await service.fix(agent, controlRunId ?? rest[0])) }
          case 'abort':
            return { kind: 'success', text: renderRun(await service.abort(agent, controlRunId ?? rest[0])) }
          case 'revalidate':
            return { kind: 'success', text: renderRun(await service.revalidate(agent, controlRunId ?? rest[0])) }
          case 'branches':
            return { kind: 'success', text: renderRun(await service.refreshBranches(agent, controlRunId ?? rest[0])) }
          case 'changes':
            return { kind: 'success', text: renderRun(await service.refreshChanges(agent, controlRunId ?? rest[0])) }
          case 'agents':
            return { kind: 'success', text: renderAgents(service.config(agent)) }
          case 'workflows':
            return { kind: 'success', text: renderWorkflows(service.config(agent)) }
          case 'artifact': {
            const run = await service.get(agent)
            const stage = rest[0] ?? run.currentStage
            const output = run.stages[stage]?.history.findLast((execution) => execution.output)?.output
            if (!output) return { kind: 'error', text: `No artifact for stage ${stage}.` }
            return { kind: 'success', text: `# ${stage}\n\n${output.artifact}` }
          }
          case 'summary': {
            const run = await service.get(agent, rest[0])
            if (run.status !== 'completed') return { kind: 'error', text: `Run ${run.id} is ${run.status}; the run result summary is available after completion.` }
            return { kind: 'success', text: buildDeliverySummary(run, service.language()) }
          }
          case 'preview': {
            const [previewAction, id] = rest
            if (previewAction === 'start') {
              if (!id) throw new Error('Usage: /helios preview start <repo>')
              const preview = await service.previewStart(agent, id)
              return {
                kind: 'success',
                text: [
                  `Preview ${preview.id}: ${preview.status}`,
                  preview.url ? `URL: ${preview.url}` : '',
                  preview.warning ?? '',
                  preview.error ?? '',
                  preview.logs ? `Logs:\n${preview.logs}` : '',
                ].filter(Boolean).join('\n'),
              }
            }
            if (previewAction === 'stop') {
              if (!id) throw new Error('Usage: /helios preview stop <previewId>')
              const preview = service.previewStop(agent, id)
              return { kind: 'success', text: `Preview ${preview.id}: ${preview.status}` }
            }
            if (previewAction === 'list' || previewAction === undefined) {
              const previews = service.previewList(agent)
              return {
                kind: 'success',
                text: previews.length
                  ? previews.map(preview => `${preview.id}  ${preview.status}  ${preview.url ?? '(no URL)'}  ${preview.command.join(' ')}`).join('\n')
                  : 'No Helios previews.',
              }
            }
            throw new Error('Usage: /helios preview <start|stop|list> [id]')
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
