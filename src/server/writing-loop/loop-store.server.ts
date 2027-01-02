/**
 * DuckDB store for Writing Loop jobs and history.
 *
 * One database per data root (`novel_loops.duckdb`), keyed by the resolved path
 * so the connection is serialized like `withRagStore`. Prose and agent-facing
 * artifacts live as files under `.work/`; this database stores only jobs,
 * schedules, attempts, rounds, spawns, events, findings, and draft-version
 * metadata. State transitions are conditional updates to prevent double-claims
 * by the scheduler, the UI retry path, and resume racing the cron callback.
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

export interface LoopStore {
  all<T extends Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>
  run(sql: string, ...params: unknown[]): Promise<void>
  close(): Promise<void>
}

export interface LoopStoreSession extends LoopStore {
  getJob(id: string): Promise<LoopJob | null>
  listDueScheduled(): Promise<LoopJob[]>
}

const dbQueues = new Map<string, Promise<unknown>>()
/** Serialize complete store sessions by database path. */
export async function withLoopStoreSession<T>(path: string, operation: (store: LoopStoreSession) => Promise<T>): Promise<T> {
  const key = resolve(path)
  const previous = dbQueues.get(key) ?? Promise.resolve()
  const task = previous.catch(() => undefined).then(async () => {
    const store = await openLoopStoreSession(key)
    try {
      return await operation(store)
    } finally {
      await store.close()
    }
  })
  dbQueues.set(key, task)
  const release = () => {
    if (dbQueues.get(key) === task) dbQueues.delete(key)
  }
  task.then(release, release)
  return task
}

export function loopsDbPath(dataRoot: string = DATA_ROOT): string {
  return join(dataRoot, 'novel_loops.duckdb')
}

export async function openLoopStore(path: string = loopsDbPath()): Promise<LoopStore> {
  // fromCache() uses DuckDB's internal singleton instance cache so that all
  // connections to the same file share a single managed instance. Using
  // DuckDBInstance.create() instead creates independent instances that corrupt
  // each other's block management under concurrent access (crashes with
  // "MarkBlockAsModified called with already freed block id").
  const instance = await DuckDBInstance.fromCache(path)
  const connection: DuckDBConnection = await instance.connect()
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
      connection.disconnectSync()
    },
  }
}

/** Open a loop store with the common typed job queries required by services. */
export async function openLoopStoreSession(path: string = loopsDbPath()): Promise<LoopStoreSession> {
  const store = await openLoopStore(path)

  return {
    ...store,
    async getJob(id) {
      return getLoopJob(store, id)
    },
    async listDueScheduled() {
      const rows = await store.all<{ id: string }>(
        `SELECT id FROM loop_jobs
         WHERE status IN ('scheduled', 'missed') AND next_run_at <= ?
         ORDER BY next_run_at ASC`,
        new Date().toISOString(),
      )
      const jobs: LoopJob[] = []

      for (const row of rows) {
        const job = await getLoopJob(store, row.id)
        if (job) jobs.push(job)
      }

      return jobs
    },
  }
}

const queues = new Map<string, Promise<unknown>>()

export function withLoopStore<T>(databasePath: string, fn: (store: LoopStore) => Promise<T>): Promise<T> {
  const key = databasePath
  const previous = queues.get(key) ?? Promise.resolve()
  const task = previous.catch(() => undefined).then(async () => {
    const store = await openLoopStore(databasePath)
    try { return await fn(store) } finally { await store.close().catch(() => undefined) }
  })
  queues.set(key, task)
  const release = () => { if (queues.get(key) === task) queues.delete(key) }
  task.then(release, release)
  return task
}

// ---------------------------------------------------------------------------
// Job CRUD + state transitions
// ---------------------------------------------------------------------------

