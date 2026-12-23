import { createHash } from 'node:crypto'
import type { RunSnapshot } from './domain.js'
import { approvalTokenFor } from './approval-token.js'
import { deliveryBasisSnapshot } from './delivery-basis.js'

/** Derived only from Host state. A matching token never bypasses Git checks or
 * deliveryDecision; it proves that this exact confirmation is still current. */
export function deliveryTokenFor(run: RunSnapshot): string | undefined {
  if (run.deletedAt || run.deliveryState !== 'pending') return undefined
  return createHash('sha256').update(deliveryBasisSnapshot(run, approvalTokenFor(run))).digest('hex')
}

export function assertDeliveryToken(run: RunSnapshot, expected: string | undefined): void {
  if (!expected || expected !== deliveryTokenFor(run)) {
    throw new Error(`STALE_DELIVERY: 交付状态或恢复现场已变化，请重新核对。Review the current delivery and confirmation before retrying: ${run.id}`)
  }
}
