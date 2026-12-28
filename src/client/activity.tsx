import { useEffect, useRef, useState } from 'react'
import type { ActivityEntry, ActivityLoader, ActivityMetrics, ActivityPage } from '../activity.js'
import { formatDateTime, formatDuration, stageLabel, type HeliosTranslate } from './copy.js'
import type { HeliosKey } from './locales/index.js'
import { riskPolicy, riskReasons } from './delivery-overview.js'
import { theme } from './theme.js'
import { hasUsage, UsageDetails } from './usage.js'

interface Props {
  runId: string
  updatedAt: string
  load: ActivityLoader
  t: HeliosTranslate
}

type Fact = ActivityEntry['fact']

function duration(t: HeliosTranslate, ms: number | null) {
  if (ms === null || ms < 0) return t('time.unknown')
  return ms > 0 && ms < 1000 ? t('activity.ms', { ms }) : formatDuration(t, ms / 1000)
}

function Metrics({ metrics, t }: { metrics: ActivityMetrics; t: HeliosTranslate }) {
  const totals = [
    [t('activity.execution'), duration(t, metrics.executionMs)],
    [t('activity.wait'), duration(t, metrics.approvalWaitMs)],
    [t('activity.decisions'), metrics.decisions],
    [t('activity.rework'), metrics.reworkRequests],
    [t('activity.first'), t(`activity.first.${metrics.firstAcceptance}`)],
  ] as const
  return <>
    <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(120px, 100%), 1fr))', gap: 8, margin: 0 }}>
      {totals.map(([label, value]) => <div key={label}>
        <dt>{label}</dt>
        <dd style={{ margin: 0, fontSize: 14, fontWeight: 600, color: theme.primary }}>{value}</dd>
      </div>)}
    </dl>
    {metrics.stages.length > 0 && <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 16px' }}>
      {metrics.stages.map(stage => <span key={stage.stage}>
        {stageLabel(t, stage.stage)} · {t('activity.attempts', { count: stage.attempts })} · {duration(t, stage.executionMs)}
      </span>)}
    </div>}
    <UsageDetails t={t} usage={metrics.usage} stages={metrics.stages} />
    <div>{t('activity.waitNote')}</div>
    {metrics.waitingSince && <div style={{ color: theme.business }}>
      {t('activity.waiting')} <time dateTime={metrics.waitingSince}>{formatDateTime(t, metrics.waitingSince)}</time>
    </div>}
  </>
}

// Custom workflows may supply their own outcomes and stage IDs.
const outcomes = new Map<string, HeliosKey>([
  ['completed', 'card.outcome.completed'], ['approved', 'card.outcome.approved'], ['passed', 'card.outcome.passed'],
  ['failed', 'card.outcome.failed'], ['blocked', 'card.outcome.blocked'], ['skipped', 'card.outcome.skipped'], ['changes_requested', 'card.outcome.changesRequested'],
  ['needs_clarification', 'card.outcome.needsClarification'],
])
const targets = new Map<string, HeliosKey>([['@complete', 'card.target.complete'], ['@pause', 'card.target.pause'], ['@fail', 'card.target.fail']])
const criteria = new Map<string, HeliosKey>([
  ['met', 'card.criterion.met'], ['unmet', 'card.criterion.unmet'], ['pending', 'card.criterion.pending'],
  ['not_applicable', 'card.criterion.notApplicable'], ['deferred', 'card.criterion.deferred'],
])

function verdict(t: HeliosTranslate, value: string) {
  const key = outcomes.get(value)
  return t('activity.verdict', { outcome: key ? t(key) : value })
}

function eventTitle(t: HeliosTranslate, fact: Fact) {
  const stage = 'stage' in fact ? `${stageLabel(t, fact.stage)} #${fact.attempt} · ` : ''
  switch (fact.kind) {
    case 'execution': return <>{stage}{t(`activity.execution.${fact.status}`)}
      {fact.outcome && <> · <span style={{ color: fact.outcome === 'failed' || fact.outcome === 'changes_requested' ? theme.error : undefined }}>
        {verdict(t, fact.outcome)}
      </span></>}
      {' · '}{duration(t, fact.endedAt ? Date.parse(fact.endedAt) - Date.parse(fact.startedAt) : null)}
    </>
    case 'approval_requested': return stage + t(fact.final ? 'activity.finalRequested' : 'activity.requested')
    case 'approval_interrupted': return stage + t('activity.interrupted')
    case 'decision': return stage + t(`card.approvalHistory.${fact.action}`)
    case 'delivery': return t(`card.status.${fact.state}`)
    case 'baseline': return `${t('activity.baseline')} · ${fact.branch}`
    case 'rebase': return `${t('activity.rebase')} · ${t(fact.contentChanged ? 'activity.changed' : 'activity.unchanged')}`
    case 'accept_rebase': return t('activity.acceptedRebase')
  }
}

