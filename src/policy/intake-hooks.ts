import type { IntakeHook } from '../intake/hooks.js'
import { externalContextFailure, fetchRunExternalContext, resolveRunIdentity } from '../intake/run-intake.js'
import { collectSpec } from '../spec.js'
import { pick } from '../language.js'
import { findIssueNumber, parseIdentityInput } from '../identity.js'

/**
 * Built-in team startup intake: requirement-card identity (with optional card
 * check), PRD package via configured CLI, and external facts via context.command.
 * All external lookups are skipped by passing an empty hook list or a subset.
 */
export function defaultIntakeHooks(): IntakeHook[] {
  return [
    {
      name: 'requirement-identity',
      run: async context => {
        let supplied
        try {
          supplied = parseIdentityInput(context.intake)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          throw new Error(pick(context.language,
            `AI 提取的需求卡字段无效：${message}。请同时提供 requirement_id、iteration_id 与 requirement_title，或全部省略。`,
            `Invalid requirement-card fields from the analyzing agent: ${message}. Supply requirement_id, iteration_id and requirement_title together, or omit all of them.`,
          ))
        }
        const resolved = await resolveRunIdentity(context.task.trim(), context.config.identity, supplied, context.baseBranch, context.language)
        if (resolved.identity) context.identity = resolved.identity
        if (resolved.cardText) context.cardText = resolved.cardText
      },
    },
    {
      name: 'requirement-package',
      run: async context => {
        if (!context.config.spec.enabled) return
        const result = await collectSpec({
          task: context.task.trim(),
          ...(context.cardText ? { extraText: context.cardText } : {}),
          settings: context.config.spec,
          language: context.language,
        })
        context.spec = result.bundle
        if (result.error) context.specError = result.error
      },
    },
    {
      name: 'external-context',
      run: async context => {
        const result = await fetchRunExternalContext(
          context.config.context,
          context.identity?.requirementId ?? findIssueNumber(context.task.trim()) ?? '',
          context.workspace,
          context.language,
        )
        if (!result) return
        context.externalContext = result
        if (result.status === 'failed' && context.config.context.onError === 'block') {
          throw externalContextFailure(result.reason, context.language)
        }
      },
    },
  ]
}
