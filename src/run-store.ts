import type { Agent } from '@deepseek-ai/dsh-agent'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { runSnapshotSchema, userRoleSchema, type DeliveryMode, type IntegrationStatus, type RunSnapshot, type RunStatus, type UserRole } from './domain.js'
import { attentionKindOf, type RunCenterItem } from './format.js'
import { appendEvidence, captureTransitions, evidencePage, evidenceSchema, prepareEvidence, type SealedExecutions } from './run-evidence.js'
import { cardRecordOf, tombstoneOf } from './run-projection.js'
import { parseRequirementIdentity } from './identity.js'
import { stageKindOf } from './stage-kind.js'
import { assessRisk } from './risk.js'
import { pilotReport } from './pilot-report.js'
import { assertDeletionImpact, cohort, cohortSchema, deletionImpact, rememberRetry } from './cohort-store.js'
import type { CohortQuery } from './cohort.js'
import { effort, effortSchema } from './effort-store.js'
import type { EffortQuery } from './effort.js'
import { dueReviews, quality, qualitySchema } from './quality-store.js'
import type { QualityQuery } from './quality.js'
import type { PilotQuery } from './pilot.js'
import { reconcileInterruptedIntegration } from './integration.js'
import { integrationBusy } from './integration-rules.js'
import {
  INTEGRATION_SESSION_UNAVAILABLE_ERROR,
  integrationJobStates,
  integrationQueueKey,
  type IntegrationJob,
  type IntegrationJobState,
} from './integration-jobs.js'
import type { StageKind } from './stage-kind.js'
export { cardRecordOf } from './run-projection.js'

function validStageKind(value: unknown): StageKind | undefined {
  return value === 'requirements' || value === 'design' || value === 'development' || value === 'review' || value === 'testing' ? value : undefined
}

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

const integrationStatusExpression = `json_extract(CASE WHEN json_valid(snapshot) THEN snapshot END, '$.integration.status')`
// Use the decision persisted in the same write, not a second delivery policy in SQL.
const attentionCondition = 'runs.attention_kind IS NOT NULL'
// Git operations continue after the workflow itself reaches `completed`.
const ownedWork = `(status IN ('running', 'queued') OR
  (status = 'completed' AND delivery_state = 'pending' AND ${integrationStatusExpression} IN ('rebasing', 'merging', 'fixing')))`
// A corrupt snapshot must never make a query throw; CASE evaluates json_extract
// only for rows whose snapshot is valid JSON. Invalid rows are skipped by
// parseRow with a warning.
const notDeletedCondition = `(json_valid(runs.snapshot) AND (CASE WHEN json_valid(runs.snapshot) THEN json_extract(runs.snapshot, '$.deletedAt') END) IS NULL)`
const snapshotRequirementIdExpression = `(CASE WHEN json_valid(runs.snapshot) THEN json_extract(runs.snapshot, '$.identity.requirementId') END)`
const snapshotIterationIdExpression = `(CASE WHEN json_valid(runs.snapshot) THEN json_extract(runs.snapshot, '$.identity.iterationId') END)`
const snapshotPlatformExpression = `(CASE WHEN json_valid(runs.snapshot) THEN json_extract(runs.snapshot, '$.identity.platform') END)`
// Runs created before a title format was understood (or before identity was
// recorded at all) have no snapshot.identity. Derive it from the frozen task
// text so the run-center identity filters also find those historical runs.
// helios_run_identity is registered in ensureOpen and returns parsed JSON.
const requirementIdExpression = `COALESCE(${snapshotRequirementIdExpression}, json_extract(helios_run_identity(runs.task), '$.requirementId'))`
const iterationIdExpression = `COALESCE(${snapshotIterationIdExpression}, json_extract(helios_run_identity(runs.task), '$.iterationId'))`
const platformExpression = `COALESCE(${snapshotPlatformExpression}, json_extract(helios_run_identity(runs.task), '$.platform'))`
const maxLoadedSessions = 64
const heartbeatIntervalMs = 30_000

const staleHeartbeatMs = 120_000

export class RunConflictError extends Error {
  constructor(runId: string) {
    super(`Run ${runId} changed in another Helios process. Reload it before retrying the action.`)
    this.name = 'RunConflictError'
  }
}

/**
 * Owners retired by a closed RunStore in this process.
 *
 * A plugin reload creates a new store with a new owner id while the old pid
 * stays alive; heartbeat freshness alone would then make the new instance treat
 * every old queued run as owned and skip recovery forever.
 */
const retiredOwners = new Set<string>()
const maxRetiredOwners = 256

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
  title: string | null
  status: string
  current_stage: string
  current_stage_kind?: string | null
  workflow_id: string
  mode: string
  workspace: string
  delivery_state: string | null
  created_at: string
  updated_at: string
  error: string | null
  summary: string | null
  attention_kind: string | null
  attention_since: string | null
  risk_level: RunCenterItem['riskLevel'] | null
  integration_status: RunCenterItem['integrationStatus'] | null
  repository_paths: string | null
  requirement_id: string | null
  iteration_id: string | null
  platform: string | null
  write_version: number
}

interface IntegrationJobRow {
  id: string
  run_id: string
  session_id: string
  queue_key: string
  source_path: string
  target_ref: string
  state: string
  error: string | null
  created_at: string
  updated_at: string
  queued_at: string | null
  lease_owner: string | null
  lease_token: string | null
  heartbeat_at: string | null
  queue_ref: string | null
  candidate_head: string | null
  candidate_base: string | null
  row_id?: number
}

function parseIntegrationJob(row: IntegrationJobRow): IntegrationJob {
  if (!integrationJobStates.includes(row.state as IntegrationJobState)) {
    throw new Error(`Invalid persisted integration job state: ${row.state}`)
  }
  return {
    id: row.id,
    runId: row.run_id,
    sessionId: row.session_id,
    queueKey: row.queue_key,
    sourcePath: row.source_path,
    targetRef: row.target_ref,
    state: row.state as IntegrationJobState,
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.queued_at ? { queuedAt: row.queued_at } : {}),
    ...(row.lease_owner ? { leaseOwner: row.lease_owner } : {}),
    ...(row.lease_token ? { leaseToken: row.lease_token } : {}),
    ...(row.heartbeat_at ? { heartbeatAt: row.heartbeat_at } : {}),
    ...(row.queue_ref ? { queueRef: row.queue_ref } : {}),
    ...(row.candidate_head ? { candidateHead: row.candidate_head } : {}),
    ...(row.candidate_base ? { candidateBase: row.candidate_base } : {}),
  }
}

