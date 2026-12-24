import { useState, type ReactNode } from 'react'
import type { InterfaceEndpoint, RunSnapshot } from '../domain.js'
import { rejectionTarget } from '../approval-route.js'
import { changesVisibility } from '../integration-rules.js'
import { nextEnabled, runStageKind } from '../stage-kind.js'
import { revisionProblem, stageEvidence, verificationRoute, verificationResult } from '../verification.js'
import { stageLabel, type HeliosTranslate } from './copy.js'
import { ChangeScope, riskPolicy, riskReasons } from './delivery-overview.js'
import { theme } from './theme.js'
import { Icon } from './icons.js'

/** A preview, never a substitute for approveApproval's live checks. */
export function approvalRoute(run: RunSnapshot) {
  const stage = run.workflow.stages[run.currentStage]
  const output = run.stages[run.currentStage]?.history.at(-1)?.output
  const next = output && stage?.on[output.outcome]
  const reject = output && stage && rejectionTarget(run, stage, output.outcome)
  const target = next && nextEnabled(run, next)
  const design = runStageKind(run, run.currentStage) === 'design'
  const final = target === '@complete'
  const label = final ? 'card.approve.complete' : target === '@pause' ? 'decision.pause' : target === '@fail' ? 'decision.fail'
    : output?.outcome === 'failed' ? 'card.approve.rework' : 'card.approve.continue'
  return { target, reject: reject && nextEnabled(run, reject), final, design, label, output } as const
}

type Props = { run: RunSnapshot; t: HeliosTranslate }

