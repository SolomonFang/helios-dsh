import type { Agent } from '@deepseek-ai/dsh-agent'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { runSnapshotSchema, type DeliveryMode, type RunSnapshot, type RunStatus } from './domain.js'
import { attentionKindOf, type RunCenterItem } from './format.js'
import { hostAppendPluginRecord } from './host-session.js'
import { RUN_RECORD, runRecordOf } from './records.js'

export interface RunQuery {
  status?: RunStatus
  workspace?: string
  repository?: string
  mode?: DeliveryMode
  requirementId?: string
  iterationId?: string
  search?: string
  attention?: boolean
}

const attentionCondition = `(status IN ('waiting_approval', 'paused', 'failed') OR (status = 'completed' AND delivery_state = 'pending'))`
// A corrupt snapshot must never make a query throw; CASE evaluates json_extract
// only for rows whose snapshot is valid JSON. Invalid rows are skipped by
// parseRow with a warning.
const notDeletedCondition = `(json_valid(runs.snapshot) AND (CASE WHEN json_valid(runs.snapshot) THEN json_extract(runs.snapshot, '$.deletedAt') END) IS NULL)`
const requirementIdExpression = `(CASE WHEN json_valid(runs.snapshot) THEN json_extract(runs.snapshot, '$.identity.requirementId') END)`
const iterationIdExpression = `(CASE WHEN json_valid(runs.snapshot) THEN json_extract(runs.snapshot, '$.identity.iterationId') END)`
const maxLoadedSessions = 64
const heartbeatIntervalMs = 30_000

// Resolved once from the Host installation; undefined disables only the replayed card.
const appendRecord = hostAppendPluginRecord()
let recordWarningShown = false
const staleHeartbeatMs = 120_000

export class RunConflictError extends Error {
  constructor(runId: string) {
    super(`Run ${runId} changed in another Helios process. Reload it before retrying the action.`)
    this.name = 'RunConflictError'
  }
}

// Card replay is a derived view: keep it small enough that a long run cannot
// append megabytes per save. The full snapshot still lives in SQLite.
const cardTaskLimit = 20_000
const cardSummaryLimit = 4_000
const cardArtifactLimit = 8_000
const cardCheckOutputLimit = 2_000
const cardFeedbackLimit = 2_000
const cardHistoryPerStage = 3

/**
 * Owners retired by a closed RunStore in this process.
 *
 * A plugin reload creates a new store with a new owner id while the old pid
 * stays alive; heartbeat freshness alone would then make the new instance treat
 * every old queued run as owned and skip recovery forever.
 */
const retiredOwners = new Set<string>()
const maxRetiredOwners = 256

function clipCardText(value: string, limit: number): string {
  if (value.length <= limit) return value
  return `${value.slice(0, Math.max(0, limit - 20))}…[truncated]`
}

const tombstoneOptionalFields = [
  'identity', 'spec', 'externalContext', 'publish', 'contractFreeze', 'coverage', 'specDrift', 'lanes',
  'feedback', 'error', 'baseRevision', 'initiallyDirty', 'repositoryDiscovery', 'isolationEnabled',
  'isolationRequired', 'isolationBlockId', 'isolationBlockedPaths', 'originalWorkspaceConsent',
  'changes', 'integration', 'preflight',
] as const

/** Keep a replay-suppression tombstone without retaining the run's content. */
function tombstoneOf(run: RunSnapshot): RunSnapshot {
  const tombstone: RunSnapshot = {
    ...run,
    task: '[deleted]',
    repositoryTargets: [],
    approvalHistory: [],
    clarifications: [],
    agents: {},
    stages: Object.fromEntries(Object.keys(run.stages).map(id => [id, { visits: 0, status: 'pending' as const, history: [] }])),
  }
  for (const field of tombstoneOptionalFields) delete tombstone[field]
  return tombstone
}

