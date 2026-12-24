import type { RunSnapshot } from '../domain.js'
import { runStageKind } from '../stage-kind.js'
import { riskReasonText } from '../risk.js'
import { deliveryDecision } from '../integration-rules.js'
import { reviewResult, verificationResult } from '../verification.js'
import { getActiveLocale, stageLabel, type HeliosTranslate } from './copy.js'
import { theme } from './theme.js'

type Props = { run: RunSnapshot; t: HeliosTranslate }

export function riskReasons(t: HeliosTranslate, reasons: string[]) {
  const language = getActiveLocale().startsWith('zh') ? 'zh' : 'en'
  return reasons.map(key => riskReasonText(key, language)).join(t('card.listSeparator'))
}

/** Use the recorded Host assessment, never a fresh estimate from clipped card data. */
export function riskPolicy(t: HeliosTranslate, risk: NonNullable<RunSnapshot['risk']>) {
  const incomplete = risk.level === 'L3' && risk.reasons.includes('incomplete')
  const compatibility = risk.reasons.includes('repositories') || risk.reasons.includes('contract')
  return [
    incomplete && t('card.riskPolicy.incomplete'),
    (!incomplete || compatibility) && t(`card.riskPolicy.${risk.level}`),
    t('card.riskPolicy.required'),
  ].filter(Boolean).join(' ')
}

export function detailAction(run: RunSnapshot) {
  if (run.status === 'waiting_approval') return run.approvalToken ? 'card.decide' : 'card.inspect'
  if (run.status === 'paused' || run.status === 'failed') return 'card.inspectBlock'
  if (run.status !== 'completed') return 'card.inspect'
  if (run.deliveryState !== 'pending') return 'card.inspectRecord'
  switch (deliveryDecision(run).attention) {
    case 'apply': return 'card.inspectDelivery'
    case 'verify': return 'card.inspectChecks'
    case 'recover': return 'card.inspectBlock'
    default: return 'card.inspect'
  }
}

export function ChangeScope({ run, t }: Props) {
  const changes = run.changes
  if (!changes?.sets.length) return <>{t('card.scopePending')}</>
  if (changes.truncated || changes.warnings.length || changes.sets.some(set => set.error || set.truncated || set.warnings.length || set.fileCount !== set.files.length)
    || changes.totalFiles !== changes.sets.reduce((sum, set) => sum + set.fileCount, 0)
    || run.repositoryTargets.some(target => {
      const set = changes.sets.find(item => item.sourcePath === target.sourcePath)
      return !set || (target.checkpointed && (!target.deliveryHead || target.deliveryHead !== set.head || (target.deliveryBase ?? target.baseHead) !== set.base))
    })) {
    return <span style={{ color: theme.warning }}>{t('decision.partial')}</span>
  }
  const count = changes.sets.filter(set => set.fileCount).length
  return <>{count ? `${t('decision.scope', { count })} · ` : ''}{t('card.scope', { count: changes.totalFiles })}
    {changes.totalFiles && (changes.totalAdditions || changes.totalDeletions) ? ` +${changes.totalAdditions} −${changes.totalDeletions}` : null}</>
}

export function DeliveryOverview({ run, t, compact }: Props & { compact: boolean }) {
  const latest = run.stages[run.currentStage]?.history.at(-1)
  const testing = run.status === 'completed' || run.workflow.stages[run.currentStage]?.finalCheck
  const summary = run.baselineBlock?.sourcePath ?? run.error ?? run.integration?.message ?? latest?.output?.summary
  const result = verificationResult(run)
  const { risk } = deliveryDecision(run)
  return <section className="helios-delivery-overview" aria-label={t('card.overview')} style={{ display: 'grid', gap: 7, fontSize: 13, lineHeight: 1.6, overflowWrap: 'anywhere' }}>
    <div className="helios-delivery-overview-stage"><strong>{stageLabel(t, run.currentStage)}{latest ? ` · ${t('card.output.attempt', { attempt: latest.attempt })}` : ''}</strong>
      {' · '}<ChangeScope run={run} t={t} />
    </div>
    {risk ? <div style={{ color: risk.level === 'L4' ? theme.warning : theme.secondary }}>
      <strong>{t('card.risk')} {risk.level}</strong> · {riskReasons(t, risk.reasons)}
      {!compact && <div style={{ color: theme.secondary }}>{riskPolicy(t, risk)}</div>}
    </div> : null}
    {compact && summary ? <div className="helios-delivery-overview-summary" style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{summary}</div> : null}
    {testing || run.status === 'waiting_approval' ? run.repositoryTargets.map(target => <div key={target.sourcePath} className="helios-path">
      {target.sourcePath} → <strong>{target.sourceBranch?.replace(/^refs\/heads\//, '') || '—'}</strong> <code>{(target.deliveryHead ?? target.baseHead)?.slice(0, 12)}</code>
    </div>) : null}
    {testing ? <div>
      {t('card.review')}: {t(`verification.${reviewResult(run)}`)} · {t('verification.testing')}: {t(`verification.${result.testing}`)}
      {run.status === 'completed' ? ` · ${t('verification.finalApproval')}: ${t(`verification.${result.finalApproval}`)}` : null}
    </div> : null}
    {compact && run.status === 'waiting_approval' && !run.approvalToken ? <div>{t('card.approval.noToken')}</div> : null}
  </section>
}

/** Requirements own the expected behavior; a checklist is not a passing verdict. */
export function ManualAcceptance({ run, t }: Props) {
  const criteria = Object.entries(run.stages)
    .filter(([id]) => runStageKind(run, id) === 'requirements')
    .flatMap(([, state]) => state.history.at(-1)?.output?.acceptanceCriteria ?? [])
    .filter(item => item.text && item.status !== 'not_applicable')
  const questions = run.qualityChecklist.filter(item => item.status === 'open')
  return <details className="helios-details" open={run.status === 'waiting_approval'}>
    <summary>{t('card.verifyManual')} · {criteria.length + questions.length}</summary>
    <ol className="helios-details-body">
      {criteria.map((item, index) => <li key={`${item.id}-${index}`}><code>{item.id}</code> {item.text}</li>)}
      {questions.map(item => <li key={item.id}>{item.question}</li>)}
      {!criteria.length && !questions.length ? <li>{t('card.noSteps')}</li> : null}
    </ol>
  </details>
}
