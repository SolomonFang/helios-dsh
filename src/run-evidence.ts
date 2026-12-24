import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { visibleRunProfile } from './visibility.js'
import { isDeepStrictEqual } from 'node:util'
import type { RunSnapshot, StageExecution } from './domain.js'
import { runStageKind } from './stage-kind.js'
import { acceptanceGaps, nextEnabled, verificationBlock } from './verification.js'
import { activityMetrics } from './activity-metrics.js'
import { activityPageSchema, type ActivityMetrics } from './activity.js'

/** The run row is a bounded working view. The journal holds durable facts only,
 * not every in-progress save, raw model response, patch or command output. */
export const evidenceSchema = `
  CREATE TABLE IF NOT EXISTS run_evidence (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    fact_key TEXT NOT NULL,
    payload TEXT NOT NULL CHECK(json_valid(payload)),
    PRIMARY KEY (run_id, seq),
    UNIQUE (run_id, fact_key)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS immutable_run_evidence BEFORE UPDATE ON run_evidence
    BEGIN SELECT RAISE(ABORT, 'Helios evidence is immutable'); END;
  CREATE TRIGGER IF NOT EXISTS protect_run_evidence BEFORE DELETE ON run_evidence
    WHEN EXISTS (SELECT 1 FROM runs WHERE id = OLD.run_id AND json_extract(snapshot, '$.deletedAt') IS NULL)
    BEGIN SELECT RAISE(ABORT, 'Delete the run before removing evidence'); END;
`

function revisionSet(revisions: Record<string, string>) {
  return Object.keys(revisions).sort().map(repository => ({ repository, revision: revisions[repository]! }))
}

function outputHash(output: StageExecution['output']) {
  return output && createHash('sha256').update(JSON.stringify(output)).digest('hex')
}

function executionFact(run: RunSnapshot, stage: string, execution: StageExecution) {
  const { attempt, status, output, startedAt, endedAt, revision, repositoryRevisions } = execution
  const kind = runStageKind(run, stage)
  const target = output && run.workflow.stages[stage]?.on[output.outcome]
  const rework = status === 'completed' && !!target && runStageKind(run, nextEnabled(run, target)) === 'development'
    && ((kind === 'review' && output?.outcome === 'changes_requested') || (kind === 'testing' && output?.outcome === 'failed'))
  return {
    kind: 'execution' as const, stage, attempt, status, startedAt, at: endedAt ?? startedAt,
    ...(execution.usage ? { usage: execution.usage, usageRoutes: execution.usageRoutes, agent: run.workflow.stages[stage]?.agent } : {}),
    risk: execution.risk,
    ...(endedAt ? { endedAt } : {}), ...(rework ? { rework: true } : {}),
    revision, revisions: revisionSet(repositoryRevisions), outcome: output?.outcome,
    summary: output?.summary, error: execution.error?.slice(0, 2000),
    outputHash: outputHash(output),
    repositories: execution.repositoryExecutions.map(item => ({
      repository: item.sourcePath, revision: item.revision, status: item.status,
      outcome: item.output?.outcome, outputHash: outputHash(item.output), reusedFromAttempt: item.reusedFromAttempt,
    })),
    checks: output?.checks.map(({ name, status, repository, verification }) => ({ name, status, repository, verification })),
    criteria: output?.acceptanceCriteria.map(({ id, status, evidence }) => ({
      id, status, references: evidence.map(({ kind, repository, reference }) => ({ kind, repository, reference })),
    })),
  }
}

type Transition = NonNullable<RunSnapshot['repositoryTargets'][number]['deliveryRebase']>
type Baseline = NonNullable<RunSnapshot['baselineDecisions']>[number]
type Decision = RunSnapshot['approvalHistory'][number]
type Fact = ReturnType<typeof executionFact>
  | { kind: 'approval_requested'; stage: string; attempt: number; at: string; final: boolean }
  | { kind: 'approval_interrupted'; stage: string; attempt: number; at: string }
  | { kind: 'delivery'; at: string; state: 'applied' | 'discarded'; verified?: boolean; appliedRisk?: NonNullable<RunSnapshot['risk']>['level']; revisions: ReturnType<typeof revisionSet> }
  | ({ kind: 'decision'; source: 'human'; at: string; revisions: ReturnType<typeof revisionSet> } & Omit<Decision, 'repositoryRevisions' | 'decidedAt'>)
  | ({ kind: 'baseline'; at: string } & Baseline)
  | ({ kind: 'rebase'; repository: string; at: string } & Omit<Transition, 'revalidatedAt' | 'confirmationId'>)
  | { kind: 'accept_rebase'; source: 'human'; repository: string; at: string; head: string; transition: string; confirmationId?: string | undefined }