/**
 * Build the compact snapshot written to the session log for card replay.
 *
 * The card renders outcomes, summaries, findings, checks, acceptance evidence,
 * approvals and the change preview; it does not need every historical attempt
 * or the full artifact. SQLite keeps the complete snapshot and the run center
 * reads it through `inspectRun`.
 */
export function cardRecordOf(run: RunSnapshot): RunSnapshot {
  const card: RunSnapshot = {
    ...run,
    task: clipCardText(run.task, cardTaskLimit),
    stages: Object.fromEntries(Object.entries(run.stages).map(([stageId, stage]) => [stageId, {
      ...stage,
      history: stage.history.slice(-cardHistoryPerStage).map(execution => ({
        ...execution,
        ...(execution.output ? {
          output: {
            ...execution.output,
            summary: clipCardText(execution.output.summary, cardSummaryLimit),
            artifact: clipCardText(execution.output.artifact, cardArtifactLimit),
            findings: execution.output.findings.slice(0, 50),
            checks: execution.output.checks.map(check => ({
              ...check,
              ...(check.output ? { output: clipCardText(check.output, cardCheckOutputLimit) } : {}),
            })),
          },
        } : {}),
        repositoryExecutions: execution.repositoryExecutions.map(repository => ({
          ...repository,
          ...(repository.output ? {
            output: {
              ...repository.output,
              summary: clipCardText(repository.output.summary, cardSummaryLimit),
              artifact: clipCardText(repository.output.artifact, cardArtifactLimit),
            },
          } : {}),
        })),
      })),
    }])) as RunSnapshot['stages'],
    approvalHistory: run.approvalHistory.slice(-50).map(decision => ({
      ...decision,
      ...(decision.feedback ? { feedback: clipCardText(decision.feedback, cardFeedbackLimit) } : {}),
    })),
    agents: Object.fromEntries(Object.entries(run.agents).map(([id, agent]) => [id, {
      ...agent,
      instructions: clipCardText(agent.instructions, 2_000),
    }])) as RunSnapshot['agents'],
    ...(run.integration ? {
      integration: {
        ...run.integration,
        ...(run.integration.message ? { message: clipCardText(run.integration.message, cardFeedbackLimit) } : {}),
        ...(run.integration.rawOutput ? { rawOutput: clipCardText(run.integration.rawOutput, cardFeedbackLimit) } : {}),
      },
    } : {}),
    ...(run.changes ? {
      changes: {
        ...run.changes,
        sets: run.changes.sets.map(set => ({ ...set, files: set.files.slice(0, 50) })),
        warnings: run.changes.warnings.slice(0, 10),
      },
    } : {}),
    ...(run.repositoryDiscovery ? {
      repositoryDiscovery: {
        ...run.repositoryDiscovery,
        repositories: run.repositoryDiscovery.repositories.slice(0, 50),
        warnings: run.repositoryDiscovery.warnings.slice(0, 20),
      },
    } : {}),
    ...(run.preflight ? { preflight: { ...run.preflight, warnings: run.preflight.warnings.slice(0, 20) } } : {}),
    ...(run.spec ? {
      spec: {
        ...run.spec,
        ...(run.spec.content ? { content: clipCardText(run.spec.content, cardArtifactLimit) } : {}),
        ...(run.spec.interfaceContent ? { interfaceContent: clipCardText(run.spec.interfaceContent, cardArtifactLimit) } : {}),
      },
    } : {}),
  }
  return runSnapshotSchema.parse(card)
}

