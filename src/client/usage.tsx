import type { ActivityMetrics } from '../activity.js'
import type { Usage } from '../usage.js'
import { stageLabel, type HeliosTranslate } from './copy.js'
import { theme } from './theme.js'

const number = new Intl.NumberFormat('en-US')
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })

function estimate(value: number) {
  return value > 0 && value < 0.000001 ? '< $0.000001' : usd.format(value)
}

function summary(t: HeliosTranslate, usage: Usage) {
  const { attempts, measured, priced, unobserved, missingExecutions } = usage
  if (!attempts) return t('activity.usage.unknown')
  const partial = measured < attempts || priced < attempts || unobserved > 0 || missingExecutions > 0
  return <>
    {t('activity.usage.measured', { value: measured ? number.format(usage.totalTokens) : '—', measured, attempts })}
    {' · '}{t('activity.usage.estimated', { value: priced ? estimate(usage.estimatedUsd) : '—', priced, attempts })}
    {partial && <span style={{ color: theme.warning }}> · {t('activity.usage.partial')}</span>}
  </>
}

function breakdown(t: HeliosTranslate, usage: Usage) {
  return <>
    {usage.measured > 0 && <div>{t('activity.usage.split', {
      input: number.format(usage.inputTokens), output: number.format(usage.outputTokens),
      read: number.format(usage.cacheReadTokens), write: number.format(usage.cacheWriteTokens),
      other: number.format(usage.unclassifiedTokens),
    })}</div>}
    {usage.activations > 0 && <div>{t('activity.usage.calls', { count: usage.activations, attempts: usage.attempts })}</div>}
    {usage.unobserved > 0 && <div style={{ color: theme.warning }}>{t('activity.usage.unobserved', { count: usage.unobserved })}</div>}
    {usage.missingExecutions > 0 && <div style={{ color: theme.warning }}>{t('activity.usage.missing', { count: usage.missingExecutions })}</div>}
  </>
}

interface Props {
  t: HeliosTranslate
  usage: Usage | undefined
  stages?: ActivityMetrics['stages']
}

export function hasUsage(usage: Usage | undefined): usage is Usage {
  return Boolean(usage && (usage.activations || usage.attempts || usage.missingExecutions))
}

/** Keep the denominator beside each subtotal, even when this section is closed.
 * Neither an unmetered call nor a missing price is evidence of zero cost. */
export function UsageDetails({ t, usage, stages }: Props) {
  if (!hasUsage(usage)) return null
  const ranked = stages?.flatMap(({ stage, agent, usage }) => hasUsage(usage) ? [{ stage, agent, usage }] : [])
    .sort((a, b) => (b.usage.measured ? b.usage.totalTokens : -1) - (a.usage.measured ? a.usage.totalTokens : -1))
  return <details style={{ minWidth: 0, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>
    <summary style={{ cursor: 'pointer' }}>
      <strong style={{ color: theme.primary }}>{t('activity.usage.title')}</strong> · {summary(t, usage)}
    </summary>
    <div style={{ display: 'grid', gap: 3, paddingInlineStart: 14, marginTop: 4 }}>
      {breakdown(t, usage)}
      {ranked?.length ? <>
        <strong style={{ color: theme.primary }}>{t('activity.usage.byStage')}</strong>
        {ranked.map(row => <details key={row.stage}>
          <summary style={{ cursor: 'pointer' }}>
            <strong style={{ color: theme.primary }}>{stageLabel(t, row.stage)}</strong>
            {row.agent && ` (${row.agent})`} · {summary(t, row.usage)}
          </summary>
          <div style={{ paddingInlineStart: 14 }}>{breakdown(t, row.usage)}</div>
        </details>)}
      </> : null}
      <div>{t('activity.usage.scope')}</div>
    </div>
  </details>
}