function eventDetails(t: HeliosTranslate, fact: Fact) {
  switch (fact.kind) {
    case 'baseline': return <div>{fact.sourcePath} · {fact.requested} → {fact.branch} · <code>{fact.head}</code></div>
    case 'rebase': return <div>{fact.repository} · <code>{fact.fromHead}</code> → <code>{fact.toHead}</code>
      {fact.requiresChecks && ` · ${t('activity.checksRequired')}`}</div>
    case 'accept_rebase': return <div>{fact.repository} · <code>{fact.head}</code></div>
    case 'decision': {
      const target = targets.get(fact.target)
      return <>
        <div>{verdict(t, fact.outcome)} → {target ? t(target) : stageLabel(t, fact.target)}</div>
        {fact.riskAcknowledgements?.length ? <div>{t('activity.riskConfirmed')}: {riskReasons(t, fact.riskAcknowledgements)}</div> : null}
        {fact.deferredCriteria?.length ? <div>{t('activity.deferredConfirmed')}: {fact.deferredCriteria.join(t('card.listSeparator'))}</div> : null}
        {fact.scopeChanges?.length ? <div>{t('activity.scopeConfirmed')}: {fact.scopeChanges.map(item => item.path).join(t('card.listSeparator'))}</div> : null}
        {fact.feedback && <div className="helios-decision-feedback">{fact.feedback}</div>}
        {fact.approvalBasis && <div>{t('activity.approvalBasis')} · <code>{fact.approvalBasis}</code></div>}
      </>
    }
    case 'execution': return <>
      {fact.agent && <div>{t('activity.usage.agent', { agent: fact.agent })}</div>}
      <UsageDetails t={t} usage={fact.usage} />
      {fact.risk && <div>
        <strong>{t('activity.riskPolicy')} · {fact.risk.level}</strong> · {riskReasons(t, fact.risk.reasons)}
        <div>{riskPolicy(t, fact.risk)}</div>
      </div>}
      {fact.error && <div style={{ color: theme.error }}>{fact.error}</div>}
      {fact.summary && <div>{fact.summary}</div>}
      {fact.checks?.map((check, index) => <div key={index}>
        {check.name} · {t(`card.check.${check.status}`)}{check.repository && ` · ${check.repository}`}
        {check.verification && <> · {check.verification.tool} · <code>{check.verification.callId}</code>
          {check.verification.outputHash && <> · {t('activity.outputHash')} <code>{check.verification.outputHash}</code></>}
        </>}
      </div>)}
      {fact.criteria?.map((criterion, index) => {
        const label = criteria.get(criterion.status)
        return <div key={index}><strong>{criterion.id}</strong> · {label ? t(label) : criterion.status}
          {criterion.references.map(({ kind, reference, repository }, i) => <div key={i} style={{ paddingInlineStart: 12 }}>
            {kind === 'test' || kind === 'review' || kind === 'code' ? t(`card.evidence.${kind}`) : kind}
            {repository && ` · ${repository}`}{reference && <> · <code>{reference}</code></>}
          </div>)}
        </div>
      })}
      {fact.outputHash && <div>{t('activity.outputHash')} · <code>{fact.outputHash}</code></div>}
    </>
  }
}

function TimelineItem({ runId, entry: { seq, fact }, t }: { runId: string; entry: ActivityEntry; t: HeliosTranslate }) {
  // A single attempt may carry hundreds of references. Only mount those
  // details for the rows that have actually been expanded.
  const [open, setOpen] = useState(false)
  const revisions = 'revisions' in fact ? fact.revisions : []
  const expandable = fact.kind === 'execution'
    ? Boolean(revisions.length || fact.revision || fact.agent || hasUsage(fact.usage) || fact.risk || fact.error || fact.summary || fact.checks?.length || fact.criteria?.length || fact.outputHash)
    : fact.kind === 'delivery' ? revisions.length > 0 : fact.kind !== 'approval_requested' && fact.kind !== 'approval_interrupted'
  const title = <>
    <time dateTime={fact.at} title={fact.at} style={{ color: theme.tertiary }}>#{seq} · {formatDateTime(t, fact.at)}</time>
    {' · '}<strong style={{ color: theme.primary }}>{eventTitle(t, fact)}</strong>
  </>
  return <li style={{ borderTop: `1px solid ${theme.border}`, paddingBlock: 6 }}>
    {expandable ? <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary style={{ cursor: 'pointer' }}>{title}</summary>
      {open && <div style={{ paddingInlineStart: 16, marginTop: 4, display: 'grid', gap: 3 }}>
        {revisions.map(({ repository, revision }) => <div key={repository}>{repository} · <code>{revision}</code></div>)}
        {'revision' in fact && fact.revision && !revisions.length && <code>{fact.revision}</code>}
        {eventDetails(t, fact)}
        {'clipped' in fact && fact.clipped && <div style={{ color: theme.warning }}>{t('activity.clipped')} <code>/helios evidence {runId} --before {seq + 1} --json</code></div>}
      </div>}
    </details> : title}
  </li>
}