function defaultPidProbe(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Decide whether the process that owned a stored run is still running.
 * Owners are written as `<pid>-<suffix>` by {@link RunStore}; a stale heartbeat
 * also counts as dead so a reused pid cannot keep a crashed run alive forever.
 */
export function ownerIsAlive(
  owner: string | null | undefined,
  heartbeatAt: string | null | undefined,
  now = Date.now(),
  probe: (pid: number) => boolean = defaultPidProbe,
): boolean {
  if (!owner) return false
  if (retiredOwners.has(owner)) return false
  const pid = Number.parseInt(owner, 10)
  if (!Number.isInteger(pid) || pid <= 0) return false
  const heartbeat = heartbeatAt ? Date.parse(heartbeatAt) : Number.NaN
  if (Number.isFinite(heartbeat) && now - heartbeat > staleHeartbeatMs) return false
  return probe(pid)
}

interface RunCenterRow {
  id: string
  session_id: string
  task: string
  status: string
  current_stage: string
  workflow_id: string
  mode: string
  workspace: string
  delivery_state: string | null
  created_at: string
  updated_at: string
  error: string | null
  summary: string | null
  attention_kind: string | null
  repository_paths: string | null
  requirement_id: string | null
  iteration_id: string | null
  platform: string | null
}

export class RunStore {
  private readonly sessions = new Map<string, Map<string, RunSnapshot>>()
  private readonly ownerId = `${process.pid}-${randomUUID().slice(0, 8)}`
  private readonly warnedBadRows = new Set<string>()
  private readonly lastRecord = new Map<string, { at: number; status: string; stage: string }>()
  private readonly versions = new WeakMap<RunSnapshot, number>()
  private database: DatabaseSync | undefined
  private recovered = false
  private disposed = false
  private heartbeat: NodeJS.Timeout | undefined

  constructor(
    private readonly databasePath = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'helios.sqlite'),
    private readonly profile = process.env.DSH_PROFILE ?? '',
  ) {}

  private ensureOpen(): DatabaseSync {
    if (this.disposed) throw new Error('Helios run store is closed.')
    if (this.database) return this.database
    mkdirSync(dirname(this.databasePath), { recursive: true, mode: 0o700 })
    const database = new DatabaseSync(this.databasePath)
    if (this.databasePath !== ':memory:') chmodSync(this.databasePath, 0o600)
    database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        task TEXT NOT NULL,
        status TEXT NOT NULL,
        current_stage TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        workspace TEXT NOT NULL,
        delivery_state TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        snapshot TEXT NOT NULL,
        error TEXT,
        summary TEXT,
        attention_kind TEXT,
        owner TEXT,
        heartbeat_at TEXT,
        profile TEXT,
        write_version INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS runs_session_idx ON runs(session_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS runs_status_idx ON runs(status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS runs_workspace_idx ON runs(workspace, updated_at DESC);
      CREATE INDEX IF NOT EXISTS runs_attention_idx ON runs(delivery_state, updated_at DESC);
      CREATE TABLE IF NOT EXISTS run_repositories (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        source_path TEXT NOT NULL,
        PRIMARY KEY (run_id, source_path)
      );
      CREATE INDEX IF NOT EXISTS run_repositories_path_idx ON run_repositories(source_path, run_id);
    `)
    const columns = new Set((database.prepare('PRAGMA table_info(runs)').all() as Array<{ name: string }>).map(column => column.name))
    for (const column of ['error', 'summary', 'attention_kind', 'owner', 'heartbeat_at', 'profile']) {
      if (!columns.has(column)) database.exec(`ALTER TABLE runs ADD COLUMN ${column} TEXT`)
    }
    if (!columns.has('write_version')) database.exec('ALTER TABLE runs ADD COLUMN write_version INTEGER NOT NULL DEFAULT 0')
    database.exec('CREATE INDEX IF NOT EXISTS runs_profile_idx ON runs(profile, updated_at DESC)')
    this.database = database
    this.recoverGlobal()
    this.startHeartbeat()
    return database
  }

  private startHeartbeat(): void {
    if (this.heartbeat) return
    this.heartbeat = setInterval(() => this.touchOwned(), heartbeatIntervalMs)
    this.heartbeat.unref()
  }

  private touchOwned(): void {
    try {
      this.database
        ?.prepare(`UPDATE runs SET heartbeat_at = ? WHERE owner = ? AND status IN ('running', 'queued')`)
        .run(new Date().toISOString(), this.ownerId)
    } catch {
      // A locked or closed database only delays the next heartbeat.
    }
  }

  close(): void {
    if (this.disposed) return
    // Pause instead of leaving queued rows behind: the next store instance in
    // this process retires this owner id and can recover them, and an explicit
    // resume is safer than silently starting model work after a reload.
    this.pauseOwnedQueued()
    this.disposed = true
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = undefined
    this.database?.close()
    this.database = undefined
    this.lastRecord.clear()
    retiredOwners.add(this.ownerId)
    while (retiredOwners.size > maxRetiredOwners) {
      const oldest = retiredOwners.values().next().value
      if (oldest === undefined) break
      retiredOwners.delete(oldest)
    }
  }

  private pauseOwnedQueued(): void {
    const database = this.database
    if (!database) return
    let rows: unknown[]
    try {
      rows = database.prepare(`SELECT snapshot, write_version FROM runs WHERE owner = ? AND status = 'queued'`).all(this.ownerId)
    } catch {
      return
    }
    for (const row of rows) {
      const run = this.parseRow(row)
      if (!run) continue
      run.status = 'paused'
      run.error = 'DSH restarted while this run was queued; resume it to start.'
      run.updatedAt = new Date().toISOString()
      try {
        this.upsert(run, this.ownerId)
      } catch {
        // Closing must continue even when one row cannot be written.
      }
    }
  }

  private parse(value: unknown): RunSnapshot {
    return runSnapshotSchema.parse(value)
  }

  private parseRow(row: unknown): RunSnapshot | undefined {
    const value = row as { snapshot?: unknown; write_version?: unknown } | null | undefined
    if (!value || typeof value.snapshot !== 'string') return undefined
    try {
      const run = this.parse(JSON.parse(value.snapshot))
      this.versions.set(run, typeof value.write_version === 'number' ? value.write_version : 0)
      return run
    } catch (error) {
      this.warnBadRow(value.snapshot, error)
      return undefined
    }
  }

  private warnBadRow(snapshot: unknown, error: unknown): void {
    let id = '(unknown)'
    try {
      const value = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot
      if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
        id = (value as { id: string }).id
      }
    } catch {
      // The row is unreadable; the generic id is all that can be reported.
    }
    if (this.warnedBadRows.has(id)) return
    this.warnedBadRows.add(id)
    console.warn(`helios: ignored an invalid run row ${id}: ${error instanceof Error ? error.message : String(error)}`)
  }

  private interruptRun(run: RunSnapshot): void {
    const wasQueued = run.status === 'queued'
    run.status = 'paused'
    run.error = wasQueued
      ? 'DSH restarted while this run was queued; resume it to start.'
      : 'DSH restarted while this run was active; resume when ready.'
    run.updatedAt = new Date().toISOString()
    const execution = run.stages[run.currentStage]?.history.at(-1)
    if (execution?.status === 'running') {
      execution.status = 'failed'
      execution.error = 'Interrupted by DSH restart.'
      execution.endedAt = run.updatedAt
    }
  }

  private ownerIsRunning(owner: string | null | undefined, heartbeatAt: string | null | undefined): boolean {
    if (owner === this.ownerId) return true
    return ownerIsAlive(owner, heartbeatAt)
  }

  private recoverGlobal(): void {
    if (this.recovered || !this.database) return
    const rows = this.database
      .prepare(`SELECT snapshot, write_version, owner, heartbeat_at FROM runs WHERE status IN ('running', 'queued') AND (profile IS NULL OR profile = ?)`)
      .all(this.profile) as Array<{ snapshot: string; owner: string | null; heartbeat_at: string | null }>
    for (const row of rows) {
      // Another live DSH process owns this run: never touch it from here.
      if (this.ownerIsRunning(row.owner, row.heartbeat_at)) continue
      const run = this.parseRow(row)
      if (!run) continue
      this.interruptRun(run)
      try {
        this.upsert(run, null)
      } catch (error) {
        console.warn('helios: could not recover an interrupted run: %o', error)
      }
    }
    // Only mark recovery complete after every row was attempted; a bad row is
    // skipped above instead of aborting the remaining rows.
    this.recovered = true
  }

  private upsert(
    run: RunSnapshot,
    owner: string | null,
    profile: string | null = this.profile,
    serialized = JSON.stringify(run),
    expectedVersion = this.versions.get(run) ?? 0,
  ): void {
    const database = this.ensureOpen()
    const currentOutput = run.stages[run.currentStage]?.history.findLast(execution => execution.output)?.output
    const nextVersion = expectedVersion + 1
    database.exec('BEGIN IMMEDIATE')
    const heartbeatAt = owner ? new Date().toISOString() : null
    try {
      const result = database.prepare(`
        INSERT INTO runs (id, session_id, task, status, current_stage, workflow_id, mode, workspace, delivery_state, created_at, updated_at, snapshot, error, summary, attention_kind, owner, heartbeat_at, profile, write_version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          session_id = excluded.session_id,
          task = excluded.task,
          status = excluded.status,
          current_stage = excluded.current_stage,
          workflow_id = excluded.workflow_id,
          mode = excluded.mode,
          workspace = excluded.workspace,
          delivery_state = excluded.delivery_state,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at,
          snapshot = excluded.snapshot,
          error = excluded.error,
          summary = excluded.summary,
          attention_kind = excluded.attention_kind,
          owner = excluded.owner,
          heartbeat_at = excluded.heartbeat_at,
          profile = COALESCE(runs.profile, excluded.profile),
          write_version = excluded.write_version
        WHERE runs.write_version = excluded.write_version - 1
      `).run(
        run.id,
        run.sessionId,
        run.task,
        run.status,
        run.currentStage,
        run.workflowId,
        run.mode,
        run.preflight?.workspace ?? '',
        run.deliveryState ?? null,
        run.createdAt,
        run.updatedAt,
        serialized,
        run.error ?? null,
        currentOutput?.summary ?? null,
        attentionKindOf(run) ?? null,
        owner,
        heartbeatAt,
        profile,
        nextVersion,
      )
      if (!result.changes) throw new RunConflictError(run.id)
      database.prepare('DELETE FROM run_repositories WHERE run_id = ?').run(run.id)
      const insertRepository = database.prepare('INSERT INTO run_repositories (run_id, source_path) VALUES (?, ?)')
      for (const target of run.repositoryTargets) insertRepository.run(run.id, target.sourcePath)
      database.exec('COMMIT')
      this.versions.set(run, nextVersion)
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  private touch(sessionId: string): void {
    const runs = this.sessions.get(sessionId)
    if (!runs) return
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, runs)
  }

  async ensureLoaded(agent: Agent): Promise<void> {
    const sessionId = String(agent.session.id)
    if (this.sessions.has(sessionId)) {
      this.touch(sessionId)
      return
    }
    const database = this.ensureOpen()
    const runs = new Map<string, RunSnapshot>()
    interface StoredRun {
      updatedAt: string
      owner: string | null
      heartbeatAt: string | null
      version: number
    }
    const stored = new Map<string, StoredRun>()
    for (const row of database.prepare('SELECT snapshot, write_version, owner, heartbeat_at FROM runs WHERE session_id = ?').all(sessionId) as Array<{ snapshot: string; write_version: number; owner: string | null; heartbeat_at: string | null }>) {
      const run = this.parseRow(row)
      if (!run) continue
      runs.set(run.id, run)
      stored.set(run.id, { updatedAt: run.updatedAt, owner: row.owner, heartbeatAt: row.heartbeat_at, version: row.write_version })
    }
    const rowById = database.prepare('SELECT snapshot, write_version, owner, heartbeat_at, updated_at, session_id FROM runs WHERE id = ?')
    const imported = new Set<string>()
    for (const event of agent.session.snapshotEvents()) {
      const data = runRecordOf(event) as { version?: unknown; id?: unknown; updatedAt?: unknown; sessionId?: unknown } | undefined
      if (!data || typeof data !== 'object') continue
      if (data.version !== 1 || typeof data.id !== 'string' || typeof data.updatedAt !== 'string') continue
      // Fork seeds copy the parent log. A record that belongs to another
      // session is read-only history: importing it would let a fork overwrite
      // or pause the parent run in the shared database.
      if (data.sessionId !== sessionId) continue
      const row = rowById.get(data.id) as { snapshot: string; write_version: number; owner: string | null; heartbeat_at: string | null; updated_at: string; session_id: string } | undefined
      if (row && row.session_id !== sessionId) continue
      if (row && this.parseRow(row)?.deletedAt) continue
      const previous = stored.get(data.id)
      const previousUpdatedAt = row?.updated_at ?? previous?.updatedAt
      // Cheap freshness check first: a full schema parse of every historical
      // record dominates session open on long-lived sessions.
      if (previousUpdatedAt && Date.parse(data.updatedAt) <= Date.parse(previousUpdatedAt)) continue
      const parsed = runSnapshotSchema.safeParse(data)
      if (!parsed.success) {
        // Session records are a best-effort replay source: a record written by
        // another plugin version must never block the session or the SQLite copy.
        const issue = parsed.error.issues[0]
        console.warn(`helios: ignored an invalid run record at ${issue?.path.join('.') || 'root'}: ${issue?.message ?? 'unknown error'}`)
        continue
      }
      if (parsed.data.deletedAt) continue
      runs.set(parsed.data.id, parsed.data)
      const version = row?.write_version ?? previous?.version ?? 0
      this.versions.set(parsed.data, version)
      stored.set(parsed.data.id, {
        updatedAt: parsed.data.updatedAt,
        owner: row?.owner ?? previous?.owner ?? null,
        heartbeatAt: row?.heartbeat_at ?? previous?.heartbeatAt ?? null,
        version,
      })
      imported.add(parsed.data.id)
    }
    this.sessions.set(sessionId, runs)
    while (this.sessions.size > maxLoadedSessions) {
      const oldest = this.sessions.keys().next().value
      if (oldest === undefined || oldest === sessionId) break
      this.sessions.delete(oldest)
    }
    for (const [id, run] of runs) {
      const record = stored.get(id)
      // Never touch a run that a live process still owns, including this one:
      // reloading an evicted session must not pause its own active work.
      if (imported.has(id)) {
        if (record && this.ownerIsRunning(record.owner, record.heartbeatAt)) continue
        this.upsert(run, null, null)
      }
      if (run.status !== 'running' && run.status !== 'queued') continue
      if (record && this.ownerIsRunning(record.owner, record.heartbeatAt)) continue
      this.interruptRun(run)
      this.upsert(run, null, null)
    }
  }

  private refreshSession(sessionId: string): void {
    const runs = this.sessions.get(sessionId)
    if (!runs || !this.database) return
    const rows = this.database.prepare('SELECT id, write_version FROM runs WHERE session_id = ? AND (profile IS NULL OR profile = ?)').all(sessionId, this.profile) as Array<{ id: string; write_version: number }>
    const changed = rows.filter(row => {
      const cached = runs.get(row.id)
      return !cached || row.write_version > (this.versions.get(cached) ?? 0)
    })
    if (!changed.length) return
    const load = this.database.prepare('SELECT snapshot, write_version FROM runs WHERE id = ?')
    for (const row of changed) {
      const fresh = this.parseRow(load.get(row.id))
      if (fresh) runs.set(row.id, fresh)
    }
  }

  get(sessionId: string, runId: string): RunSnapshot | undefined {
    this.touch(sessionId)
    const runs = this.sessions.get(sessionId)
    const cached = runs?.get(runId)
    const row = this.database?.prepare('SELECT snapshot, write_version FROM runs WHERE id = ? AND session_id = ? AND (profile IS NULL OR profile = ?)').get(runId, sessionId, this.profile)
    const fresh = this.parseRow(row)
    if (fresh && (!cached || (this.versions.get(fresh) ?? 0) > (this.versions.get(cached) ?? 0))) {
      runs?.set(runId, fresh)
      return fresh.deletedAt ? undefined : fresh
    }
    return cached?.deletedAt ? undefined : cached ?? (fresh?.deletedAt ? undefined : fresh)
  }

  latest(sessionId: string): RunSnapshot | undefined {
    return this.list(sessionId)[0]
  }

  list(sessionId: string): RunSnapshot[] {
    this.refreshSession(sessionId)
    this.touch(sessionId)
    return [...(this.sessions.get(sessionId)?.values() ?? [])]
      .filter(run => !run.deletedAt)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  }

  private whereClause(query: RunQuery): { where: string; parameters: string[] } {
    // Runs written before the profile column are global: keeping them visible
    // avoids hiding every historical run after an upgrade.
    const conditions: string[] = [notDeletedCondition, '(runs.profile IS NULL OR runs.profile = ?)']
    const parameters: string[] = [this.profile]
    if (query.status) {
      conditions.push('runs.status = ?')
      parameters.push(query.status)
    }
    if (query.workspace) {
      conditions.push('runs.workspace = ?')
      parameters.push(query.workspace)
    }
    if (query.repository) {
      conditions.push('EXISTS (SELECT 1 FROM run_repositories WHERE run_repositories.run_id = runs.id AND run_repositories.source_path = ?)')
      parameters.push(query.repository)
    }
    if (query.mode) {
      conditions.push('runs.mode = ?')
      parameters.push(query.mode)
    }
    const requirementId = query.requirementId?.trim()
    if (requirementId) {
      conditions.push(`${requirementIdExpression} = ?`)
      parameters.push(requirementId)
    }
    const iterationId = query.iterationId?.trim()
    if (iterationId) {
      conditions.push(`${iterationIdExpression} = ?`)
      parameters.push(iterationId)
    }
    const search = query.search?.trim()
    if (search) {
      conditions.push(`(instr(lower(runs.task), lower(?)) > 0 OR instr(lower(COALESCE(runs.summary, '')), lower(?)) > 0 OR instr(lower(COALESCE(${requirementIdExpression}, '')), lower(?)) > 0 OR instr(lower(COALESCE(${iterationIdExpression}, '')), lower(?)) > 0)`)
      parameters.push(search, search, search, search)
    }
    if (query.attention) conditions.push(attentionCondition)
    return { where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', parameters }
  }

  listAll(query: RunQuery = {}): RunSnapshot[] {
    const { where, parameters } = this.whereClause(query)
    const rows = this.ensureOpen().prepare(`SELECT runs.snapshot, runs.write_version FROM runs ${where} ORDER BY runs.updated_at DESC LIMIT 500`).all(...parameters)
    const runs: RunSnapshot[] = []
    for (const row of rows) {
      const run = this.parseRow(row)
      if (run) runs.push(run)
    }
    return runs
  }

  listAllItems(query: RunQuery = {}): RunCenterItem[] {
    const { where, parameters } = this.whereClause(query)
    const rows = this.ensureOpen().prepare(`
      SELECT runs.id, runs.session_id, runs.task, runs.status, runs.current_stage, runs.workflow_id, runs.mode,
        runs.workspace, runs.delivery_state, runs.created_at, runs.updated_at, runs.error, runs.summary, runs.attention_kind,
        (SELECT GROUP_CONCAT(source_path, char(31)) FROM run_repositories WHERE run_repositories.run_id = runs.id) AS repository_paths,
        ${requirementIdExpression} AS requirement_id, ${iterationIdExpression} AS iteration_id,
        (CASE WHEN json_valid(runs.snapshot) THEN json_extract(runs.snapshot, '$.identity.platform') END) AS platform
      FROM runs ${where} ORDER BY runs.updated_at DESC LIMIT 500
    `).all(...parameters) as unknown as RunCenterRow[]
    return rows.map(row => ({
      id: row.id,
      sessionId: row.session_id,
      task: row.task,
      status: row.status as RunStatus,
      currentStage: row.current_stage,
      workflowId: row.workflow_id,
      mode: row.mode as DeliveryMode,
      workspace: row.workspace,
      repositories: row.repository_paths ? row.repository_paths.split('\x1f') : [],
      requirementId: row.requirement_id ?? undefined,
      iterationId: row.iteration_id ?? undefined,
      platform: row.platform ?? undefined,
      deliveryState: (row.delivery_state ?? undefined) as RunCenterItem['deliveryState'],
      attentionKind: (row.attention_kind ?? undefined) as RunCenterItem['attentionKind'],
      summary: row.summary ?? undefined,
      error: row.error ?? undefined,
      updatedAt: row.updated_at,
      createdAt: row.created_at,
    }))
  }

  getGlobal(runId: string): RunSnapshot | undefined {
    const row = this.ensureOpen().prepare(`SELECT snapshot, write_version FROM runs WHERE id = ? AND (profile IS NULL OR profile = ?) AND json_valid(snapshot) AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot, '$.deletedAt') END) IS NULL`).get(runId, this.profile)
    return row ? this.parseRow(row) : undefined
  }

  attentionCount(): number {
    const row = this.ensureOpen().prepare(`SELECT COUNT(*) AS count FROM runs WHERE ${attentionCondition} AND ${notDeletedCondition} AND (runs.profile IS NULL OR runs.profile = ?)`).get(this.profile) as { count: number }
    return row.count
  }

  save(agent: Agent, run: RunSnapshot, checkpoint?: 'journal'): void {
    // A late save from an async stage must not reopen a closed database or
    // continue driving Git after the plugin was unloaded.
    if (this.disposed) return
    run.updatedAt = new Date().toISOString()
    // The run is a plain JSON snapshot; parsing it directly avoids a second
    // deep clone, and the serialized form is reused by the SQLite upsert.
    const snapshot = runSnapshotSchema.parse(run.deletedAt ? tombstoneOf(run) : run)
    const expectedVersion = this.versions.get(run) ?? 0
    this.upsert(snapshot, this.ownerId, this.profile, JSON.stringify(snapshot), expectedVersion)
    this.versions.set(run, expectedVersion + 1)
    this.sessions.get(String(agent.session.id))?.set(run.id, run.deletedAt ? snapshot : run)
    this.touch(String(agent.session.id))
    if (checkpoint === 'journal') return
    // SQLite is the source of truth; the session record only feeds card replay.
    // Intermediate progress saves are limited to one per second, while terminal
    // and human-action states always publish immediately.
    const previous = this.lastRecord.get(run.id)
    const significant = !previous
      || previous.status !== run.status
      || previous.stage !== run.currentStage
      || ['waiting_approval', 'paused', 'completed', 'failed', 'cancelled'].includes(run.status)
      || Date.now() - previous.at >= 1000
    if (!significant) return
    if (!appendRecord) {
      // Without the Host's own dsh-session copy the record cannot be written
      // (the bundled copy fails on the Session's private brand). SQLite still
      // holds the run; only the in-conversation card is unavailable.
      if (!recordWarningShown) {
        recordWarningShown = true
        console.warn('helios: could not resolve the Host session module; the run card will not replay (runs remain available in the run center).')
      }
    } else {
      try {
        // `appendPluginRecord` is DSH's experimental plugin-record API. SQLite is
        // the source of truth, so a session-format change may cost the replayed
        // card but must never fail the run itself. The record is a compact card
        // projection; appending the full snapshot here would grow the session
        // log with every repository and stage transition.
        appendRecord(agent.session, RUN_RECORD, cardRecordOf(snapshot))
      } catch (error) {
        console.warn('helios: could not append the session run record:', error)
      }
    }
    this.lastRecord.set(run.id, { at: Date.now(), status: run.status, stage: run.currentStage })
  }
}