export interface EvidenceEntry { seq: number; key: string; fact: Fact }
export interface EvidencePage { runId: string; entries: EvidenceEntry[]; metrics: ActivityMetrics; before?: number }

/** The command retains full feedback and references. Limit potentially large
 * fields in the UI without shortening identifiers or implying completeness. */
export function activityPreview(page: EvidencePage) {
  const entries = page.entries.map(({ seq, fact }) => {
    if (fact.kind === 'decision' && fact.feedback && fact.feedback.length > 2000) {
      return { seq, fact: { ...fact, feedback: fact.feedback.slice(0, 2000), clipped: true } }
    }
    if (fact.kind === 'execution' && fact.criteria) {
      let remaining = 20
      let clipped = false
      const criteria = fact.criteria.map(criterion => {
        const references = criterion.references.slice(0, remaining)
        remaining -= references.length
        if (references.length < criterion.references.length) clipped = true
        return { ...criterion, references }
      })
      return { seq, fact: { ...fact, criteria, clipped } }
    }
    return { seq, fact }
  })
  return activityPageSchema.parse({ ...page, entries })
}

/** Only keep private schema-normalized executions, never mutable runner objects.
 * This lets frequent progress saves skip hashing and querying unchanged outputs. */
export interface SealedExecutions {
  runId: string
  attempts: Map<string, StageExecution>
}

/** Normalize and hash before acquiring SQLite's writer lock. */
export function prepareEvidence(run: RunSnapshot, previous?: SealedExecutions) {
  if (run.deletedAt) return null
  const facts = new Map<string, Fact>()
  const sealed: SealedExecutions = { runId: run.id, attempts: new Map() }
  for (const [stage, state] of Object.entries(run.stages)) {
    for (const execution of state.history) {
      if (execution.status === 'running') continue
      const key = `stage:${stage}:${execution.attempt}`
      if (sealed.attempts.has(key)) throw new Error(`Duplicate stage attempt: ${key}`)
      sealed.attempts.set(key, execution)
      if (previous?.runId === run.id && isDeepStrictEqual(previous.attempts.get(key), execution)) continue
      facts.set(key, executionFact(run, stage, execution))
    }
  }
  run.approvalHistory.forEach(({ repositoryRevisions, decidedAt, ...decision }, index) => {
    facts.set(`decision:${index}`, { kind: 'decision', source: 'human', at: decidedAt, revisions: revisionSet(repositoryRevisions), ...decision })
  })
  run.baselineDecisions?.forEach((item, index) => {
    facts.set(`baseline:${index}`, { kind: 'baseline', at: item.confirmedAt, ...item })
  })
  for (const target of run.repositoryTargets) {
    const repository = target.sourcePath
    const transitions = [...(target.deliveryRebaseHistory ?? [])]
    if (target.deliveryRebase) transitions.push(target.deliveryRebase)
    transitions.forEach(({ revalidatedAt, confirmationId, ...item }, index) => {
      const key = `rebase:${index}:${repository}`
      facts.set(key, { kind: 'rebase', repository, at: item.recordedAt, ...item })
      if (revalidatedAt) facts.set(`accept:${key}`, {
        kind: 'accept_rebase', source: 'human', repository, at: revalidatedAt, head: item.toHead, transition: key, confirmationId,
      })
    })
  }
  const records = [...facts].sort(([, a], [, b]) => a.at.localeCompare(b.at))
    .map(([key, fact]) => ({ key, payload: JSON.stringify(fact) }))
  return { records, sealed }
}

/** Read the previous persisted state, not the already-mutated Runner object.
 * Only the CAS winner commits these edges. Refreshes and clarification saves
 * within a gate must never restart its clock. */