export class RunStore {
  private readonly sessions = new Map<string, Map<string, RunSnapshot>>()
  private readonly ownerId = `${process.pid}-${randomUUID().slice(0, 8)}`
  private readonly warnedBadRows = new Set<string>()
  private readonly versions = new WeakMap<RunSnapshot, number>()
  private readonly sealed = new WeakMap<RunSnapshot, SealedExecutions>()
  private readonly executionLeases = new WeakMap<RunSnapshot, string>()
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
    database.function('helios_run_identity', { deterministic: true }, (task: unknown): string | null => {
      if (typeof task !== 'string') return null
      const identity = parseRequirementIdentity(task)
      return identity ? JSON.stringify(identity) : null
    })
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
        attention_since TEXT,
        owner TEXT,
        heartbeat_at TEXT,
        profile TEXT,
        write_version INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS runs_session_idx ON runs(session_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS runs_status_idx ON runs(status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS runs_workspace_idx ON runs(workspace, updated_at DESC);
      CREATE INDEX IF NOT EXISTS runs_attention_idx ON runs(delivery_state, updated_at DESC);
      ${evidenceSchema}
      ${effortSchema}
      ${qualitySchema}
      ${cohortSchema}
      CREATE TABLE IF NOT EXISTS git_repository_locks (
        repository_key TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        token TEXT NOT NULL,
        owner_pid INTEGER NOT NULL,
        acquired_at TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS run_execution_leases (
        run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        owner TEXT NOT NULL,
        owner_pid INTEGER NOT NULL,
        token TEXT NOT NULL,
        heartbeat_at TEXT NOT NULL,
        profile TEXT
      );
      CREATE INDEX IF NOT EXISTS run_execution_leases_profile_idx ON run_execution_leases(profile);
      CREATE TABLE IF NOT EXISTS integration_jobs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        queue_key TEXT NOT NULL,
        source_path TEXT NOT NULL,
        target_ref TEXT NOT NULL,
        state TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        queued_at TEXT,
        lease_owner TEXT,
        lease_token TEXT,
        heartbeat_at TEXT,
        queue_ref TEXT,
        candidate_head TEXT,
        candidate_base TEXT
      );
      CREATE INDEX IF NOT EXISTS integration_jobs_queue_idx
        ON integration_jobs(queue_key, state, created_at);
      CREATE INDEX IF NOT EXISTS integration_jobs_run_idx
        ON integration_jobs(run_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS bootstrap_leases (
        run_id TEXT NOT NULL,
        source_path TEXT NOT NULL,
        workspace TEXT NOT NULL,
        owner TEXT NOT NULL,
        owner_pid INTEGER NOT NULL,
        token TEXT NOT NULL,
        heartbeat_at TEXT NOT NULL,
        profile TEXT,
        PRIMARY KEY (run_id, source_path)
      );
      CREATE INDEX IF NOT EXISTS bootstrap_leases_workspace_idx
        ON bootstrap_leases(workspace, profile);
      CREATE TABLE IF NOT EXISTS run_repositories (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        source_path TEXT NOT NULL,
        PRIMARY KEY (run_id, source_path)
      );
      CREATE INDEX IF NOT EXISTS run_repositories_path_idx ON run_repositories(source_path, run_id);
      CREATE TABLE IF NOT EXISTS session_start_options (
        session_id TEXT PRIMARY KEY,
        role TEXT CHECK (role IS NULL OR role IN ('frontend', 'backend', 'fullstack')),
        base_branch TEXT,
        updated_at TEXT NOT NULL
      );
    `)
    const columns = new Set((database.prepare('PRAGMA table_info(runs)').all() as Array<{ name: string }>).map(column => column.name))
    for (const column of ['error', 'summary', 'attention_kind', 'attention_since', 'owner', 'heartbeat_at', 'profile']) {
      if (!columns.has(column)) database.exec(`ALTER TABLE runs ADD COLUMN ${column} TEXT`)
    }
    if (!columns.has('write_version')) database.exec('ALTER TABLE runs ADD COLUMN write_version INTEGER NOT NULL DEFAULT 0')
    const jobColumns = new Set((database.prepare('PRAGMA table_info(integration_jobs)').all() as Array<{ name: string }>).map(column => column.name))
    for (const column of ['lease_owner', 'lease_token', 'heartbeat_at', 'queue_ref', 'candidate_head', 'candidate_base', 'queued_at']) {
      if (!jobColumns.has(column)) database.exec(`ALTER TABLE integration_jobs ADD COLUMN ${column} TEXT`)
    }
    database.exec('UPDATE integration_jobs SET queued_at = created_at WHERE queued_at IS NULL')
    const bootstrapForeignKeys = database.prepare('PRAGMA foreign_key_list(bootstrap_leases)').all()
    if (bootstrapForeignKeys.length) {
      // Early builds tied transient bootstrap leases to runs(id); a unit-test
      // fixture that mocks run persistence must still be able to acquire one.
      // Rebuild the lease table without that obsolete foreign key.
      database.exec(`
        BEGIN IMMEDIATE;
        ALTER TABLE bootstrap_leases RENAME TO bootstrap_leases_legacy_fk;
        CREATE TABLE bootstrap_leases (
          run_id TEXT NOT NULL,
          source_path TEXT NOT NULL,
          workspace TEXT NOT NULL,
          owner TEXT NOT NULL,
          owner_pid INTEGER NOT NULL,
          token TEXT NOT NULL,
          heartbeat_at TEXT NOT NULL,
          profile TEXT,
          PRIMARY KEY (run_id, source_path)
        );
        INSERT INTO bootstrap_leases(run_id, source_path, workspace, owner, owner_pid, token, heartbeat_at, profile)
          SELECT run_id, source_path, workspace, owner, owner_pid, token, heartbeat_at, profile
          FROM bootstrap_leases_legacy_fk;
        DROP TABLE bootstrap_leases_legacy_fk;
        CREATE INDEX IF NOT EXISTS bootstrap_leases_workspace_idx
          ON bootstrap_leases(workspace, profile);
        COMMIT;
      `)
    }
    database.exec('CREATE INDEX IF NOT EXISTS runs_profile_idx ON runs(profile, updated_at DESC)')
    this.database = database
    this.recoverIntegrationJobs(database)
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
        ?.prepare(`UPDATE runs SET heartbeat_at = ? WHERE owner = ? AND ${ownedWork}`)
        .run(new Date().toISOString(), this.ownerId)
      this.database
        ?.prepare('UPDATE run_execution_leases SET heartbeat_at = ? WHERE owner = ?')
        .run(new Date().toISOString(), this.ownerId)
      this.database
        ?.prepare('UPDATE integration_jobs SET heartbeat_at = ? WHERE lease_owner = ?')
        .run(new Date().toISOString(), this.ownerId)
      this.database
        ?.prepare('UPDATE bootstrap_leases SET heartbeat_at = ? WHERE owner = ?')
        .run(new Date().toISOString(), this.ownerId)
    } catch {
      // A locked or closed database only delays the next heartbeat.
    }
  }

  close(): void {
    if (this.disposed) return
    if (this.database) {
      const rows = this.database.prepare('SELECT repository_key, owner_pid FROM git_repository_locks').all() as Array<{ repository_key: string; owner_pid: number }>
      for (const row of rows) {
        if (!defaultPidProbe(row.owner_pid)) this.database.prepare('DELETE FROM git_repository_locks WHERE repository_key = ?').run(row.repository_key)
      }
      const liveLocks = this.database.prepare('SELECT COUNT(*) AS count FROM git_repository_locks').get() as { count: number }
      if (liveLocks.count) throw new Error('Cannot close the Helios run store while a repository write is still active.')
      const leases = this.database.prepare('SELECT run_id, owner FROM run_execution_leases').all() as Array<{ run_id: string; owner: string }>
      for (const lease of leases) {
        if (!ownerIsAlive(lease.owner, undefined)) this.database.prepare('DELETE FROM run_execution_leases WHERE run_id = ?').run(lease.run_id)
      }
      const activeLeases = this.database.prepare('SELECT run_id FROM run_execution_leases WHERE owner = ?').all(this.ownerId) as Array<{ run_id: string }>
      if (activeLeases.length) throw new Error(`Cannot close the Helios run store while a stage execution is still active: ${activeLeases.map(row => row.run_id).join(', ')}`)
      const bootstrapLeases = this.database.prepare('SELECT run_id, source_path, owner, heartbeat_at FROM bootstrap_leases').all() as Array<{ run_id: string; source_path: string; owner: string; heartbeat_at: string }>
      for (const lease of bootstrapLeases) {
        if (!ownerIsAlive(lease.owner, lease.heartbeat_at)) {
          this.database.prepare('DELETE FROM bootstrap_leases WHERE run_id = ? AND source_path = ?').run(lease.run_id, lease.source_path)
        }
      }
      const activeBootstrap = this.database.prepare('SELECT COUNT(*) AS count FROM bootstrap_leases WHERE owner = ?').get(this.ownerId) as { count: number }
      if (Number(activeBootstrap.count)) throw new Error('Cannot close the Helios run store while a Worktree bootstrap is still active.')
    }
    // Pause instead of leaving queued rows behind: the next store instance in
    // this process retires this owner id and can recover them, and an explicit
    // resume is safer than silently starting model work after a reload.
    this.pauseOwnedQueued()
    this.disposed = true
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = undefined
    this.database?.close()
    this.database = undefined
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
      if (!run.identity) {
        const identity = parseRequirementIdentity(run.task)
        if (identity) run.identity = { ...identity, baselineCandidates: [], warnings: [] }
      }
      this.versions.set(run, typeof value.write_version === 'number' ? value.write_version : 0)
      run.writeVersion = typeof value.write_version === 'number' ? value.write_version : 0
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
    if (reconcileInterruptedIntegration(run, false)) {
      run.updatedAt = run.integration!.endedAt!
      return
    }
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

  private ownerIsRunning(owner: string | null | undefined, heartbeatAt: string | null | undefined, protectWrites = false): boolean {
    if (owner === this.ownerId) return true
    // Workflow recovery may pause stale work. A stalled Git writer, however,
    // must not be reclaimed while its process can still write to the checkout.
    return ownerIsAlive(owner, protectWrites ? undefined : heartbeatAt)
  }

  acquireRepositoryLocks(runId: string, repositoryKeys: readonly string[]): { token: string; keys: string[] } {
    const keys = [...new Set(repositoryKeys)].sort()
    const token = randomUUID()
    const database = this.ensureOpen()
    database.exec('BEGIN IMMEDIATE')
    try {
      for (const key of keys) {
        const existing = database.prepare('SELECT owner_pid FROM git_repository_locks WHERE repository_key = ?').get(key) as { owner_pid: number } | undefined
        if (existing && defaultPidProbe(existing.owner_pid)) {
          throw new Error(`REPOSITORY_BUSY: another Helios delivery is writing this repository: ${key}`)
        }
        if (existing) database.prepare('DELETE FROM git_repository_locks WHERE repository_key = ?').run(key)
        database.prepare('INSERT INTO git_repository_locks(repository_key,run_id,token,owner_pid,acquired_at) VALUES(?,?,?,?,?)')
          .run(key, runId, token, process.pid, new Date().toISOString())
      }
      database.exec('COMMIT')
      return { token, keys }
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /** Reclaim only owners that cannot write anymore. A live but stalled PID is
   * deliberately retained: a heartbeat is not proof that its child is quiet. */
  private reclaimDeadExecutionLeases(database: DatabaseSync): void {
    const rows = database.prepare('SELECT run_id, owner FROM run_execution_leases').all() as Array<{ run_id: string; owner: string }>
    for (const row of rows) {
      if (!ownerIsAlive(row.owner, undefined)) database.prepare('DELETE FROM run_execution_leases WHERE run_id = ?').run(row.run_id)
    }
  }

  /** Atomically reserve one Profile-wide execution slot for this exact run. */
  tryAcquireExecutionLease(run: RunSnapshot, limit: number, workspaceLimit = 0, workspace?: string): string | undefined {
    const database = this.ensureOpen()
    const token = randomUUID()
    database.exec('BEGIN IMMEDIATE')
    try {
      this.reclaimDeadExecutionLeases(database)
      if (database.prepare('SELECT 1 FROM run_execution_leases WHERE run_id = ?').get(run.id)) {
        database.exec('COMMIT')
        return undefined
      }
      const leaseCount = Number((database.prepare('SELECT COUNT(*) AS count FROM run_execution_leases WHERE (profile IS NULL OR profile = ?)').get(this.profile) as { count: number }).count)
      const legacy = database.prepare(`SELECT owner FROM runs WHERE status = 'running' AND id <> ?
        AND (profile IS NULL OR profile = ?)
        AND NOT EXISTS (SELECT 1 FROM run_execution_leases WHERE run_execution_leases.run_id = runs.id)`)
        .all(run.id, this.profile) as Array<{ owner: string | null }>
      const legacyActive = legacy.filter(row => ownerIsAlive(row.owner, undefined)).length
      if (leaseCount + legacyActive >= Math.max(1, Math.floor(limit))) {
        database.exec('COMMIT')
        return undefined
      }
      if (workspaceLimit > 0 && workspace) {
        const workspaceLeases = Number((database.prepare(`
          SELECT COUNT(*) AS count FROM run_execution_leases
          JOIN runs ON runs.id = run_execution_leases.run_id
          WHERE (run_execution_leases.profile IS NULL OR run_execution_leases.profile = ?)
            AND runs.workspace = ?
        `).get(this.profile, workspace) as { count: number }).count)
        const workspaceLegacy = database.prepare(`
          SELECT owner FROM runs WHERE status = 'running' AND id <> ? AND workspace = ?
            AND (profile IS NULL OR profile = ?)
            AND NOT EXISTS (SELECT 1 FROM run_execution_leases WHERE run_execution_leases.run_id = runs.id)
        `).all(run.id, workspace, this.profile) as Array<{ owner: string | null }>
        const workspaceActive = workspaceLegacy.filter(row => ownerIsAlive(row.owner, undefined)).length
        if (workspaceLeases + workspaceActive >= Math.floor(workspaceLimit)) {
          database.exec('COMMIT')
          return undefined
        }
      }
      database.prepare('INSERT INTO run_execution_leases(run_id,owner,owner_pid,token,heartbeat_at,profile) VALUES(?,?,?,?,?,?)')
        .run(run.id, this.ownerId, process.pid, token, new Date().toISOString(), this.profile)
      database.exec('COMMIT')
      this.executionLeases.set(run, token)
      return token
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /** A paused run is resumable only after its previous execution is quiescent. */
  assertExecutionLeaseInactive(runId: string): void {
    const database = this.ensureOpen()
    database.exec('BEGIN IMMEDIATE')
    try {
      this.reclaimDeadExecutionLeases(database)
      if (database.prepare('SELECT 1 FROM run_execution_leases WHERE run_id = ?').get(runId)) {
        throw new Error(`EXECUTION_STOPPING: the previous stage is still stopping for run ${runId}; wait for its child agent to be disposed before resuming.`)
      }
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  releaseExecutionLease(run: RunSnapshot): void {
    const token = this.executionLeases.get(run)
    if (!token) return
    const database = this.ensureOpen()
    database.prepare('DELETE FROM run_execution_leases WHERE run_id = ? AND token = ?').run(run.id, token)
    this.executionLeases.delete(run)
  }

  /**
   * Bound concurrent Worktree bootstraps per workspace. This lease covers only
   * the short preparation command, never model or stage work.
   */
  tryAcquireBootstrapLease(runId: string, sourcePath: string, workspace: string, limit: number): string | undefined {
    const database = this.ensureOpen()
    const token = randomUUID()
    database.exec('BEGIN IMMEDIATE')
    try {
      const leases = database.prepare('SELECT run_id, source_path, owner, heartbeat_at FROM bootstrap_leases').all() as Array<{ run_id: string; source_path: string; owner: string; heartbeat_at: string }>
      for (const lease of leases) {
        if (!ownerIsAlive(lease.owner, lease.heartbeat_at)) {
          database.prepare('DELETE FROM bootstrap_leases WHERE run_id = ? AND source_path = ?').run(lease.run_id, lease.source_path)
        }
      }
      if (database.prepare('SELECT 1 FROM bootstrap_leases WHERE run_id = ? AND source_path = ?').get(runId, sourcePath)) {
        database.exec('COMMIT')
        return undefined
      }
      const active = Number((database.prepare(`
        SELECT COUNT(*) AS count FROM bootstrap_leases
        WHERE workspace = ? AND (profile IS NULL OR profile = ?)
      `).get(workspace, this.profile) as { count: number }).count)
      if (active >= Math.max(1, Math.floor(limit))) {
        database.exec('COMMIT')
        return undefined
      }
      database.prepare(`
        INSERT INTO bootstrap_leases(run_id, source_path, workspace, owner, owner_pid, token, heartbeat_at, profile)
        VALUES(?,?,?,?,?,?,?,?)
      `).run(runId, sourcePath, workspace, this.ownerId, process.pid, token, new Date().toISOString(), this.profile)
      database.exec('COMMIT')
      return token
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  releaseBootstrapLease(runId: string, sourcePath: string, token: string): void {
    this.ensureOpen().prepare(`
      DELETE FROM bootstrap_leases WHERE run_id = ? AND source_path = ? AND owner = ? AND token = ?
    `).run(runId, sourcePath, this.ownerId, token)
  }

  releaseRepositoryLocks(lock: { token: string; keys: readonly string[] }): void {
    const database = this.ensureOpen()
    database.exec('BEGIN IMMEDIATE')
    try {
      const remove = database.prepare('DELETE FROM git_repository_locks WHERE repository_key = ? AND token = ?')
      for (const key of lock.keys) remove.run(key, lock.token)
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Reuse the run's unfinished merge request or persist a new one. The job is
   * only the durable intent; Git writes continue to use the run's isolated
   * delivery worktree and the normal short final apply transaction.
   */
  ensureIntegrationJob(run: RunSnapshot, target: { sourcePath: string; targetRef: string }): IntegrationJob {
    const database = this.ensureOpen()
    const now = new Date().toISOString()
    const queueKey = integrationQueueKey(target.sourcePath, target.targetRef)
    database.exec('BEGIN IMMEDIATE')
    try {
      const row = database.prepare(`
        SELECT * FROM integration_jobs
        WHERE run_id = ? AND state NOT IN ('applied', 'cancelled')
        ORDER BY created_at DESC, rowid DESC LIMIT 1
      `).get(run.id) as IntegrationJobRow | undefined
      if (row) {
        // A leased job belongs to a live worker. Returning it unchanged lets
        // the caller observe the conflict instead of stealing the queue.
        if (row.lease_owner || row.state === 'processing') {
          database.exec('COMMIT')
          return parseIntegrationJob(row)
        }
        database.prepare(`
          UPDATE integration_jobs
          SET session_id = ?, queue_key = ?, source_path = ?, target_ref = ?,
              state = 'queued', error = NULL, lease_owner = NULL, lease_token = NULL,
              heartbeat_at = NULL, updated_at = ?, queued_at = ?
          WHERE id = ?
        `).run(run.sessionId, queueKey, target.sourcePath, target.targetRef, now, now, row.id)
        database.exec('COMMIT')
        return parseIntegrationJob({
          ...row,
          session_id: run.sessionId,
          queue_key: queueKey,
          source_path: target.sourcePath,
          target_ref: target.targetRef,
          state: 'queued',
          error: null,
          updated_at: now,
          queued_at: now,
          lease_owner: null,
          lease_token: null,
          heartbeat_at: null,
        })
      }
      const job: IntegrationJob = {
        id: randomUUID(),
        runId: run.id,
        sessionId: run.sessionId,
        queueKey,
        sourcePath: target.sourcePath,
        targetRef: target.targetRef,
        state: 'queued',
        createdAt: now,
        updatedAt: now,
        queuedAt: now,
      }
      database.prepare(`
        INSERT INTO integration_jobs
          (id, run_id, session_id, queue_key, source_path, target_ref, state, error, created_at, updated_at, queued_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(job.id, job.runId, job.sessionId, job.queueKey, job.sourcePath, job.targetRef, job.state, null, job.createdAt, job.updatedAt, now)
      database.exec('COMMIT')
      return job
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  updateIntegrationJob(id: string, state: IntegrationJobState, error?: string): IntegrationJob | undefined {
    if (!integrationJobStates.includes(state)) throw new Error(`Invalid integration job state: ${String(state)}`)
    const database = this.ensureOpen()
    const now = new Date().toISOString()
    database.prepare(`
      UPDATE integration_jobs
      SET state = ?, error = ?, updated_at = ?,
          queued_at = CASE WHEN ? = 'queued' THEN ? ELSE queued_at END
      WHERE id = ?
    `).run(state, error ? error.slice(0, 4000) : null, now, state, now, id)
    const row = database.prepare('SELECT * FROM integration_jobs WHERE id = ?').get(id) as IntegrationJobRow | undefined
    return row ? parseIntegrationJob(row) : undefined
  }

  latestIntegrationJob(runId: string): IntegrationJob | undefined {
    const row = this.ensureOpen().prepare(`
      SELECT * FROM integration_jobs WHERE run_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1
    `).get(runId) as IntegrationJobRow | undefined
    return row ? parseIntegrationJob(row) : undefined
  }

  listIntegrationJobs(queueKey?: string): IntegrationJob[] {
    const database = this.ensureOpen()
    const rows = (queueKey
      ? database.prepare('SELECT * FROM integration_jobs WHERE queue_key = ? ORDER BY COALESCE(queued_at, created_at), rowid').all(queueKey)
      : database.prepare('SELECT * FROM integration_jobs ORDER BY COALESCE(queued_at, created_at), rowid').all()) as unknown as IntegrationJobRow[]
    return rows.map(parseIntegrationJob)
  }

  /**
   * Claim a specific queued job for its target-branch queue. The SQLite
   * transaction makes the one-processing-job-per-queue rule atomic across
   * Hosts; model work happens only after the transaction commits.
   */
  claimIntegrationJob(id: string): IntegrationJob | undefined {
    const database = this.ensureOpen()
    database.exec('BEGIN IMMEDIATE')
    try {
      this.recoverIntegrationJobs(database)
      const claimed = this.claimIntegrationJobRow(database, id)
      database.exec('COMMIT')
      return claimed
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  /** Claim the oldest runnable job whose target-branch queue is idle. */
  claimNextIntegrationJob(): IntegrationJob | undefined {
    const database = this.ensureOpen()
    database.exec('BEGIN IMMEDIATE')
    try {
      this.recoverIntegrationJobs(database)
      const rows = database.prepare(`
        SELECT *, rowid AS row_id FROM integration_jobs
        WHERE state IN ('queued', 'integrated') AND lease_owner IS NULL
        ORDER BY COALESCE(queued_at, created_at), rowid
      `).all() as unknown as IntegrationJobRow[]
      let claimed: IntegrationJob | undefined
      for (const row of rows) {
        claimed = this.claimIntegrationJobRow(database, row.id)
        if (claimed) break
      }
      database.exec('COMMIT')
      return claimed
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  }

  private claimIntegrationJobRow(database: DatabaseSync, id: string): IntegrationJob | undefined {
    const row = database.prepare('SELECT *, rowid AS row_id FROM integration_jobs WHERE id = ?').get(id) as IntegrationJobRow | undefined
    if (!row || (row.state !== 'queued' && row.state !== 'integrated') || row.lease_owner) return undefined
    const busy = database.prepare(`
      SELECT 1 FROM integration_jobs
      WHERE queue_key = ? AND id <> ? AND (lease_owner IS NOT NULL OR state = 'integrated')
      LIMIT 1
    `).get(row.queue_key, id)
    if (busy) return undefined
    if (row.state === 'queued') {
      const queuedAt = row.queued_at ?? row.created_at
      const older = database.prepare(`
        SELECT 1 FROM integration_jobs
        WHERE queue_key = ? AND id <> ? AND state = 'queued' AND lease_owner IS NULL
          AND (
            COALESCE(queued_at, created_at) < ?
            OR (COALESCE(queued_at, created_at) = ? AND rowid < ?)
          )
        LIMIT 1
      `).get(row.queue_key, id, queuedAt, queuedAt, row.row_id ?? 0)
      if (older) return undefined
    }
    const now = new Date().toISOString()
    const token = randomUUID()
    database.prepare(`
      UPDATE integration_jobs
      SET state = 'processing', lease_owner = ?, lease_token = ?, heartbeat_at = ?,
          error = NULL, updated_at = ?
      WHERE id = ? AND state IN ('queued', 'integrated') AND lease_owner IS NULL
    `).run(this.ownerId, token, now, now, id)
    const claimed = database.prepare('SELECT * FROM integration_jobs WHERE id = ?').get(id) as unknown as IntegrationJobRow
    return parseIntegrationJob(claimed)
  }

  refreshIntegrationJobLease(id: string, token: string): boolean {
    const result = this.ensureOpen().prepare(`
      UPDATE integration_jobs SET heartbeat_at = ? WHERE id = ? AND lease_owner = ? AND lease_token = ?
    `).run(new Date().toISOString(), id, this.ownerId, token)
    return Number(result.changes) > 0
  }

  /** Settle a claimed job and release its target-branch queue lease. */
  releaseIntegrationJob(
    id: string,
    token: string,
    state: Exclude<IntegrationJobState, 'processing'>,
    error?: string,
    candidate?: { queueRef: string; head: string; base: string },
  ): IntegrationJob | undefined {
    if (!integrationJobStates.includes(state)) throw new Error(`Invalid integration job state: ${String(state)}`)
    const database = this.ensureOpen()
    const now = new Date().toISOString()
    database.prepare(`
      UPDATE integration_jobs
      SET state = ?, error = ?, lease_owner = NULL, lease_token = NULL, heartbeat_at = NULL,
          queue_ref = COALESCE(?, queue_ref), candidate_head = COALESCE(?, candidate_head),
          candidate_base = COALESCE(?, candidate_base), updated_at = ?,
          queued_at = CASE WHEN ? = 'queued' THEN ? ELSE queued_at END
      WHERE id = ? AND lease_owner = ? AND lease_token = ?
    `).run(
      state,
      error ? error.slice(0, 4000) : null,
      candidate?.queueRef ?? null,
      candidate?.head ?? null,
      candidate?.base ?? null,
      now,
      state,
      now,
      id,
      this.ownerId,
      token,
    )
    const row = database.prepare('SELECT * FROM integration_jobs WHERE id = ?').get(id) as IntegrationJobRow | undefined
    return row ? parseIntegrationJob(row) : undefined
  }

  /** A completed revalidation makes the original merge request runnable again. */
  requeueRevalidationJobs(runId: string): number {
    const result = this.ensureOpen().prepare(`
      UPDATE integration_jobs
      SET state = 'queued', error = NULL, updated_at = ?, queued_at = ?
      WHERE run_id = ? AND state = 'needs_revalidation' AND lease_owner IS NULL
    `).run(new Date().toISOString(), new Date().toISOString(), runId)
    return Number(result.changes)
  }

  /** Defer a queue head whose session Agent is not loaded on this Host. */
  deferSessionUnavailableJob(id: string): IntegrationJob | undefined {
    const database = this.ensureOpen()
    database.prepare(`
      UPDATE integration_jobs
      SET state = 'blocked', error = ?, updated_at = ?
      WHERE id = ? AND state IN ('queued', 'integrated') AND lease_owner IS NULL
    `).run(INTEGRATION_SESSION_UNAVAILABLE_ERROR, new Date().toISOString(), id)
    const row = database.prepare('SELECT * FROM integration_jobs WHERE id = ?').get(id) as IntegrationJobRow | undefined
    return row ? parseIntegrationJob(row) : undefined
  }

  /** Once its session is loaded again, the deferred request rejoins the tail. */
  requeueSessionDeferredJob(id: string): IntegrationJob | undefined {
    const now = new Date().toISOString()
    const database = this.ensureOpen()
    database.prepare(`
      UPDATE integration_jobs
      SET state = 'queued', error = NULL, updated_at = ?, queued_at = ?
      WHERE id = ? AND state = 'blocked' AND error = ? AND lease_owner IS NULL
    `).run(now, now, id, INTEGRATION_SESSION_UNAVAILABLE_ERROR)
    const row = database.prepare('SELECT * FROM integration_jobs WHERE id = ?').get(id) as IntegrationJobRow | undefined
    return row ? parseIntegrationJob(row) : undefined
  }

  /** A read from a second Host is not evidence of a restart. */
  foreignIntegrationActive(run: RunSnapshot): boolean {
    if (!integrationBusy(run.integration?.status)) return false
    const row = this.ensureOpen().prepare(`SELECT owner, heartbeat_at FROM runs WHERE id = ? AND ${ownedWork}`).get(run.id) as { owner: string | null; heartbeat_at: string | null } | undefined
    return !!row && row.owner !== this.ownerId && this.ownerIsRunning(row.owner, row.heartbeat_at, true)
  }

  /**
   * A Host restart or dead worker must release its target-branch lease. Live
   * other Hosts keep ownership; their leased jobs are never reset here.
   */
  private recoverIntegrationJobs(database: DatabaseSync): void {
    const rows = database.prepare(`
      SELECT id, lease_owner, heartbeat_at FROM integration_jobs
      WHERE lease_owner IS NOT NULL OR state = 'processing'
    `).all() as Array<{ id: string; lease_owner: string | null; heartbeat_at: string | null }>
    for (const row of rows) {
      if (row.lease_owner && ownerIsAlive(row.lease_owner, row.heartbeat_at)) continue
      database.prepare(`
        UPDATE integration_jobs
        SET state = 'queued', error = ?, lease_owner = NULL, lease_token = NULL,
            heartbeat_at = NULL, updated_at = ?
        WHERE id = ?
      `).run('Interrupted integration job was requeued.', new Date().toISOString(), row.id)
    }
  }

  private recoverGlobal(): void {
    if (this.recovered || !this.database) return
    const rows = this.database
      .prepare(`SELECT snapshot, write_version, owner, heartbeat_at, ${integrationStatusExpression} AS integration_status FROM runs WHERE ${ownedWork} AND (profile IS NULL OR profile = ?)`)
      .all(this.profile) as Array<{ snapshot: string; owner: string | null; heartbeat_at: string | null; integration_status: IntegrationStatus | null }>
    for (const row of rows) {
      // Another live DSH process owns this run: never touch it from here.
      if (this.ownerIsRunning(row.owner, row.heartbeat_at, integrationBusy(row.integration_status ?? undefined))) continue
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
    working?: RunSnapshot,
    deletion?: { deletionToken: string },
  ): number {
    const database = this.ensureOpen()
    const serialized = JSON.stringify(run)
    const expectedVersion = this.versions.get(working ?? run) ?? 0
    const currentOutput = run.stages[run.currentStage]?.history.findLast(execution => execution.output)?.output
    const nextVersion = expectedVersion + 1
    const evidence = prepareEvidence(run, working && this.sealed.get(working))
    const attention = run.deletedAt ? null : attentionKindOf(run) ?? null
    database.exec('BEGIN IMMEDIATE')
    const heartbeatAt = owner ? new Date().toISOString() : null
    try {
      if (deletion) assertDeletionImpact(database, this.profile, run.id, deletion.deletionToken)
      const lease = database.prepare('SELECT token FROM run_execution_leases WHERE run_id = ?').get(run.id) as { token: string } | undefined
      const leaseToken = this.executionLeases.get(working ?? run)
      // Human pause/cancel may cross Hosts, but a stale worker must not write a
      // terminal or running state after another Host acquired a new lease.
      if (lease && lease.token !== leaseToken && run.status !== 'paused' && run.status !== 'cancelled') throw new RunConflictError(run.id)
      if (!lease && leaseToken) throw new RunConflictError(run.id)
      captureTransitions(database, run, nextVersion, evidence)
      const result = database.prepare(`
        INSERT INTO runs (id, session_id, task, status, current_stage, workflow_id, mode, workspace, delivery_state, created_at, updated_at, snapshot, error, summary, attention_kind, attention_since, owner, heartbeat_at, profile, write_version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          attention_since = CASE WHEN runs.attention_kind = excluded.attention_kind
            AND runs.current_stage = excluded.current_stage AND runs.status = excluded.status
            AND json_extract(runs.snapshot, '$.baselineBlock.id', '$.isolationBlockId')
              IS json_extract(excluded.snapshot, '$.baselineBlock.id', '$.isolationBlockId')
            AND json_extract(runs.snapshot, '$.stages."' || runs.current_stage || '".visits')
              IS json_extract(excluded.snapshot, '$.stages."' || excluded.current_stage || '".visits')
            THEN runs.attention_since ELSE excluded.attention_since END,
          owner = excluded.owner,
          heartbeat_at = excluded.heartbeat_at,
          profile = COALESCE(runs.profile, excluded.profile),
          write_version = excluded.write_version
        WHERE runs.write_version = excluded.write_version - 1 AND runs.session_id = excluded.session_id
          AND (runs.profile IS NULL OR runs.profile = excluded.profile)
          AND ${notDeletedCondition}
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
        attention,
        attention ? run.updatedAt : null,
        owner,
        heartbeatAt,
        this.profile,
        nextVersion,
      )
      if (!result.changes) throw new RunConflictError(run.id)
      appendEvidence(database, run.id, evidence)
      if (!run.deletedAt) rememberRetry(database, this.profile, run.id)
      if (run.deletedAt) {
        database.prepare('DELETE FROM run_effort WHERE run_id=?').run(run.id)
        database.prepare('DELETE FROM run_quality WHERE run_id=?').run(run.id)
      }
      database.prepare('DELETE FROM run_repositories WHERE run_id = ?').run(run.id)
      const insertRepository = database.prepare('INSERT INTO run_repositories (run_id, source_path) VALUES (?, ?)')
      for (const target of run.repositoryTargets) insertRepository.run(run.id, target.sourcePath)
      database.exec('COMMIT')
      this.versions.set(run, nextVersion)
      if (working) {
        this.versions.set(working, nextVersion)
        if (evidence) this.sealed.set(working, evidence.sealed)
        else this.sealed.delete(working)
      }
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
    return nextVersion
  }

  private touch(sessionId: string): void {
    const runs = this.sessions.get(sessionId)
    if (!runs) return
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, runs)
  }

  /** Start inputs remembered for one session (role and confirmed base branch). */
  sessionStartOptions(sessionId: string): { role?: UserRole; baseBranch?: string } {
    const row = this.ensureOpen()
      .prepare('SELECT role, base_branch FROM session_start_options WHERE session_id = ?')
      .get(sessionId) as { role?: unknown; base_branch?: unknown } | undefined
    const role = userRoleSchema.safeParse(row?.role)
    return {
      ...(role.success ? { role: role.data } : {}),
      ...(typeof row?.base_branch === 'string' && row.base_branch.trim() ? { baseBranch: row.base_branch } : {}),
    }
  }

  /** Merge start options for one session; `null` clears a field while `undefined` leaves it unchanged. */
  setSessionStartOptions(sessionId: string, patch: { role?: UserRole | null; baseBranch?: string | null }): void {
    const current = this.sessionStartOptions(sessionId)
    const role = patch.role === undefined ? current.role : (patch.role ?? undefined)
    const baseBranch = patch.baseBranch === undefined ? current.baseBranch : (patch.baseBranch?.trim() || undefined)
    if (!role && !baseBranch) {
      this.ensureOpen().prepare('DELETE FROM session_start_options WHERE session_id = ?').run(sessionId)
      return
    }
    this.ensureOpen().prepare(`
      INSERT INTO session_start_options (session_id, role, base_branch, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET role = excluded.role, base_branch = excluded.base_branch, updated_at = excluded.updated_at
    `).run(sessionId, role ?? null, baseBranch ?? null, new Date().toISOString())
  }

  async ensureLoaded(agent: Agent): Promise<void> {
    const sessionId = String(agent.session.id)
    if (this.sessions.has(sessionId)) {
      this.touch(sessionId)
      return
    }
    const database = this.ensureOpen()
    const runs = new Map<string, RunSnapshot>()
    // Session records are clipped display projections, never a recovery source
    // for host execution, human decisions or delivery authorization.
    const rows = database.prepare(`SELECT snapshot, write_version, owner, heartbeat_at FROM runs
      WHERE session_id = ? AND (profile IS NULL OR profile = ?)`).all(sessionId, this.profile) as Array<{ owner: string | null; heartbeat_at: string | null }>
    for (const row of rows) {
      const run = this.parseRow(row)
      if (!run) continue
      if ((run.status === 'running' || run.status === 'queued' || integrationBusy(run.integration?.status)) && !this.ownerIsRunning(row.owner, row.heartbeat_at)) {
        this.interruptRun(run)
        try {
          this.upsert(run, null)
        } catch (error) {
          console.warn('helios: could not recover a run during session load:', error)
          continue
        }
      }
      runs.set(run.id, run)
    }
    this.sessions.set(sessionId, runs)
    while (this.sessions.size > maxLoadedSessions) {
      const oldest = this.sessions.keys().next().value
      if (oldest === undefined || oldest === sessionId) break
      this.sessions.delete(oldest)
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
        runs.workspace, runs.delivery_state, runs.created_at, runs.updated_at, runs.write_version, runs.error, runs.summary,
        runs.attention_kind, runs.attention_since, json_extract(runs.snapshot, '$.risk.level') AS risk_level,
        json_extract(CASE WHEN json_valid(runs.snapshot) THEN runs.snapshot END, '$.identity.title') AS title,
        ${integrationStatusExpression} AS integration_status,
        json_extract(runs.snapshot, '$.workflow.stages."' || runs.current_stage || '".kind') AS current_stage_kind,
        (SELECT GROUP_CONCAT(source_path, char(31)) FROM run_repositories WHERE run_repositories.run_id = runs.id) AS repository_paths,
        ${requirementIdExpression} AS requirement_id, ${iterationIdExpression} AS iteration_id,
        ${platformExpression} AS platform
      FROM runs ${where} ORDER BY (runs.attention_kind IS NOT NULL) DESC,
        CASE WHEN runs.attention_kind IS NOT NULL THEN risk_level END DESC,
        CASE WHEN runs.attention_kind IS NOT NULL THEN COALESCE(runs.attention_since, runs.updated_at) END ASC, runs.updated_at DESC LIMIT 500
    `).all(...parameters) as unknown as RunCenterRow[]
    return rows.map(row => ({
      id: row.id,
      sessionId: row.session_id,
      task: row.task,
      ...(row.title?.trim() ? { title: row.title } : {}),
      status: row.status as RunStatus,
      currentStage: row.current_stage,
      currentStageKind: stageKindOf(row.current_stage, undefined, validStageKind(row.current_stage_kind)) ?? null,
      workflowId: row.workflow_id,
      mode: row.mode as DeliveryMode,
      workspace: row.workspace,
      repositories: row.repository_paths ? row.repository_paths.split('\x1f') : [],
      requirementId: row.requirement_id ?? undefined,
      iterationId: row.iteration_id ?? undefined,
      platform: row.platform ?? undefined,
      writeVersion: row.write_version,
      deliveryState: (row.delivery_state ?? undefined) as RunCenterItem['deliveryState'],
      attentionKind: (row.attention_kind ?? undefined) as RunCenterItem['attentionKind'],
      attentionSince: row.attention_since ?? undefined,
      riskLevel: row.risk_level ?? undefined,
      integrationStatus: row.integration_status ?? undefined,
      summary: row.summary ?? undefined,
      error: row.error ?? undefined,
      updatedAt: row.updated_at,
      createdAt: row.created_at,
    }))
  }

  runCenterPage(query: RunQuery = {}) {
    const runs = this.listAllItems(query)
    const { where, parameters } = this.whereClause(query)
    const database = this.ensureOpen()
    const total = Number((database.prepare(`SELECT COUNT(*) AS count FROM runs ${where}`).get(...parameters) as { count: number }).count)
    const workspaces = database.prepare(`SELECT DISTINCT workspace FROM runs
      WHERE (profile IS NULL OR profile = ?) AND ${notDeletedCondition} AND workspace <> '' ORDER BY workspace`).all(this.profile)
      .map(row => String((row as { workspace: string }).workspace))
    const repositories = database.prepare(`SELECT DISTINCT run_repositories.source_path FROM run_repositories
      JOIN runs ON runs.id = run_repositories.run_id
      WHERE (runs.profile IS NULL OR runs.profile = ?) AND ${notDeletedCondition} ORDER BY run_repositories.source_path`).all(this.profile)
      .map(row => String((row as { source_path: string }).source_path))
    return { runs, total, truncated: total > runs.length, workspaces, repositories }
  }

  evidence(runId: string, before?: number) {
    return evidencePage(this.ensureOpen(), this.profile, runId, before)
  }

  pilot(query: PilotQuery) {
    return pilotReport(this.ensureOpen(), this.profile, query)
  }

  cohort(query: CohortQuery) {
    return cohort(this.ensureOpen(), this.profile, query)
  }

  deletionImpact(runId: string) {
    return deletionImpact(this.ensureOpen(), this.profile, runId)
  }

  checkDeletion(runId: string, token: string | undefined) {
    return assertDeletionImpact(this.ensureOpen(), this.profile, runId, token)
  }

  effort(query: EffortQuery) {
    return effort(this.ensureOpen(), this.profile, query)
  }

  quality(query: QualityQuery) {
    return quality(this.ensureOpen(), this.profile, query)
  }

  dueReviews(after?: string) {
    return dueReviews(this.ensureOpen(), this.profile, after)
  }

  getGlobal(runId: string): RunSnapshot | undefined {
    const row = this.ensureOpen().prepare(`SELECT snapshot, write_version FROM runs WHERE id = ? AND (profile IS NULL OR profile = ?) AND json_valid(snapshot) AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot, '$.deletedAt') END) IS NULL`).get(runId, this.profile)
    if (!row) return undefined
    const run = this.parseRow(row)
    if (!run) throw new Error(`Unreadable run snapshot: ${runId}`)
    return run
  }

  attentionCount(): number {
    const row = this.ensureOpen().prepare(`SELECT COUNT(*) AS count FROM runs WHERE ${attentionCondition} AND ${notDeletedCondition} AND (runs.profile IS NULL OR runs.profile = ?)`).get(this.profile) as { count: number }
    return row.count
  }

  save(agent: Agent, run: RunSnapshot, checkpoint?: 'journal' | { deletionToken: string }): void {
    // A late save from an async stage must not reopen a closed database or
    // continue driving Git after the plugin was unloaded.
    if (this.disposed) return
    if (String(agent.session.id) !== run.sessionId) throw new Error('Cannot save a run from another session.')
    run.updatedAt = new Date().toISOString()
    if (!run.deletedAt) run.risk = assessRisk(run)
    // The run is a plain JSON snapshot; parsing it directly avoids a second
    // deep clone, and the serialized form is reused by the SQLite upsert.
    let snapshot: RunSnapshot
    try {
      if (this.foreignIntegrationActive(run)) throw new RunConflictError(run.id)
      snapshot = runSnapshotSchema.parse(run.deletedAt ? tombstoneOf(run) : run)
      // Read projections are short-lived, not stored state.
      delete snapshot.deliveryToken
      delete snapshot.writeVersion
      const writeVersion = this.upsert(snapshot, this.ownerId, run, checkpoint === 'journal' ? undefined : checkpoint)
      snapshot.writeVersion = writeVersion
      run.writeVersion = writeVersion
    } catch (error) {
      // Never serve a mutated working object whose evidence transaction rolled back.
      const cache = this.sessions.get(String(agent.session.id))
      if (cache?.get(run.id) === run) cache.delete(run.id)
      throw error
    }
    this.sessions.get(String(agent.session.id))?.set(run.id, run.deletedAt ? snapshot : run)
    this.touch(String(agent.session.id))
    if (checkpoint === 'journal') return
  }
}
