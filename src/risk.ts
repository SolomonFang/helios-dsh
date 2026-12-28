import type { RunSnapshot, StageOutput } from './domain.js'
import { nextEnabled } from './stage-kind.js'

// Order is the display priority within a tier. Only stable keys, never snippets of
// a requirement, diff, or withheld file, leave the classifier.
const reasons = {
  sensitive: ['L4', '涉及敏感文件', 'Sensitive files involved'],
  access: ['L4', '涉及权限或身份验证', 'Access control or authentication'],
  money: ['L4', '涉及金额或资金处理', 'Monetary amounts or payments'],
  migration: ['L4', '涉及数据库结构或数据迁移', 'Database schema or data migration'],
  repositories: ['L3', '涉及多个改动仓库', 'Multiple repositories affected'],
  contract: ['L3', '涉及接口或服务契约', 'API or service contract involved'],
  incomplete: ['L3', '当前版本的变更证据不完整', 'Incomplete change evidence for this revision'],
  local: ['L2', '单仓改动，不能确定仅涉及展示', 'Single repository, not proven presentation-only'],
  presentation: ['L1', '单仓变更仅涉及样式或文案资源', 'Only styles or localized copy in one repository'],
} as const

type Reason = keyof typeof reasons
type Level = (typeof reasons)[Reason][0]

export function riskReasonText(reason: string, language: 'zh' | 'en'): string {
  if (!Object.hasOwn(reasons, reason)) return language === 'zh' ? '未知风险因素' : 'Unknown risk factor'
  return reasons[reason as Reason][language === 'zh' ? 1 : 2]
}

// Match identifier boundaries in camelCase, snake_case, and repository paths.
function inspectSignals(input: string, hits: Set<Reason>): void {
  const text = input.replace(/([a-z\d])([A-Z])/g, '$1 $2').replaceAll('_', ' ')
  if (/权限|鉴权|授权|访问控制|认证|登录|密钥|\b(?:permissions?|auth|authn|authz|oauth2?|authorization|authentication|security|rbac|acl|login|credentials?)\b/i.test(text)) hits.add('access')
  if (/金额|支付|付款|收款|退款|结算|汇率|余额|计费|\b(?:amounts?|payments?|refunds?|money|currency|billing|settlement|balance|prices?)\b/i.test(text)) hits.add('money')
  if (/数据迁移|数据库迁移|表结构|建表|删表|\b(?:ddl|migrations?|liquibase|flyway|(?:alter|create|drop|truncate)\s+table)\b/i.test(text)) hits.add('migration')
  if (/接口|契约|网关|\b(?:apis?|openapi|swagger|graphql|grpc|proto|bff|gateway|endpoints?)\b/i.test(text)) hits.add('contract')
}

const presentationPath = /\.(?:css|s[ac]ss|less)$|(?:^|\/)(?:locales?|i18n|lang)\/.+\.(?:json|po|properties)$/i

/**
 * Test, fixture and documentation content often quotes user-facing error copy
 * such as "permission denied" or "login expired". Those literals do not change
 * production access or money behavior, so they must not raise an L4 signal from
 * the diff scanner. Path-based signals and production diff lines still apply.
 */
const testOrDocPath = /(?:^|\/)(?:__tests__|tests?|spec|fixtures?|__mocks__|mocks?|docs?)\/|(?:\.test|\.spec|\.stories)\.[a-z0-9]+$|\.(?:md|mdx|markdown|rst)$|\.snap$/i

function isTestOrDocPath(path: string): boolean {
  return testOrDocPath.test(path.replaceAll('\\', '/'))
}

/** Evaluate full Host evidence, never a clipped chat projection. Once observed,
 * a critical signal survives retries, changed scope and missing diff previews. */
