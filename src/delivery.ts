import { basename } from 'node:path'
import type { RunSnapshot } from './domain.js'
import { findIssueNumber } from './identity.js'

type DeliveryRun = Pick<RunSnapshot, 'identity' | 'task'>

function token(value: string, fallback: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || fallback
}

export function deliveryRequirementId(run: DeliveryRun): string | undefined {
  return run.identity?.requirementId ?? findIssueNumber(run.task)
}

export function deliveryBranchName(runId: string, requirementId?: string): string {
  const suffix = requirementId
    ? token(requirementId, token(runId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8), 'run'))
    : token(runId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8), 'run')
  return `helios-${suffix}`
}

export function deliveryCommitMessage(run: DeliveryRun, sourcePath: string): string {
  const requirementId = deliveryRequirementId(run)
  const type = requirementId && /^(?:bug|issue)-/i.test(requirementId) ? 'fix' : 'feat'
  const scope = token(requirementId ?? basename(sourcePath), 'repository')
  const title = run.identity?.title || run.task.split('\n').find(line => line.trim()) || 'delivery'
  const subject = title.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() || 'delivery'
  const prefix = `${type}(${scope}): `
  return `${prefix}${Array.from(subject).slice(0, Math.max(0, 100 - prefix.length)).join('')}`
}
