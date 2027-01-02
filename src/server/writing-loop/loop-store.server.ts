/**
 * DuckDB store for Writing Loop jobs and history.
 *
 * One database per data root (`novel_loops.duckdb`), keyed by the resolved
 * path. A single DuckDB instance and connection is opened per path, cached for
 * the life of the process, and shared by every reader and writer. Whole
 * transactions are serialized per path through `withTx`, so reads never block
 * on a long-running loop run and the connection is never opened per request.
 *
 * Prose and agent-facing artifacts live as files under `.work/`; this database
 * stores only jobs, schedules, attempts, rounds, spawns, events, findings, and
 * draft-version metadata. State transitions are conditional updates to prevent
 * double-claims by the scheduler, the UI retry path, and resume racing the cron
 * callback.
 *
 * Tables are intentionally workspace-scoped; workspaces are linked outside the
 * data root, so there is no per-workspace DB file here.
 */
import { DuckDBInstance, type DuckDBConnection, type DuckDBValue } from '@duckdb/node-api'
import { join, resolve } from 'node:path'
import { DATA_ROOT } from '../env.server'
import { notifyLoop } from './loop-events.server'

export type LoopStatus =
  | 'scheduled'
  | 'queued'
  | 'running'
  | 'needs_input'
  | 'ready'
  | 'failed'
  | 'cancelled'
  | 'accepted'
  | 'rejected'
  | 'missed'

export type ScheduleKind = 'now' | 'once' | 'cron'
export type ArtifactType = 'chapter' | 'outline' | 'premise' | 'world' | 'nonfiction'

export interface LoopJobInput {
  id: string
  workspaceId: string
  artifactPath: string
  artifactType: ArtifactType
  brief: string
  fixed?: string
  open?: string
  targetReader?: string
  roundCap: number
  scheduleKind: ScheduleKind
  cronExpr?: string | null
  timezone: string
  nextRunAt?: string | null
  sourceHash: string
  draftRoot: string
  baseSnapshotPath?: string | null
  configJson?: string
  modelRefs?: Record<string, string>
}

export interface LoopJob {
  id: string
  workspaceId: string
  artifactPath: string
  artifactType: ArtifactType
  status: LoopStatus
  brief: string
  fixed: string
  open: string
  targetReader: string
  roundCap: number
  scheduleKind: ScheduleKind
  cronExpr: string | null
  timezone: string
  nextRunAt: string | null
  sourceHash: string
  draftRoot: string
  baseSnapshotPath?: string | null
  configJson: string | null
  modelRefs: Record<string, string>
  stopReason: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  finishedAt: string | null
  attemptCount: number
}

