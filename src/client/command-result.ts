/** The command may have committed, but its read-back did not complete. Never
 * turn this into a generic rejection that invites a blind second write. */
export function acceptedCommandError(message: string): Error {
  return Object.assign(new Error(message), { heliosCommandAccepted: true })
}

export function isAcceptedCommandError(cause: unknown): boolean {
  return cause instanceof Error && (cause as Error & { heliosCommandAccepted?: boolean }).heliosCommandAccepted === true
}
