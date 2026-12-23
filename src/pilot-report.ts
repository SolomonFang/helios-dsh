import type { DatabaseSync } from 'node:sqlite'
import { journalReader } from './activity-metrics.js'
import { addUsage, emptyUsage, type Usage } from './usage.js'
import { effortCategories, emptyPilotEffort, type PilotEffort } from './effort.js'
import { effortReader } from './effort-store.js'
import { qualityReader } from './quality-store.js'
import { causes, defectCount, emptyPilotQuality, type PilotQuality, type QualityReport } from './quality.js'
import type { ActivityMetrics } from './activity.js'
import { pilotQuerySchema, pilotRisks, type PilotReport, type PilotQuery, type PilotRow } from './pilot.js'

type Risk = typeof pilotRisks[number]
type Outcome = 'applied' | 'discarded' | 'failed' | 'cancelled' | 'completed' | 'open'
export interface RunRow {
  id: string
  cohort: string
  created_at: string
  status: string
  delivery_state: string | null
  risk: string | null
}

function outcome(row: RunRow): Outcome {
  if (row.delivery_state === 'applied' || row.delivery_state === 'discarded') return row.delivery_state
  if (row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled') return row.status
  return 'open'
}

/** Only fully followed-up samples enter outcome and repair statistics. Each
 * applied retry has its own window, even when the first apply was verified. */
function observe(q: PilotQuality, report: QualityReport, appliedRisk?: string) {
  q[report.status]++
  if (report.status !== 'reviewed') return
  const { data } = report
  for (const cause of causes) q.byCause[cause] += data.byCause[cause]
  q.severe += data.severe
  if (data.severe && (appliedRisk === 'L1' || appliedRisk === 'L2')) q.lowRiskSevere = 1
  if (data.severe && !appliedRisk) q.unratedSevere = 1
  if (data.repairSeconds === null) q.missingSeconds = 1
  else { q.knownSeconds = 1; q.repairSeconds += data.repairSeconds }
  if (data.repairUsd === null) q.missingUsd = 1
  else { q.knownUsd = 1; q.repairUsd += data.repairUsd }
}

function addFollowUp(total: PilotQuality, sample: Sample) {
  const q = sample.quality
  if (q.unknown) { total.unknown++; return }
  if (q.due) { total.due++; return }
  if (q.observing) { total.observing++; return }
  total.reviewed++
  if (defectCount(q)) total.affected++
  else if (sample.verified) total.cleanVerified++
  if (q.severe) total.severeSamples++
  for (const cause of causes) total.byCause[cause] += q.byCause[cause]
  // A sample with multiple applications may have both known and missing amounts.
  for (const key of ['severe', 'lowRiskSevere', 'unratedSevere', 'repairSeconds', 'repairUsd',
    'missingSeconds', 'missingUsd', 'knownSeconds', 'knownUsd'] as const) total[key] += q[key]
}

function bucket(risk: PilotRow['risk']) {
  const effort = emptyPilotEffort()
  const quality = emptyPilotQuality()
  const row: PilotRow = {
    effort, quality, meteredRuns: 0, unfinishedRuns: 0,
    risk, samples: 0, runs: 0, standalone: 0, applied: 0, discarded: 0, failed: 0, cancelled: 0, completed: 0, open: 0,
    verifiedApplied: 0, unratedApplied: 0,
    firstApproved: 0, firstRejected: 0, firstPending: 0, firstInterrupted: 0,
    decisions: 0, reworkRequests: 0, medianApplyMs: null, timed: 0,
  }
  const durations: number[] = []
  return {
    add(sample: Sample) {
      row.samples++
      row.runs += sample.runs
      row.meteredRuns = (row.meteredRuns ?? 0) + sample.meteredRuns
      row.unfinishedRuns = (row.unfinishedRuns ?? 0) + sample.unfinishedRuns
      addUsage(row.usage ??= emptyUsage(), sample.usage)
      effort.seconds += sample.effort.seconds
      for (const category of effortCategories) effort.byCategory[category] += sample.effort.byCategory[category]
      effort.activeTimers += sample.effort.activeTimers
      if (sample.confirmedRuns === sample.runs) effort.confirmedSamples++
      if (sample.confirmedRuns === sample.runs || sample.effort.seconds) effort.recordedSamples++
      if (sample.standalone) row.standalone++
      row[sample.outcome]++
      if (sample.outcome === 'applied') addFollowUp(quality, sample)
      if (sample.verified) row.verifiedApplied++
      else if (sample.unrated) row.unratedApplied++
      row.decisions += sample.decisions
      row.reworkRequests += sample.reworkRequests
      switch (sample.firstAcceptance) {
        case 'approved': row.firstApproved++; break
        case 'rejected': row.firstRejected++; break
        case 'pending': row.firstPending++; break
        case 'interrupted': row.firstInterrupted++; break
      }
      if (Number.isFinite(sample.appliedAt)) durations.push(sample.appliedAt - sample.start)
    },
    finish() {
      // All starts, including failures and cancellations, contribute labor.
      if (effort.confirmedSamples === row.samples && row.verifiedApplied) {
        effort.secondsPerVerifiedApply = effort.seconds / row.verifiedApplied
      }
      row.timed = durations.length
      if (row.timed) {
        durations.sort((a, b) => a - b)
        row.medianApplyMs = (durations[Math.floor((row.timed - 1) / 2)]! + durations[Math.floor(row.timed / 2)]!) / 2
      }
      return row
    },
  }
}

interface Sample {
  unfinishedRuns: number
  quality: PilotQuality
  meteredRuns: number
  effort: PilotEffort
  confirmedRuns: number
  usage: Usage
  start: number
  standalone: boolean
  risk: Risk
  outcome: Outcome
  runs: number
  firstAt: number
  firstAcceptance: ActivityMetrics['firstAcceptance']
  appliedAt: number
  verified: boolean
  unrated: boolean
  decisions: number
  reworkRequests: number
}

/** One scalar projection per run, not per event. Keep earlier starts in the
 * ordering: a new retry must not bring an older requirement into this window.
 * No inference from task prose, and no run-center LIMIT or status filter. */
export function pilotRows(db: DatabaseSync, profile: string, workspace?: string, runId?: string): Iterable<RunRow> {
  return db.prepare(`WITH visible AS MATERIALIZED (
    SELECT id, workspace, status, delivery_state, created_at,
      trim(json_extract(snapshot, '$.identity.iterationId')) AS iteration,
      lower(trim(json_extract(snapshot, '$.identity.requirementId'))) AS req,
      json_extract(snapshot, '$.risk.level') AS risk
    FROM runs WHERE profile = ? AND (? IS NULL OR workspace = ?) ${runId ? 'AND id=?' : ''}
      AND CASE WHEN json_valid(snapshot) THEN json_extract(snapshot, '$.deletedAt') IS NULL ELSE 0 END
  ) SELECT id, status, delivery_state, created_at, risk,
      CASE WHEN workspace <> '' AND iteration <> '' AND req <> ''
        THEN json_array(workspace, iteration, req) ELSE id END AS cohort
    FROM visible ORDER BY cohort, julianday(created_at), id`)
    .iterate(profile, workspace ?? null, workspace ?? null, ...(runId ? [runId] : [])) as unknown as Iterable<RunRow>
}

// Fixed cohorts feed the same fold in the same order, without rolling the start cutoff forward.
export function foldPilot(db: DatabaseSync, rows: Iterable<RunRow>, now: number, from: number) {
  const planned = Array.from(rows)
  // Select by the cohort's first start before reading any journal. A retry in
  // the window belongs to an old cohort only when that cohort itself is included.
  const ids: string[] = []
  let selectedCohort: string | undefined
  let included = false
  for (const row of planned) {
    const start = Date.parse(row.created_at)
    if (!Number.isFinite(start) || start > now) continue
    if (row.cohort !== selectedCohort) {
      selectedCohort = row.cohort
      included = start >= from
    }
    if (included) ids.push(row.id)
  }
  const journal = journalReader(db, ids)
  const readEffort = effortReader(db, ids)
  const readQuality = qualityReader(db, now, ids)
  const total = bucket('all')
  const groups = new Map(pilotRisks.map(risk => [risk, bucket(risk)]))
  let current: string | undefined
  let sample: Sample | undefined
  const flush = () => {
    if (!sample) return
    total.add(sample)
    groups.get(sample.risk)!.add(sample)
  }
  for (const row of planned) {
    const start = Date.parse(row.created_at)
    if (!Number.isFinite(start) || start > now) continue
    if (row.cohort !== current) {
      flush()
      current = row.cohort
      sample = start < from ? undefined : {
        effort: emptyPilotEffort(), quality: emptyPilotQuality(), confirmedRuns: 0, meteredRuns: 0, unfinishedRuns: 0,
        usage: emptyUsage(),
        start, standalone: row.cohort === row.id, risk: 'unknown', outcome: 'open', runs: 0,
        firstAt: Infinity, firstAcceptance: 'unknown', appliedAt: Infinity, verified: false, unrated: false, decisions: 0, reworkRequests: 0,
      }
    }
    if (!sample) continue
    const { metrics, firstRequestedAt, appliedAt, verified, appliedRisk } = journal(row.id)
    sample.runs++
    if (outcome(row) === 'open' || row.delivery_state === 'pending') sample.unfinishedRuns++
    const effort = readEffort(row.id, row.status)
    sample.effort.seconds += effort.totalSeconds
    for (const category of effortCategories) sample.effort.byCategory[category] += effort.byCategory[category]
    if (effort.confirmed) sample.confirmedRuns++
    if (effort.timing) sample.effort.activeTimers++
    if (metrics.usage) {
      addUsage(sample.usage, metrics.usage)
      if (metrics.usage.measured) sample.meteredRuns++
    }
    sample.decisions += metrics.decisions
    sample.reworkRequests += metrics.reworkRequests
    if (row.risk && /^L[1-4]$/.test(row.risk) && (sample.risk === 'unknown' || row.risk > sample.risk)) sample.risk = row.risk as Risk
    // A rerun cannot erase an application. Otherwise the last start wins.
    if (sample.outcome !== 'applied') sample.outcome = outcome(row)
    if (firstRequestedAt && Date.parse(firstRequestedAt) < sample.firstAt) {
      sample.firstAt = Date.parse(firstRequestedAt)
      sample.firstAcceptance = metrics.firstAcceptance
    }
    if (row.delivery_state === 'applied') {
      observe(sample.quality, readQuality(row.id, start, appliedAt), appliedRisk)
      sample.verified ||= verified === true
      sample.unrated ||= verified === undefined
      const at = appliedAt ? Date.parse(appliedAt) : NaN
      if (at >= start && at <= now) sample.appliedAt = Math.min(sample.appliedAt, at)
    }
  }
  flush()
  return {
    asOf: new Date(now).toISOString(), total: total.finish(),
    byRisk: [...groups.values()].map(group => group.finish()).filter(row => row.samples),
  }
}

export function pilotReport(db: DatabaseSync, profile: string, input: PilotQuery): PilotReport {
  const query = pilotQuerySchema.parse(input)
  // State and journal facts must reflect the same committed delivery.
  db.exec('BEGIN')
  try {
    const now = Date.now()
    const from = now - query.days * 86_400_000
    const report = { days: query.days, from: new Date(from).toISOString(),
      ...foldPilot(db, pilotRows(db, profile, query.workspace), now, from) }
    db.exec('COMMIT')
    return report
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
