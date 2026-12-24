/** Shared Profile visibility for current and pre-profile historical rows. */
export function visibleRunProfile(alias = 'runs'): string {
  return `(${alias}.profile IS NULL OR ${alias}.profile = ?)`
}
