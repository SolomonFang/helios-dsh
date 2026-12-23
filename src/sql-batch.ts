/** Bound each IN list so SQLite parameter limits and query plans stay predictable. */
export const sqlBatchSize = 900

export function* idChunks(ids: readonly string[]): Generator<string[]> {
  for (let start = 0; start < ids.length; start += sqlBatchSize) yield ids.slice(start, start + sqlBatchSize)
}

export function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(',')
}
