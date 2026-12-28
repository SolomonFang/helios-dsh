import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { BeforeStageHookContext } from '../intake/hooks.js'
import { runStageKind } from '../stage-kind.js'
import { pick } from '../language.js'
import { clipText } from '../aggregate.js'
import { redactSecrets } from '../redact.js'

const execute = promisify(execFile)

function clip(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`
}

/**
 * Run the profile's cheap environment checks before development and testing.
 *
 * Failure pauses the run before any child agent is spawned, so a missing
 * toolchain, dependency tree or submodule cannot masquerade as a product-test
 * failure and trigger another development pass. Commands are argv arrays and
 * run from the prepared repository target, never from the operator's checkout.
 */
export async function runEnvironmentPreflight(context: BeforeStageHookContext): Promise<void> {
  const settings = context.config.environment
  if (!settings.enabled || !settings.checks.length) return
  const kind = runStageKind(context.run, context.stageId)
  if (kind !== 'development' && kind !== 'testing') return
  const targets = context.run.repositoryTargets
  if (!targets.length) return
  const failures: string[] = []
  for (const target of targets) {
    for (const check of settings.checks) {
      const [file, ...args] = check.command
      if (!file) continue
      try {
        await execute(file, args, {
          cwd: target.path,
          timeout: check.timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          env: { ...process.env, ...(check.env ?? {}) },
        })
      } catch (error) {
        const failure = error as { stdout?: string; stderr?: string; message?: string; killed?: boolean }
        const output = clip(redactSecrets(clipText(
          [failure.stdout ?? '', failure.stderr ?? '', failure.message ?? ''].filter(Boolean).join('\n'),
          4000,
        ), check.env), 2000)
        failures.push([
          `- ${target.sourcePath}`,
          `  ${check.name}: ${check.command.join(' ')}${failure.killed ? pick(context.language, '（超时）', ' (timeout)') : ''}`,
          ...(output ? output.split('\n').map(line => `    ${line}`) : []),
        ].join('\n'))
      }
    }
  }
  if (!failures.length) return
  const header = pick(context.language,
    `环境预检失败（${context.stageId}），已暂停且未启动子 Agent：`,
    `Environment preflight failed (${context.stageId}); the run paused before spawning a child agent:`)
  const advice = pick(context.language,
    `请修复上述环境条件后执行 /helios resume --run ${context.run.id} 重新进入本阶段。`,
    `Fix the environment conditions above, then run /helios resume --run ${context.run.id} to re-enter this stage.`)
  const message = [header, ...failures, advice].join('\n')
  if (settings.onFailure === 'block') throw new Error(message)
  if (context.run.preflight) {
    context.run.preflight.warnings = [...new Set([...context.run.preflight.warnings, message])]
  }
}
