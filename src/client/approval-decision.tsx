import { useState, type ReactNode } from 'react'
import type { InterfaceEndpoint, RunSnapshot } from '../domain.js'
import { rejectionTarget } from '../approval-route.js'
import { changesVisibility } from '../integration-rules.js'
import { nextEnabled, runStageKind } from '../stage-kind.js'
import { revisionProblem, stageEvidence, verificationRoute, verificationResult } from '../verification.js'
import { stageLabel, type HeliosTranslate } from './copy.js'
import { ChangeScope, riskPolicy, riskReasons } from './delivery-overview.js'
import { theme, tone } from './theme.js'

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
  const output = run.stages[run.currentStage]?.history.at(-1)?.output
  const deferred = output?.acceptanceCriteria.filter(item => item.status === 'deferred') ?? []
  const findings = output?.findings.filter(item => typeof item !== 'string' && ['critical', 'high'].includes(item.severity)) ?? []
  const open = run.qualityChecklist.filter(item => item.status === 'open')
  return <>
    {!!deferred.length && <div style={{ color: theme.warning }}>{t('card.approval.deferred', { criteria: deferred.map(item => item.id).join(t('card.listSeparator')) })}</div>}
    {!!findings.length && <strong style={{ color: theme.error }}>{t('card.approval.highFindings', { count: findings.length })}</strong>}
    {!!run.gaps.length && <details className="helios-details">
      <summary>{t('card.approval.openGaps', { count: run.gaps.length })}</summary>
      {run.gaps.map(gap => <div key={gap.id}>{gap.source} · {gap.detail}</div>)}
    </details>}
    {!!open.length && <details className="helios-details">
      <summary>{t('card.checklist.title', { count: open.length })}</summary>
      {open.map(item => <div key={item.id}><code>{item.id}</code> {item.question} {item.owner === 'host' && t('card.checklist.host')}</div>)}
      {t('card.checklist.hint')}
    </details>}
    {!!run.tasks.length && <details className="helios-details">
      <summary>{t('card.tasks.title', { count: run.tasks.length })}</summary>
      {run.tasks.map(item => <div key={item.id}><code>{item.id}</code> {item.title} {item.acceptance.join(t('card.listSeparator'))}</div>)}
      {t('card.tasks.hint')}
    </details>}
  </>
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
  return <section className="helios-decision" aria-label={heading}>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'baseline' }}>
      <strong style={{ fontSize: 16 }}>{heading}</strong>
      <span>{t('card.approval.version', { stage: stageLabel(t, run.currentStage), attempt: run.stages[run.currentStage]?.history.at(-1)?.attempt ?? '—' })}</span>
    </div>
    {output?.summary && <div style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{output.summary}</div>}
    {!checks.some(item => item.id === run.currentStage && (final || stage?.finalCheck)) && <div>{t('card.approval.basis', { outcome })}</div>}
    {(!design || run.changes) && <strong><ChangeScope run={run} t={t} /></strong>}
    {risk && <div style={{ color: risk.level === 'L4' ? theme.warning : theme.secondary }}>
      <strong>{t('card.risk')} {risk.level}</strong> · {riskReasons(t, risk.reasons)} {riskPolicy(t, risk)}
    </div>}
    <OpenItems run={run} t={t} />
    {!!count && <details className="helios-details">
      <summary>{t('comparison.interfaces')} · {count}</summary>
      {output?.interfaces?.map((item, index) => <Endpoint key={`${run.approvalToken}:${index}`} item={item} />)}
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
    <nav className="helios-decision-links" aria-label={t('card.inspect')}>
      {plan && <button className="helios-link-button" type="button" onClick={() => inspect(plan)}>{t('card.plan')}</button>}
      {run.currentStage !== plan && run.currentStage !== testing && <button className="helios-link-button" type="button" onClick={() => inspect(run.currentStage)}>{t('decision.result')}</button>}
      {changesVisibility(run).visible && <button className="helios-link-button" type="button" onClick={changes}>{t('card.code')}</button>}
      {testing && <button className="helios-link-button" type="button" onClick={() => inspect(testing)}>{t('card.acceptance')}</button>}
      <button className="helios-link-button" type="button" onClick={log}>{t('card.log')}</button>
    </nav>
    {children}
    {target && <div style={{ padding: '8px 12px', borderInlineStart: `3px solid ${theme.business}`, background: tone(theme.business, 5) }}>
      <strong>{t('decision.after')}</strong> {count ? publish ? t('decision.publish', { count, target: publish.ref }) : t('decision.freeze', { count }) : null}
      {' '}{final ? t(pending ? 'decision.pending' : 'decision.complete') : t('decision.next', { stage: targetText(target) })}
      {final && repositoryTargets.some(item => !item.isolated) && ` ${t('decision.original')}`}
      {(final || stage?.finalCheck) && ` ${t('decision.recheck')}`}
      <div style={{ color: theme.secondary }}>{reject ? t('card.flow.reject', { stage: targetText(reject) }) : t('decision.unavailable')}</div>
    </div>}
    {run.publish?.status === 'publishing' && <div role="status">{t('decision.publishing')}</div>}
    {run.publish?.status === 'failed' && <div role="alert" style={{ color: theme.error }}>{run.publish.reason}</div>}
  </section>
}
