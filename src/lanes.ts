import type { Coverage, Lane, LanePlan } from './domain.js'

/**
 * Group the ends that change into lanes, one per repository.
 *
 * A lane is the smallest unit a person can own: a repository plus the ends that
 * actually change there. Owners come from `lanes.owners`, matching an end first
 * and the repository path second.
 */
export function buildLanePlan(
  coverage: Coverage,
  owners: Record<string, string> = {},
  now = new Date().toISOString(),
): LanePlan {
  const grouped = new Map<string, string[]>()
  for (const cell of coverage.cells) {
    if (cell.decision !== 'change') continue
    const repository = cell.repository ?? ''
    const ends = grouped.get(repository) ?? []
    if (!ends.includes(cell.end)) ends.push(cell.end)
    grouped.set(repository, ends)
  }
  const lanes: Lane[] = [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([repository, ends], index) => {
      const owner = ends.map(end => owners[end]).find(Boolean) ?? owners[repository] ?? ''
      return { id: 'lane-' + String(index + 1), repository, ends: [...ends].sort(), owner }
    })
  return { lanes, createdAt: now }
}
