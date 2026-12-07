/** The session record namespace helios owns, shared by the Host store and the client card. */
export const RUN_RECORD = 'plugin:helios/run'

/** Return the payload of one Helios run record, or undefined for any other event. */
export function runRecordOf(event: { type?: unknown; data?: unknown } | null | undefined): unknown {
  return event && event.type === RUN_RECORD ? event.data : undefined
}