export function captureTransitions(db: DatabaseSync, run: RunSnapshot, version: number, evidence: ReturnType<typeof prepareEvidence>) {
  if (!evidence) return
  const previous = db.prepare(`SELECT delivery_state, current_stage,
    CASE WHEN status = 'waiting_approval' THEN json_extract(snapshot, '$.stages."' || current_stage || '".history[#-1].attempt') END AS attempt,
    CASE WHEN status = 'waiting_approval' THEN json_array_length(snapshot, '$.approvalHistory') END AS decisions
    FROM runs WHERE id = ?`).get(run.id) as { delivery_state: string | null; current_stage: string; attempt: number | null; decisions: number | null } | undefined
  const stage = run.currentStage
  const current = run.status === 'waiting_approval' ? run.stages[stage]?.history.at(-1) : undefined
  const at = run.updatedAt
  const record = (fact: Fact) => {
    evidence.records.push({ key: `${fact.kind}:${version}`, payload: JSON.stringify(fact) })
  }
  const same = previous && previous.current_stage === stage && current?.attempt === previous.attempt
  if (previous?.attempt && !same) {
    const decided = run.approvalHistory.slice(previous.decisions ?? 0).some(item =>
      item.stage === previous.current_stage && item.attempt === previous.attempt && item.action !== 'skipped')
    if (!decided) record({ kind: 'approval_interrupted', stage: previous.current_stage, attempt: previous.attempt, at })
  }
  if (current?.output && !same) {
    const target = run.workflow.stages[stage]?.on[current.output.outcome]
    record({ kind: 'approval_requested', stage, attempt: current.attempt, at, final: !!target && nextEnabled(run, target) === '@complete' })
  }
  if (previous?.delivery_state === 'pending' && (run.deliveryState === 'applied' || run.deliveryState === 'discarded')) {
    const revisions = revisionSet(Object.fromEntries(run.repositoryTargets.flatMap(target =>
      target.isolated && target.deliveryHead ? [[target.sourcePath, target.deliveryHead]] : [])))
    // Freeze acceptance at application, never reconstruct it later from an
    // approval in another attempt or from an unrelated run of this requirement.
    record({ kind: 'delivery', at, state: run.deliveryState, revisions,
      ...(run.deliveryState === 'applied' && run.risk ? { appliedRisk: run.risk.level } : {}),
      ...(run.deliveryState === 'applied' ? { verified: run.status === 'completed'
        && !acceptanceGaps(run).length && !verificationBlock(run) } : {}),
    })
  }
}

/** Must run inside the same BEGIN IMMEDIATE as the version-checked run update.
 * A repeated key with different evidence is a conflict, never an upsert. */
export function appendEvidence(db: DatabaseSync, runId: string, evidence: ReturnType<typeof prepareEvidence>) {
  if (!evidence) {
    db.prepare('DELETE FROM run_evidence WHERE run_id = ?').run(runId)
    return
  }
  if (!evidence.records.length) return
  const lookup = db.prepare('SELECT payload = ? AS matches FROM run_evidence WHERE run_id = ? AND fact_key = ?')
  const insert = db.prepare(`INSERT INTO run_evidence (run_id, seq, fact_key, payload)
    VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM run_evidence WHERE run_id = ?), ?, ?)`)
  for (const { key, payload } of evidence.records) {
    const stored = lookup.get(payload, runId, key)
    if (!stored) insert.run(runId, runId, key, payload)
    else if (!stored.matches) throw new Error(`Conflicting immutable evidence: ${runId} / ${key}`)
  }
}

/** Descending keyset pagination keeps a page stable as the run appends facts. */
export function evidencePage(db: DatabaseSync, profile: string, runId: string, before?: number): EvidencePage {
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw new Error('Invalid evidence cursor.')
  // Page and totals must share a read snapshot, even across concurrent writes.
  db.exec('BEGIN')
  try {
    const page = readPage(db, profile, runId, before)
    db.exec('COMMIT')
    return page
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function readPage(db: DatabaseSync, profile: string, runId: string, before?: number): EvidencePage {
  const rows = db.prepare(`SELECT e.seq, e.fact_key, e.payload FROM runs r
    LEFT JOIN run_evidence e ON e.run_id = r.id AND e.seq < ?
    WHERE r.id = ? AND ${visibleRunProfile('r')} AND json_extract(r.snapshot, '$.deletedAt') IS NULL
    ORDER BY e.seq DESC LIMIT 21`).all(before ?? Number.MAX_SAFE_INTEGER, runId, profile)
  if (!rows.length) throw new Error(`Unknown run: ${runId}`)
  const entries = rows.slice(0, 20).flatMap(row => row.seq === null ? [] : [{
    seq: Number(row.seq), key: String(row.fact_key), fact: JSON.parse(String(row.payload)) as Fact,
  }])
  return { runId, entries, metrics: activityMetrics(db, runId), ...(rows.length > 20 ? { before: entries.at(-1)!.seq } : {}) }
}
