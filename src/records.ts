/** Legacy session record namespace read by the client card for historical replay. */
export const RUN_RECORD = 'plugin:helios/run'

/** Return the payload of one Helios run record, or undefined for any other event. */
export function runRecordOf(event: { type?: unknown; data?: unknown } | null | undefined): unknown {
  return event && event.type === RUN_RECORD ? event.data : undefined
}