function merge(entries: ActivityEntry[], next: ActivityEntry[]) {
  return [...new Map([...entries, ...next].map(entry => [entry.seq, entry])).values()].sort((a, b) => b.seq - a.seq)
}

export function RunActivity(props: Props) {
  return <History key={props.runId} {...props} />
}

function History({ runId, updatedAt, load, t }: Props) {
  const [page, setPage] = useState<ActivityPage>()
  const [refresh, setRefresh] = useState(0)
  const [status, setStatus] = useState<'loading' | 'failed' | 'ready'>('loading')
  const [older, setOlder] = useState<number>()
  const [olderFailed, setOlderFailed] = useState(false)
  const newest = useRef<number | undefined>(undefined)

  // A refresh must neither reset the tail cursor nor cancel an in-flight older page.
  useEffect(() => {
    let cancelled = false
    const until = newest.current
    async function update() {
      setStatus('loading')
      const head = await load(runId)
      if (cancelled) return
      if (head.runId !== runId) throw new Error()
      const entries = [...head.entries]
      let cursor = head.before
      // Several pages may have been appended between refreshes. Never assume
      // that visible sequence numbers are consecutive.
      while (until !== undefined && cursor !== undefined && cursor > until) {
        const part = await load(runId, cursor)
        if (cancelled) return
        if (part.runId !== runId || (part.before !== undefined && part.before >= cursor)) throw new Error()
        entries.push(...part.entries)
        cursor = part.before
      }
      newest.current = entries[0]?.seq ?? until
      setPage(previous => previous?.entries.length
        ? { ...previous, entries: merge(previous.entries, entries), metrics: head.metrics }
        : head)
      setStatus('ready')
    }
    void update().catch(() => { if (!cancelled) setStatus('failed') })
    return () => { cancelled = true }
  }, [runId, load, updatedAt, refresh])

  useEffect(() => {
    if (older === undefined) return
    let cancelled = false
    async function append(cursor: number) {
      const part = await load(runId, cursor)
      if (part.runId !== runId || (part.before !== undefined && part.before >= cursor)) throw new Error()
      if (!cancelled) setPage(previous => previous && { ...previous, entries: merge(previous.entries, part.entries), before: part.before })
    }
    void append(older).catch(() => { if (!cancelled) setOlderFailed(true) })
      .finally(() => { if (!cancelled) setOlder(undefined) })
    return () => { cancelled = true }
  }, [runId, load, older])

  const busy = status === 'loading' || older !== undefined
  return <section aria-label={t('activity.title')} aria-busy={busy} style={{ display: 'grid', gap: 6, minWidth: 0, overflowWrap: 'anywhere', color: theme.secondary, fontSize: 12, lineHeight: 1.65, marginBlock: 12 }}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
      <strong style={{ color: theme.primary }}>{t('activity.title')}</strong>
      <button type="button" className="helios-link-button" disabled={status === 'loading'} onClick={() => setRefresh(value => value + 1)}>
        {t(status === 'failed' ? 'action.retry' : 'activity.refresh')}
      </button>
    </div>
    {busy && <progress aria-label={t('activity.loading')} style={{ width: '100%', height: 4, accentColor: theme.business }} />}
    {status === 'failed' && <div role="alert" style={{ color: theme.error }}>{t(page ? 'activity.refreshFailed' : 'activity.loadFailed')}</div>}
    {page && <>
      <Metrics metrics={page.metrics} t={t} />
      <strong style={{ color: theme.primary }}>{t('activity.timeline')}</strong>
      {page.entries.length ? <ol aria-label={t('activity.timeline')} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {page.entries.map(entry => <TimelineItem key={entry.seq} runId={runId} entry={entry} t={t} />)}
      </ol> : <div role="status">{t('activity.empty')}</div>}
      {olderFailed && <div role="alert" style={{ color: theme.error }}>{t('activity.earlierFailed')}</div>}
      {page.before !== undefined && <button type="button" className="helios-link-button" disabled={older !== undefined}
        onClick={() => { setOlderFailed(false); setOlder(page.before) }}>
        {olderFailed ? `${t('action.retry')} · ` : ''}{t('activity.earlier')}
      </button>}
    </>}
  </section>
}