function Revisions({ run, ids, t }: Props & { ids: string[] }) {
  const rows = ids.map(id => {
    const state = run.stages[id]
    const latest = state?.history.at(-1)
    const revisions = latest?.repositoryRevisions ?? {}
    const problem = revisionProblem(run, revisions)
    return { id, revisions, problem, missing: state?.skip || latest?.status !== 'completed' || !latest.output }
  })
  const stale = rows.some(row => row.problem === 'stale')
  const unknown = !run.repositoryTargets.length || run.repositoryTargets.some(target => !target.checkpointed || !target.deliveryHead)
    || rows.some(row => row.missing || row.problem)
  return <details className="helios-details">
    <summary><span style={{ color: stale || unknown ? theme.warning : theme.secondary }}>
      {t(stale ? 'decision.stale' : unknown ? 'decision.unknown' : 'decision.match')}
    </span> {t('decision.versions')}</summary>
    <div className="helios-details-body">
      {run.repositoryTargets.map(target => <div key={target.sourcePath}>
        <strong>{target.sourcePath}</strong> → {target.sourceBranch?.replace(/^refs\/heads\//, '') || '—'} <code>{target.checkpointed ? target.deliveryHead ?? '—' : '—'}</code>
        {rows.map(row => <div key={row.id}>{stageLabel(t, row.id)} · <code>{row.revisions[target.sourcePath] ?? '—'}</code></div>)}
      </div>)}
    </div>
  </details>
}

function Endpoint({ item }: { item: InterfaceEndpoint }) {
  const [open, setOpen] = useState(false)
  return <details className="helios-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{item.method} {item.path} · {item.name}</summary>
    {open && <pre tabIndex={0} style={{ whiteSpace: 'pre-wrap', maxHeight: 260, overflow: 'auto' }}>{JSON.stringify(item, null, 2)}</pre>}
  </details>
}

function OpenItems({ run, t }: Props) {
  const open = run.qualityChecklist.filter(item => item.status === 'open')
  if (!run.gaps.length && !open.length && !run.tasks.length) return null
  return <div className="helios-decision-sections">
    {!!run.gaps.length && <details className="helios-details helios-decision-section">
      <summary>{t('card.approval.openGaps', { count: run.gaps.length })}</summary>
      <div className="helios-decision-section-body">{run.gaps.map(gap => <div key={gap.id}><code>{gap.source}</code><span>{gap.detail}</span></div>)}</div>
    </details>}
    {!!open.length && <details className="helios-details helios-decision-section">
      <summary>{t('card.checklist.title', { count: open.length })}</summary>
      <div className="helios-decision-section-body">{open.map(item => <div key={item.id}><code>{item.id}</code><span>{item.question} {item.owner === 'host' && t('card.checklist.host')}</span></div>)}</div>
      <div className="helios-decision-hint">{t('card.checklist.hint')}</div>
    </details>}
    {!!run.tasks.length && <details className="helios-details helios-decision-section">
      <summary>{t('card.tasks.title', { count: run.tasks.length })}</summary>
      <ol className="helios-decision-task-list">{run.tasks.map(item => <li key={item.id}><code>{item.id}</code><div><strong>{item.title}</strong><span>{item.acceptance.join(t('card.listSeparator'))}</span></div></li>)}</ol>
      <div className="helios-decision-hint">{t('card.tasks.hint')}</div>
    </details>}
  </div>
}

function UrgentItems({ run, t }: Props) {
  const output = run.stages[run.currentStage]?.history.at(-1)?.output
  const deferred = output?.acceptanceCriteria.filter(item => item.status === 'deferred') ?? []
  const findings = output?.findings.filter(item => typeof item !== 'string' && ['critical', 'high'].includes(item.severity)) ?? []
  return <div className="helios-decision-urgent">
    {!!deferred.length && <div className="helios-decision-alert" data-tone="warning"><Icon name="alert" size={14} /><span>{t('card.approval.deferred', { criteria: deferred.map(item => item.id).join(t('card.listSeparator')) })}</span></div>}
    {!!findings.length && <div className="helios-decision-alert" data-tone="error"><Icon name="alert" size={14} /><strong>{t('card.approval.highFindings', { count: findings.length })}</strong></div>}
  </div>
}

export function ApprovalDecision({ run, t, route, outcome, targetText, inspect, changes, log, children }: Props & {
  route: ReturnType<typeof approvalRoute>
  outcome: string
  targetText: (id: string) => string
  inspect: (id: string) => void
  changes: () => void
  log: () => void
  children: ReactNode
}) {
  const { final, design, output, target, reject } = route
  const stage = run.workflow.stages[run.currentStage]
  const { risk, repositoryTargets } = run
  const heading = t(design ? 'decision.design' : final ? 'decision.final' : output?.outcome === 'failed' ? 'card.status.confirmRework' : 'decision.stage')
  const checks = verificationRoute(run)
  const ids = [...new Set([...(stage?.freshStages ?? []), ...checks.map(check => check.id), run.currentStage])]
  const count = design ? output?.interfaces?.length : undefined
  const publish = count && run.spec?.sources.find(item => item.kind === 'interface-doc')
  const pending = run.deliveryState === 'pending' && repositoryTargets.some(item => item.isolated && item.deliveryHead && (item.deliveryBase ?? item.baseHead) && item.deliveryHead !== (item.deliveryBase ?? item.baseHead))
  const plan = Object.keys(run.stages).find(id => runStageKind(run, id) === 'design') ?? Object.keys(run.stages).find(id => runStageKind(run, id) === 'requirements')
  const testing = runStageKind(run, run.currentStage) === 'testing' ? run.currentStage : checks.findLast(item => item.kind === 'testing')?.id
  const openReviewCount = run.gaps.length + run.qualityChecklist.filter(item => item.status === 'open').length
  const detailCount = (count ?? 0) + run.tasks.length + openReviewCount
  return <section className="helios-decision" aria-label={heading}>
    <div className="helios-decision-hero">
      <span className="helios-decision-hero-icon"><Icon name={final ? 'check' : 'file'} size={17} /></span>
      <div className="helios-decision-hero-copy">
        <strong>{heading}</strong>
        <span>{t('card.approval.version', { stage: stageLabel(t, run.currentStage), attempt: run.stages[run.currentStage]?.history.at(-1)?.attempt ?? '—' })}</span>
      </div>
      {risk && <span className="helios-decision-risk-badge" data-level={risk.level}>{t('card.risk')} {risk.level}</span>}
    </div>
    <div className="helios-decision-main">
      {output?.summary && <div className="helios-decision-summary" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{output.summary}</div>}
      <div className="helios-decision-facts">
        {!checks.some(item => item.id === run.currentStage && (final || stage?.finalCheck)) && <span>{t('card.approval.basis', { outcome })}</span>}
        {(!design || run.changes) && <strong><ChangeScope run={run} t={t} /></strong>}
      </div>
    </div>
    {risk && <details className="helios-details helios-decision-risk" data-level={risk.level}>
      <summary><Icon name="alert" size={15} /><strong>{t('card.risk')} {risk.level} · {riskReasons(t, risk.reasons)}</strong></summary>
      <p>{riskPolicy(t, risk)}</p>
    </details>}
    <UrgentItems run={run} t={t} />
    {!!detailCount && <details className="helios-details helios-decision-expand">
      <summary>{t('decision.details', { count: detailCount })}{openReviewCount ? ` · ${t('decision.openReview', { count: openReviewCount })}` : ''}</summary>
      <div className="helios-decision-expand-body">
        <OpenItems run={run} t={t} />
        {!!count && <details className="helios-details helios-decision-section">
          <summary>{t('comparison.interfaces')} · {count}</summary>
          {output?.interfaces?.map((item, index) => <Endpoint key={`${run.approvalToken}:${index}`} item={item} />)}
        </details>}
      </div>
    </details>}
    {(final || stage?.finalCheck) && <>
      <div className="helios-decision-links"><strong>{t('decision.evidence')}</strong>
        {checks.map(check => {
          const result = stageEvidence(run, check)
          return <button type="button" key={check.id} className="helios-link-button" onClick={() => inspect(check.id)}>
            {stageLabel(t, check.id)} · <span style={{ color: result === 'passed' ? theme.success : theme.warning }}>{t(`verification.${result}`)}</span>
          </button>
        })}
        {!checks.some(check => check.kind === 'testing') && <span>{t('verification.testing')} · {t(`verification.${verificationResult(run).testing}`)}</span>}
      </div>
      <Revisions run={run} ids={ids} t={t} />
    </>}
    <nav className="helios-decision-links helios-decision-quicklinks" aria-label={t('card.inspect')}>
      {plan && <button className="helios-link-button" type="button" onClick={() => inspect(plan)}>{t('card.plan')}</button>}
      {run.currentStage !== plan && run.currentStage !== testing && <button className="helios-link-button" type="button" onClick={() => inspect(run.currentStage)}>{t('decision.result')}</button>}
      {changesVisibility(run).visible && <button className="helios-link-button" type="button" onClick={changes}>{t('card.code')}</button>}
      {testing && <button className="helios-link-button" type="button" onClick={() => inspect(testing)}>{t('card.acceptance')}</button>}
      <button className="helios-link-button" type="button" onClick={log}>{t('card.log')}</button>
    </nav>
    {children}
    {target && <div className="helios-decision-after">
      <div className="helios-decision-after-heading"><Icon name="arrow" size={14} /><strong>{t('decision.after')}</strong></div>
      <div className="helios-decision-after-content">
        {count ? publish ? t('decision.publish', { count, target: publish.ref }) : t('decision.freeze', { count }) : null}
        {' '}{final ? t(pending ? 'decision.pending' : 'decision.complete') : t('decision.next', { stage: targetText(target) })}
        {final && repositoryTargets.some(item => !item.isolated) && ` ${t('decision.original')}`}
        {(final || stage?.finalCheck) && ` ${t('decision.recheck')}`}
      </div>
      <div className="helios-decision-after-reject">{reject ? t('card.flow.reject', { stage: targetText(reject) }) : t('decision.unavailable')}</div>
    </div>}
    {run.publish?.status === 'publishing' && <div role="status">{t('decision.publishing')}</div>}
    {run.publish?.status === 'failed' && <div role="alert" style={{ color: theme.error }}>{run.publish.reason}</div>}
  </section>
}