export async function createLoopJob(store: LoopStore, job: LoopJobInput & { now?: string }): Promise<void> {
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
  await store.run(`INSERT INTO loop_jobs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...values)
}

export async function createLoopJobIfArtifactIdle(store: LoopStore, job: LoopJobInput): Promise<boolean> {
  const active = await store.all<{ id: string }>(
    "SELECT id FROM loop_jobs WHERE workspace_id=? AND artifact_path=? AND status IN ('scheduled','queued','running','needs_input','ready') LIMIT 1",
    job.workspaceId,
    job.artifactPath,
  )
  if (active.length > 0) return false
  await createLoopJob(store, job)
  return true
}

export async function getLoopJob(store: LoopStore, id: string): Promise<LoopJob | null> {
  const rows = await store.all<{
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

export async function listLoopJobs(store: LoopStore, filters: {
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
  const rows = await store.all<{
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

/** Conditional transition; returns true if the row was updated from `from`. */
export async function transitionJob(store: LoopStore, t: Transition): Promise<boolean> {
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
  const rows = await store.all<{ id: string }>(
    `UPDATE loop_jobs SET ${fields.join(', ')} WHERE id = ? AND status = ? RETURNING id`,
    ...params,
  )
  if (rows.length > 0) notifyLoop(t.id)
  return rows.length > 0
}

export async function transitionOwnedJob(
  store: LoopStore,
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
  const rows = await store.all<{ id: string }>(
    `UPDATE loop_jobs SET ${fields.join(', ')} WHERE id=? AND workspace_id=? AND status=? RETURNING id`,
    ...params,
  )
  if (rows.length > 0) notifyLoop(t.id)
  return rows.length > 0
}

export async function claimDueJob(store: LoopStore, at: string, workspaceId?: string): Promise<LoopJob | null> {
  const workspaceClause = workspaceId ? ' AND workspace_id = ?' : ''
  const params = workspaceId ? [at, workspaceId] : [at]
  const rows = await store.all<{ id: string }>(
    `UPDATE loop_jobs SET status = 'queued', updated_at = ? WHERE id = (
      SELECT id FROM loop_jobs WHERE status IN ('scheduled','missed') AND (next_run_at <= ? OR next_run_at IS NULL)${workspaceClause} ORDER BY next_run_at ASC LIMIT 1
    ) AND status IN ('scheduled','missed')${workspaceId ? ' AND workspace_id = ?' : ''} RETURNING id`,
    at, ...params, ...(workspaceId ? [workspaceId] : []),
  )
  if (!rows[0]) return null
  return getLoopJob(store, rows[0].id)
}

export async function claimJob(store: LoopStore, id: string, workspaceId: string, at = new Date().toISOString()): Promise<LoopJob | null> {
  const rows = await store.all<{ id: string }>(
    `UPDATE loop_jobs SET status = 'queued', updated_at = ? WHERE id = ? AND workspace_id = ? AND status IN ('scheduled','missed') AND (next_run_at <= ? OR next_run_at IS NULL) RETURNING id`,
    at, id, workspaceId, at,
  )
  if (rows.length === 0) return null
  return getLoopJob(store, id)
}

export async function retryLoopJob(store: LoopStore, id: string, workspaceId: string, expectedStatus: LoopStatus, at: string): Promise<LoopJob | null> {
  const job = await getLoopJob(store, id)
  if (!job) return null
  const rows = await store.all<{ id: string }>(
    `UPDATE loop_jobs SET status='queued', finished_at=NULL, stop_reason=NULL, next_run_at=?, updated_at=? WHERE id=? AND workspace_id=? AND status=? RETURNING id`,
    at, at, id, workspaceId, expectedStatus,
  )
  if (rows.length === 0) return null
  return getLoopJob(store, id)
}

const eventQueues = new Map<string, Promise<unknown>>()

export function appendEvent(store: LoopStore, loopId: string, type: string, payload: Record<string, unknown> = {}): Promise<number> {
  const previous = eventQueues.get(loopId) ?? Promise.resolve()
  const task = previous.catch(() => undefined).then(async () => {
  const seqRow = await store.all<{ seq: number }>(
    `SELECT coalesce(max(seq), 0) AS seq FROM loop_events WHERE loop_id = ?`,
    loopId,
  )
  const seq = (seqRow[0]?.seq ?? 0) + 1
  await store.run(
    `INSERT INTO loop_events (loop_id, seq, type, payload_json) VALUES (?, ?, ?, ?)`,
    loopId, seq, type, JSON.stringify(payload),
  )
  notifyLoop(loopId)
  return seq
  })
  eventQueues.set(loopId, task)
  const release = () => {
    if (eventQueues.get(loopId) === task) eventQueues.delete(loopId)
  }
  task.then(release, release)
  return task
}

export async function readEvents(store: LoopStore, loopId: string, after = 0): Promise<LoopEvent[]> {
  const rows = await store.all<{ seq: number; at: string; type: string; payload_json: string }>(
    `SELECT seq, CAST(event_at AS VARCHAR) AS at, type, payload_json FROM loop_events WHERE loop_id = ? AND seq > ? ORDER BY seq ASC`,
    loopId, after,
  )
  return rows.map((r) => ({ seq: r.seq, at: r.at, type: r.type, payload: JSON.parse(r.payload_json) }))
}

export async function recordAttempt(store: LoopStore, attempt: {
  id: string
  loopId: string
  attemptNo: number
  scheduledFor?: string | null
  startedAt: string
  outcome: string
  error?: string | null
}): Promise<void> {
  await store.run(
    `INSERT INTO loop_attempts (id, loop_id, attempt_no, scheduled_for, started_at, ended_at, outcome, error)
     VALUES (?,?,?,?,?,?,?,?)`,
    attempt.id, attempt.loopId, attempt.attemptNo, attempt.scheduledFor ?? null, attempt.startedAt,
    new Date().toISOString(), attempt.outcome, attempt.error ?? null,
  )
}

export async function recordSpawn(store: LoopStore, spawn: {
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
  await store.run(
    `INSERT INTO loop_spawns (id, loop_id, round_id, role, model, endpoint_id, reason, status, input_tokens, output_tokens, started_at, ended_at, error)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    spawn.id, spawn.loopId, spawn.roundId ?? null, spawn.role, spawn.model ?? null, spawn.endpointId ?? null,
    spawn.reason, spawn.status, spawn.inputTokens ?? null, spawn.outputTokens ?? null,
    spawn.startedAt, spawn.endedAt ?? null, spawn.error ?? null,
  )
}

export async function recordFinding(store: LoopStore, finding: {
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
  await store.run(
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
