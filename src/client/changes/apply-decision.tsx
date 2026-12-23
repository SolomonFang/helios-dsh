import type { RepositoryTarget, RunSnapshot } from '../../domain.js'
import type { DeliveryDecision } from '../../integration-rules.js'
import type { HeliosTranslate } from '../copy.js'
import { theme } from '../theme.js'
import { shortSourceBranch } from './shared.js'
import { deliveryBasisSnapshot } from '../../delivery-basis.js'

/** Bind a local confirmation to what was reviewed, not to an object identity
 * that changes on every poll. Never include diffs, prompts or setup logs. */
export function deliveryBasis(run: RunSnapshot, decision: DeliveryDecision) {
  return deliveryBasisSnapshot(run)
}

function impact(target: RepositoryTarget, t: HeliosTranslate) {
  if (!target.isolated) return t('apply.direct')
  if (!target.checkpointed) return t('apply.patch')
  if (target.deliveryHead && target.deliveryHead === target.deliveryBase) return t('apply.unchanged')
  // Mirrors the Host's ref-only path, including a detached original checkout.
  if (target.checkedOutBranch && target.sourceBranch && target.checkedOutBranch !== target.sourceBranch) {
    return t('apply.refOnly', { checkout: shortSourceBranch(target.checkedOutBranch) })
  }
  return t('apply.checkout')
}

export function ApplyDecision({ run, t }: { run: RunSnapshot; t: HeliosTranslate }) {
  const count = run.repositoryTargets.filter(target => target.isolated).length
  const commit = (value?: string) => value
    ? <code title={value}>{value.slice(0, 12)}</code>
    : <span style={{ color: theme.warning }}>{t('apply.unknown')}</span>
  const title = t('apply.targets', { count })
  return <span style={{ display: 'grid', gap: 8, overflowWrap: 'anywhere' }}>
    <strong style={{ color: theme.primary }}>{title}</strong>
    <span role="list" aria-label={title} tabIndex={0} style={{ display: 'grid', gap: 8, maxHeight: '35dvh', overflowY: 'auto' }}>
      {run.repositoryTargets.map(target => (
        <span role="listitem" key={target.sourcePath} style={{ display: 'grid', gap: 2, borderInlineStart: `2px solid ${theme.borderStrong}`, paddingInlineStart: 9 }}>
          <span><bdi>{target.sourcePath}</bdi>{target.isolated && target.checkpointed && <> → <strong style={{ color: theme.primary }}><bdi>{shortSourceBranch(target.sourceBranch) || t('apply.noBranch')}</bdi></strong></>}</span>
          {target.isolated && <span>{t('apply.commits')} · {commit(target.deliveryBase ?? target.baseHead)} → {commit(target.deliveryHead)}</span>}
          <span style={{ color: target.isolated ? theme.secondary : theme.warning }}>{impact(target, t)}</span>
        </span>
      ))}
    </span>
    <span>{t('apply.scope')} {t('apply.rebaseOnly')}</span>
  </span>
}