export function assessRisk(run: RunSnapshot): { level: Level; reasons: string[] } {
  const hits = new Set<Reason>()
  if (run.risk?.level === 'L4') {
    for (const key of Object.keys(reasons) as Reason[]) {
      if (reasons[key][0] === 'L4' && run.risk.reasons.includes(key)) hits.add(key)
    }
  }
  const repositories = new Set(run.repositoryTargets.map(target => target.sourcePath))
  const ends = new Set<string>()
  inspectSignals(run.task, hits)
  if (run.spec?.content) inspectSignals(run.spec.content, hits)
  if (run.spec?.interfaceContent) {
    hits.add('contract')
    inspectSignals(run.spec.interfaceContent, hits)
  }
  for (const item of run.clarifications) {
    if (item.status === 'answered' && item.answer) inspectSignals(item.answer, hits)
  }
  if (run.identity) inspectSignals(run.identity.title, hits)
  if (run.contractFreeze || run.publish?.endpoints) hits.add('contract')
  for (const stage of Object.values(run.stages)) {
    const output = stage.history.at(-1)?.output
    if (!output) continue
    if (output.interfaces?.length) hits.add('contract')
    for (const criterion of output.acceptanceCriteria) {
      if (criterion.status !== 'not_applicable') inspectSignals(criterion.text, hits)
    }
    for (const path of output.repositoryPaths) repositories.add(path)
  }
  for (const cell of run.coverage?.cells ?? []) {
    if (cell.decision !== 'change') continue
    ends.add(cell.end)
    if (cell.repository) repositories.add(cell.repository)
  }
  for (const task of run.tasks) {
    inspectSignals(task.title, hits)
    inspectSignals(task.detail, hits)
    for (const end of task.ends) ends.add(end)
    if (task.repository) repositories.add(task.repository)
  }
  for (const end of ends) {
    inspectSignals(end, hits)
    if (end === 'service') hits.add('contract')
  }

  const changes = run.changes
  const sets = changes?.sets ?? []
  let presentationOnly = [...ends].every(end => end === 'frontend' || end === 'i18n')
  const fileCount = sets.reduce((sum, set) => sum + set.files.length, 0)
  if (!changes || !fileCount || changes.totalFiles !== fileCount || changes.truncated || changes.warnings.length) hits.add('incomplete')
  for (const target of run.repositoryTargets) {
    const set = sets.find(item => item.sourcePath === target.sourcePath)
    if (!set || (target.checkpointed && (!target.deliveryHead || target.deliveryHead !== set.head || (target.deliveryBase ?? target.baseHead) !== set.base))) hits.add('incomplete')
  }
  for (const set of sets) {
    repositories.add(set.sourcePath)
    if (set.error || set.truncated || set.fileCount !== set.files.length || set.warnings.length) hits.add('incomplete')
    for (const file of set.files) {
      for (const path of file.fromPath ? [file.fromPath, file.path] : [file.path]) {
        inspectSignals(path, hits)
        if (/\.sql$/i.test(path)) hits.add('migration')
        if (/(?:^|\/)\.env(?:\.|$)|\.(?:key|pem|p12|pfx)$|(?:^|\/)(?:secrets?|credentials)(?:[/.]|$)/i.test(path)) hits.add('sensitive')
        if (!presentationPath.test(path)) presentationOnly = false
      }
      const preview = file.diffPreview
      if (preview?.reason === 'sensitive') {
        hits.add('sensitive')
        continue
      }
      if (file.binary || !preview?.text || preview.reason || preview.truncated) hits.add('incomplete')
      // Scan additions and removals, not context lines or patch metadata.
      if (!isTestOrDocPath(file.path)) {
        for (const line of preview?.text?.split('\n') ?? []) {
          if (/^[+-]/.test(line) && !/^(?:\+\+\+|---) /.test(line)) inspectSignals(line.slice(1), hits)
        }
      }
    }
  }
  if (repositories.size > 1) hits.add('repositories')
  hits.add(presentationOnly ? 'presentation' : 'local')
  const ranked = (Object.keys(reasons) as Reason[]).filter(reason => hits.has(reason))
  const level = reasons[ranked[0]!][0]
  return { level, reasons: ranked.filter(reason => reasons[reason][0] === level) }
}

export function riskGateApplies(run: RunSnapshot, target: string | undefined): boolean {
  return run.risk?.level === 'L4' && !!target && nextEnabled(run, target) === '@complete'
}

/** The final enabled stage may not have a configured approval gate. */
export function requiredRiskAcknowledgements(run: RunSnapshot): string[] {
  if (run.status !== 'waiting_approval' || run.risk?.level !== 'L4') return []
  const output = run.stages[run.currentStage]?.history.at(-1)?.output
  const target = output && run.workflow.stages[run.currentStage]?.on[output.outcome]
  return target && riskGateApplies(run, target) ? [...run.risk.reasons] : []
}

export function sameRiskReasons(required: string[], supplied: string[] = []): boolean {
  return supplied.length === required.length && required.every(reason => supplied.includes(reason))
}

/** Only a Host-bound successful test counts. A second failed/skipped check for
 * the same risk must not be hidden by one passing example. */
export function missingRiskChecks(risk: RunSnapshot['risk'], checks: StageOutput['checks']): string[] {
  if (risk?.level !== 'L4') return []
  return risk.reasons.filter(reason => {
    const matching = checks.filter(check => check.name.startsWith(`[risk:${reason}]`))
    return !matching.length || matching.some(check => check.status !== 'passed' || !check.command?.trim() || !check.verification?.callId)
  })
}