export interface LoopEvent {
  seq: number
  at: string
  type: string
  payload: Record<string, unknown>
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS loop_jobs (
  id VARCHAR PRIMARY KEY,
  workspace_id VARCHAR NOT NULL,
  artifact_path VARCHAR NOT NULL,
  artifact_type VARCHAR NOT NULL,
  status VARCHAR NOT NULL,
  brief VARCHAR NOT NULL,
  fixed VARCHAR NOT NULL,
  open VARCHAR NOT NULL,
  target_reader VARCHAR NOT NULL,
  round_cap INTEGER NOT NULL,
  schedule_kind VARCHAR NOT NULL,
  cron_expr VARCHAR,
  timezone VARCHAR NOT NULL,
  next_run_at TIMESTAMP,
  source_hash VARCHAR NOT NULL,
  draft_root VARCHAR NOT NULL,
  base_snapshot_path VARCHAR,
  config_json VARCHAR,
  model_refs VARCHAR NOT NULL DEFAULT '{}',
  stop_reason VARCHAR,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  updated_at TIMESTAMP NOT NULL DEFAULT now(),
  started_at TIMESTAMP,
  finished_at TIMESTAMP,
  attempt_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_loop_jobs_schedule ON loop_jobs(status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_loop_jobs_workspace ON loop_jobs(workspace_id);
CREATE TABLE IF NOT EXISTS loop_attempts (
  id VARCHAR PRIMARY KEY,
  loop_id VARCHAR NOT NULL,
  attempt_no INTEGER NOT NULL,
  scheduled_for TIMESTAMP,
  started_at TIMESTAMP,
  ended_at TIMESTAMP,
  outcome VARCHAR,
  error VARCHAR
);
CREATE TABLE IF NOT EXISTS loop_rounds (
  id VARCHAR PRIMARY KEY,
  loop_id VARCHAR NOT NULL,
  attempt_no INTEGER NOT NULL,
  round_no INTEGER NOT NULL,
  kind VARCHAR NOT NULL,
  status VARCHAR NOT NULL,
  version_hash VARCHAR,
  snapshot_path VARCHAR,
  reviewers_json VARCHAR,
  stop_reason VARCHAR,
  started_at TIMESTAMP NOT NULL DEFAULT now(),
  ended_at TIMESTAMP
);
CREATE TABLE IF NOT EXISTS loop_spawns (
  id VARCHAR PRIMARY KEY,
  loop_id VARCHAR NOT NULL,
  round_id VARCHAR,
  role VARCHAR NOT NULL,
  model VARCHAR,
  endpoint_id VARCHAR,
  reason VARCHAR,
  status VARCHAR NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  started_at TIMESTAMP,
  ended_at TIMESTAMP,
  error VARCHAR
);
CREATE TABLE IF NOT EXISTS loop_events (
  loop_id VARCHAR NOT NULL,
  seq INTEGER NOT NULL,
  event_at TIMESTAMP NOT NULL DEFAULT now(),
  type VARCHAR NOT NULL,
  payload_json VARCHAR NOT NULL,
  PRIMARY KEY (loop_id, seq)
);
CREATE TABLE IF NOT EXISTS loop_findings (
  id VARCHAR PRIMARY KEY,
  loop_id VARCHAR NOT NULL,
  round_id VARCHAR,
  round_no INTEGER NOT NULL,
  source_role VARCHAR NOT NULL,
  severity VARCHAR NOT NULL,
  quote VARCHAR,
  body VARCHAR NOT NULL,
  consequence VARCHAR,
  options_json VARCHAR,
  status VARCHAR NOT NULL DEFAULT 'open',
  resolved_round INTEGER,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  updated_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS draft_versions (
  id VARCHAR PRIMARY KEY,
  loop_id VARCHAR NOT NULL,
  version_no INTEGER NOT NULL,
  version_hash VARCHAR NOT NULL,
  draft_path VARCHAR NOT NULL,
  source_hash VARCHAR NOT NULL,
  path_hash VARCHAR NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_events_loop ON loop_events(loop_id, seq);
CREATE INDEX IF NOT EXISTS idx_spawn_role ON loop_spawns(loop_id, role);`

const MIGRATIONS: Array<{ version: number; sql: string }> = [
  // Keep each release migration idempotent for databases that have already
  // advanced further via SCHEMA's CREATE IF NOT EXISTS statements.
  { version: 1, sql: '' },
  { version: 2, sql: 'ALTER TABLE loop_jobs ADD COLUMN IF NOT EXISTS base_snapshot_path VARCHAR' },
]

/**
 * Operations executed within a single serialized database transaction.
 * Replaces the old `LoopStore`/`LoopStoreSession`: all callers go through
 * `withTx`, which wraps `BEGIN`/`COMMIT`/`ROLLBACK` around the callback.
 *
 * `notify` registers a loop id for notification after the transaction
 * commits successfully. Notifications never fire on rollback, so subscribers
 * always observe committed state.
 */
export interface LoopTx {
  all<T extends Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>
  run(sql: string, ...params: unknown[]): Promise<void>
  notify(loopId: string): void
}

/**
 * One connection per resolved database path, cached for the life of the
 * process. `DuckDBInstance.fromCache` shares a single managed instance per
 * file; reusing one connection avoids reopening and replaying the schema on
 * every call and avoids the "MarkBlockAsModified called with already freed
 * block id" corruption that independent instances cause under concurrent
 * access.
 */
interface LoopDb {
  instance: DuckDBInstance
  connection: DuckDBConnection
}

const databases = new Map<string, LoopDb>()
const txQueues = new Map<string, Promise<unknown>>()
/**
 * Run a whole transaction atomically on the single shared connection for `path`.
 * A per-path promise queue serializes transactions so the connection's
 * transaction state is never interleaved across callers. Concurrency is safe:
 * callers that overlap are serialized by the queue. Calling `withTx` on the
 * same path from within an in-flight `withTx` callback would deadlock on the
 * queue, so keep multi-statement work within a single callback.
 */
export async function withTx<T>(path: string, fn: (tx: LoopTx) => Promise<T>): Promise<T> {
  const key = resolve(path)
  const previous = txQueues.get(key) ?? Promise.resolve()
  const task = previous.catch(() => undefined).then(async () => {
    // Open (or reuse) the connection inside the queue so two concurrent calls
    // on the same path never initialise the database at the same time.
    const db = await openLoopDb(key)
    const pendingNotifies = new Set<string>()
    await db.connection.run('BEGIN')
    try {
      const tx: LoopTx = {
        all: async <T extends Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> => {
          const reader = params.length
            ? await db.connection.runAndReadAll(sql, params as DuckDBValue[])
            : await db.connection.runAndReadAll(sql)
          return reader.getRowObjects() as unknown as T[]
        },
        run: async (sql: string, ...params: unknown[]): Promise<void> => {
          if (params.length) await db.connection.run(sql, params as DuckDBValue[])
          else await db.connection.run(sql)
        },
        notify: (loopId: string) => { pendingNotifies.add(loopId) },
      }
      const result = await fn(tx)
      await db.connection.run('COMMIT')
      for (const loopId of pendingNotifies) notifyLoop(loopId)
      return result
    } catch (error) {
      try {
        await db.connection.run('ROLLBACK')
      } catch {
        // A failed rollback leaves the connection in an unusable transaction
        // state; discard it so the next call reopens cleanly.
        discardLoopDb(key)
      }
      throw error
    }
  })
  txQueues.set(key, task)
  const release = () => { if (txQueues.get(key) === task) txQueues.delete(key) }
  task.then(release, release)
  return task
}

async function openLoopDb(key: string): Promise<LoopDb> {
  const cached = databases.get(key)
  if (cached) return cached
  // fromCache() uses DuckDB's internal singleton instance cache so that all
  // connections to the same file share a single managed instance. Using
  // DuckDBInstance.create() instead creates independent instances that corrupt
  // each other's block management under concurrent access (crashes with
  // "MarkBlockAsModified called with already freed block id").
  const instance = await DuckDBInstance.fromCache(key)
  const connection = await instance.connect()
  try {
    await connection.run(`PRAGMA threads=1`)
    for (const statement of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) {
      await connection.run(statement)
    }
    let current = 0
    const reader = await connection.runAndReadAll(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
    )
    const versionRows = reader.getRowObjects()
    current = versionRows.length ? (versionRows[0] as { version: number }).version : 0
    for (const mig of MIGRATIONS.filter((m) => m.version > current)) {
      if (mig.sql) await connection.run(mig.sql)
      await connection.run('INSERT INTO schema_version (version) VALUES (?)', [mig.version])
    }
  } catch (error) {
    connection.disconnectSync()
    throw error
  }
  const db: LoopDb = { instance, connection }
  databases.set(key, db)
  return db
}

function discardLoopDb(key: string): void {
  const db = databases.get(key)
  if (db) {
    databases.delete(key)
    try { db.connection.disconnectSync() } catch { /* ignore */ }
  }
}

/**
 * Close and discard every cached connection. Drains the transaction queues
 * first so in-flight transactions commit or roll back before the connection is
 * torn down. Called from server shutdown.
 */
export async function closeLoopDbs(): Promise<void> {
  await Promise.allSettled([...txQueues.values()])
  for (const [key, db] of databases) {
    databases.delete(key)
    try { db.connection.disconnectSync() } catch { /* ignore */ }
    try { db.instance.closeSync() } catch { /* ignore */ }
  }
}

export function loopsDbPath(dataRoot: string = DATA_ROOT): string {
  return join(dataRoot, 'novel_loops.duckdb')
}

/**
 * Open the cached shared connection for `path` and return a `LoopTx` handle.
 * Statements issued through the returned object run directly on the connection
 * without a wrapping transaction and are NOT serialized by `withTx`. Use this
 * only for single-statement reads/writes that do not need multi-statement
 * atomicity, such as tests seeding data. The connection is pooled and never
 * closed here; call `closeLoopDbs()` for shutdown.
 */
export async function openLoopStore(path: string = loopsDbPath()): Promise<LoopTx & { close(): Promise<void> }> {
  const key = resolve(path)
  const db = await openLoopDb(key)
  const connection = db.connection
  return {
    all: async <T extends Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> => {
      const reader = params.length
        ? await connection.runAndReadAll(sql, params as DuckDBValue[])
        : await connection.runAndReadAll(sql)
      return reader.getRowObjects() as unknown as T[]
    },
    run: async (sql: string, ...params: unknown[]): Promise<void> => {
      if (params.length) await connection.run(sql, params as DuckDBValue[])
      else await connection.run(sql)
    },
    close: async () => {
      // Intentionally does not disconnect the shared connection.
    },
  }
}

// ---------------------------------------------------------------------------
// Job CRUD + state transitions
// ---------------------------------------------------------------------------

export async function createLoopJob(tx: LoopTx, job: LoopJobInput & { now?: string }): Promise<void> {
  const now = job.now ?? new Date().toISOString()
  const cols = [
    'id', 'workspace_id', 'artifact_path', 'artifact_type', 'status', 'brief', 'fixed', 'open',
    'target_reader', 'round_cap', 'schedule_kind', 'cron_expr', 'timezone', 'next_run_at',
    'source_hash', 'draft_root', 'base_snapshot_path', 'config_json', 'model_refs', 'created_at', 'updated_at',
  ]
  const values = [
    job.id, job.workspaceId, job.artifactPath, job.artifactType,
    job.scheduleKind === 'now' ? 'queued' : 'scheduled',
    job.brief, job.fixed ?? '', job.open ?? '', job.targetReader ?? '',
    job.roundCap, job.scheduleKind, job.cronExpr ?? null, job.timezone, job.nextRunAt ?? null,
    job.sourceHash, job.draftRoot, job.baseSnapshotPath ?? null, job.configJson ?? null,
    JSON.stringify(job.modelRefs ?? {}), now, now,
  ]
  await tx.run(`INSERT INTO loop_jobs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...values)
}

export async function createLoopJobIfArtifactIdle(tx: LoopTx, job: LoopJobInput): Promise<boolean> {
  const active = await tx.all<{ id: string }>(
    "SELECT id FROM loop_jobs WHERE workspace_id=? AND artifact_path=? AND status IN ('scheduled','queued','running','needs_input','ready') LIMIT 1",
    job.workspaceId,
    job.artifactPath,
  )
  if (active.length > 0) return false
  await createLoopJob(tx, job)
  return true
}

export async function getLoopJob(tx: LoopTx, id: string): Promise<LoopJob | null> {
  const rows = await tx.all<{
  id: string; workspace_id: string; artifact_path: string; artifact_type: string; status: string;
  brief: string; fixed: string; open: string; target_reader: string; round_cap: number;
  schedule_kind: string; cron_expr: string | null; timezone: string; next_run_at: string | null;
  source_hash: string; draft_root: string; base_snapshot_path: string | null; config_json: string | null; model_refs: string;
    stop_reason: string | null; created_at: string; updated_at: string; started_at: string | null;
    finished_at: string | null; attempt_count: number
  }>(`SELECT id, workspace_id, artifact_path, artifact_type, status, brief, fixed, open,
        target_reader, round_cap, schedule_kind, cron_expr, timezone, next_run_at,
        source_hash, draft_root, base_snapshot_path, config_json, model_refs, stop_reason,
        CAST(created_at AS VARCHAR) AS created_at, CAST(updated_at AS VARCHAR) AS updated_at,
        CAST(started_at AS VARCHAR) AS started_at, CAST(finished_at AS VARCHAR) AS finished_at, attempt_count
        FROM loop_jobs WHERE id = ?`, id)
  const row = rows[0]
  if (!row) return null
  return jobRowToModel(row)
}

export async function listLoopJobs(tx: LoopTx, filters: {
  workspaceId?: string
  status?: LoopStatus | 'any'
  artifactPath?: string
}): Promise<LoopJob[]> {
  const where: string[] = []
  const params: unknown[] = []
  if (filters.workspaceId) { where.push(`workspace_id = ?`); params.push(filters.workspaceId) }
  if (filters.status && filters.status !== 'any') { where.push(`status = ?`); params.push(filters.status) }
  if (filters.artifactPath) { where.push(`artifact_path = ?`); params.push(filters.artifactPath) }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const rows = await tx.all<{
    id: string; workspace_id: string; artifact_path: string; artifact_type: string; status: string;
    brief: string; fixed: string; open: string; target_reader: string; round_cap: number;
    schedule_kind: string; cron_expr: string | null; timezone: string; next_run_at: string | null;
    source_hash: string; draft_root: string; base_snapshot_path: string | null; config_json: string | null; model_refs: string;
    stop_reason: string | null; created_at: string; updated_at: string; started_at: string | null;
    finished_at: string | null; attempt_count: number
  }>(`SELECT id, workspace_id, artifact_path, artifact_type, status, brief, fixed, open,
        target_reader, round_cap, schedule_kind, cron_expr, timezone, next_run_at,
        source_hash, draft_root, base_snapshot_path, config_json, model_refs, stop_reason,
        CAST(created_at AS VARCHAR) AS created_at, CAST(updated_at AS VARCHAR) AS updated_at,
        CAST(started_at AS VARCHAR) AS started_at, CAST(finished_at AS VARCHAR) AS finished_at, attempt_count
        FROM loop_jobs ${clause} ORDER BY updated_at DESC`, ...params)
  return rows.map(jobRowToModel)
}

export interface Transition {
  id: string
  from: LoopStatus
  to: LoopStatus
  set?: Record<string, unknown>
  now?: string
}

/**
 * Conditional transition; returns true if the row was updated from `from`.
 * Must be called inside a `withTx` callback so the notify happens after the
 * transaction commits.
 */
export async function transitionJob(tx: LoopTx, t: Transition): Promise<boolean> {
  const fields: string[] = []
  const params: unknown[] = []
  if (t.set) {
    for (const [k, v] of Object.entries(t.set)) {
      fields.push(`${k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)} = ?`)
      params.push(v)
    }
  }
  fields.push(`status = ?`)
  params.push(t.to)
  fields.push(`updated_at = ?`)
  params.push(t.now ?? new Date().toISOString())
  params.push(t.id, t.from)
  const rows = await tx.all<{ id: string }>(
    `UPDATE loop_jobs SET ${fields.join(', ')} WHERE id = ? AND status = ? RETURNING id`,
    ...params,
  )
  if (rows.length > 0) tx.notify(t.id)
  return rows.length > 0
}

export async function transitionOwnedJob(
  tx: LoopTx,
  workspaceId: string,
  t: Transition,
): Promise<boolean> {
  const fields: string[] = []
  const params: unknown[] = []
  if (t.set) {
    for (const [key, value] of Object.entries(t.set)) {
      fields.push(`${key.replace(/[A-Z]/g, (character) => `_${character.toLowerCase()}`)} = ?`)
      params.push(value)
    }
  }
  fields.push('status = ?', 'updated_at = ?')
  params.push(t.to, t.now ?? new Date().toISOString())
  params.push(t.id, workspaceId, t.from)
  const rows = await tx.all<{ id: string }>(
    `UPDATE loop_jobs SET ${fields.join(', ')} WHERE id=? AND workspace_id=? AND status=? RETURNING id`,
    ...params,
  )
  if (rows.length > 0) tx.notify(t.id)
  return rows.length > 0
}

export async function claimDueJob(tx: LoopTx, at: string, workspaceId?: string): Promise<LoopJob | null> {
  const workspaceClause = workspaceId ? ' AND workspace_id = ?' : ''
  const params = workspaceId ? [at, workspaceId] : [at]
  const rows = await tx.all<{ id: string }>(
    `UPDATE loop_jobs SET status = 'queued', updated_at = ? WHERE id = (
      SELECT id FROM loop_jobs WHERE status IN ('scheduled','missed') AND (next_run_at <= ? OR next_run_at IS NULL)${workspaceClause} ORDER BY next_run_at ASC LIMIT 1
    ) AND status IN ('scheduled','missed')${workspaceId ? ' AND workspace_id = ?' : ''} RETURNING id`,
    at, ...params, ...(workspaceId ? [workspaceId] : []),
  )
  if (!rows[0]) return null
  return getLoopJob(tx, rows[0].id)
}

export async function claimJob(tx: LoopTx, id: string, workspaceId: string, at = new Date().toISOString()): Promise<LoopJob | null> {
  const rows = await tx.all<{ id: string }>(
    `UPDATE loop_jobs SET status = 'queued', updated_at = ? WHERE id = ? AND workspace_id = ? AND status IN ('scheduled','missed') AND (next_run_at <= ? OR next_run_at IS NULL) RETURNING id`,
    at, id, workspaceId, at,
  )
  if (rows.length === 0) return null
  return getLoopJob(tx, id)
}

export async function retryLoopJob(tx: LoopTx, id: string, workspaceId: string, expectedStatus: LoopStatus, at: string): Promise<LoopJob | null> {
  const job = await getLoopJob(tx, id)
  if (!job) return null
  const rows = await tx.all<{ id: string }>(
    `UPDATE loop_jobs SET status='queued', finished_at=NULL, stop_reason=NULL, next_run_at=?, updated_at=? WHERE id=? AND workspace_id=? AND status=? RETURNING id`,
    at, at, id, workspaceId, expectedStatus,
  )
  if (rows.length === 0) return null
  return getLoopJob(tx, id)
}

/**
 * Append an event row. Must be called inside a `withTx` callback; the seq is
 * computed, the insert committed, and `notifyLoop` fires after commit. No
 * separate per-loop queue is needed: `withTx` serializes all writes to the
 * path.
 */
export async function appendEvent(tx: LoopTx, loopId: string, type: string, payload: Record<string, unknown> = {}): Promise<number> {
  const seqRow = await tx.all<{ seq: number }>(
    `SELECT coalesce(max(seq), 0) AS seq FROM loop_events WHERE loop_id = ?`,
    loopId,
  )
  const seq = (seqRow[0]?.seq ?? 0) + 1
  await tx.run(
    `INSERT INTO loop_events (loop_id, seq, type, payload_json) VALUES (?, ?, ?, ?)`,
    loopId, seq, type, JSON.stringify(payload),
  )
  // Defer the actual emit until after COMMIT via tx.notify, so subscribers
  // never observe uncommitted state and rolled-back transactions emit nothing.
  tx.notify(loopId)
  return seq
}

export async function readEvents(tx: LoopTx, loopId: string, after = 0): Promise<LoopEvent[]> {
  const rows = await tx.all<{ seq: number; at: string; type: string; payload_json: string }>(
    `SELECT seq, CAST(event_at AS VARCHAR) AS at, type, payload_json FROM loop_events WHERE loop_id = ? AND seq > ? ORDER BY seq ASC`,
    loopId, after,
  )
  return rows.map((r) => ({ seq: r.seq, at: r.at, type: r.type, payload: JSON.parse(r.payload_json) }))
}

export async function recordAttempt(tx: LoopTx, attempt: {
  id: string
  loopId: string
  attemptNo: number
  scheduledFor?: string | null
  startedAt: string
  outcome: string
  error?: string | null
}): Promise<void> {
  await tx.run(
    `INSERT INTO loop_attempts (id, loop_id, attempt_no, scheduled_for, started_at, ended_at, outcome, error)
     VALUES (?,?,?,?,?,?,?,?)`,
    attempt.id, attempt.loopId, attempt.attemptNo, attempt.scheduledFor ?? null, attempt.startedAt,
    new Date().toISOString(), attempt.outcome, attempt.error ?? null,
  )
}

export async function recordSpawn(tx: LoopTx, spawn: {
  id: string
  loopId: string
  roundId?: string | null
  role: string
  model?: string
  endpointId?: string
  reason: string
  status: string
  inputTokens?: number
  outputTokens?: number
  startedAt: string
  endedAt?: string
  error?: string | null
}): Promise<void> {
  await tx.run(
    `INSERT INTO loop_spawns (id, loop_id, round_id, role, model, endpoint_id, reason, status, input_tokens, output_tokens, started_at, ended_at, error)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    spawn.id, spawn.loopId, spawn.roundId ?? null, spawn.role, spawn.model ?? null, spawn.endpointId ?? null,
    spawn.reason, spawn.status, spawn.inputTokens ?? null, spawn.outputTokens ?? null,
    spawn.startedAt, spawn.endedAt ?? null, spawn.error ?? null,
  )
}

export async function recordFinding(tx: LoopTx, finding: {
  id: string
  loopId: string
  roundId?: string | null
  roundNo: number
  sourceRole: string
  severity: string
  quote?: string
  body: string
  consequence?: string
  optionsJson?: string
}): Promise<void> {
  await tx.run(
    `INSERT INTO loop_findings (id, loop_id, round_id, round_no, source_role, severity, quote, body, consequence, options_json, status)
     VALUES (?,?,?,?,?,?,?,?,?,?, 'open')`,
    finding.id, finding.loopId, finding.roundId ?? null, finding.roundNo, finding.sourceRole,
    finding.severity, finding.quote ?? null, finding.body, finding.consequence ?? null, finding.optionsJson ?? null,
  )
}

// ---------------------------------------------------------------------------
// Model mapping
//
function jobRowToModel(row: Record<string, unknown>): LoopJob {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    artifactPath: String(row.artifact_path),
    artifactType: String(row.artifact_type) as ArtifactType,
    status: String(row.status) as LoopStatus,
    brief: String(row.brief),
    fixed: String(row.fixed),
    open: String(row.open),
    targetReader: String(row.target_reader),
    roundCap: Number(row.round_cap),
    scheduleKind: String(row.schedule_kind) as ScheduleKind,
    cronExpr: row.cron_expr == null ? null : String(row.cron_expr),
    timezone: String(row.timezone),
    nextRunAt: row.next_run_at == null ? null : String(row.next_run_at),
    sourceHash: String(row.source_hash),
    draftRoot: String(row.draft_root),
    baseSnapshotPath: row.base_snapshot_path == null ? null : String(row.base_snapshot_path),
    configJson: row.config_json == null ? null : String(row.config_json),
    modelRefs: parseJson(row.model_refs),
    stopReason: row.stop_reason == null ? null : String(row.stop_reason),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    startedAt: row.started_at == null ? null : String(row.started_at),
    finishedAt: row.finished_at == null ? null : String(row.finished_at),
    attemptCount: Number(row.attempt_count),
  }
}

function parseJson(value: unknown): Record<string, string> {
  if (typeof value === 'string') {
    try { return JSON.parse(value) } catch { return {} }
  }
  return value && typeof value === 'object' ? (value as Record<string, string>) : {}
}