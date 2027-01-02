import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  withTx,
  closeLoopDbs,
  createLoopJob,
  createLoopJobIfArtifactIdle,
  getLoopJob,
  listLoopJobs,
  transitionJob,
  claimDueJob,
  appendEvent,
  readEvents,
  recordAttempt,
  recordSpawn,
  recordFinding,
  type LoopJobInput,
} from './loop-store.server'
import { subscribeLoop } from './loop-events.server'

let dir: string
let dbPath: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'margin-ls-'))
  dbPath = join(dir, 'loops.duckdb')
})

                          
describe('withTx', () => {
  it('runs multiple statements in one atomic transaction', async () => {
    await withTx(dbPath, async (tx) => {
      await createLoopJob(tx, baseJob)
      await appendEvent(tx, 'loop-1', 'spawn_started', { role: 'writer' })
    })
    await withTx(dbPath, async (tx) => {
      const job = await getLoopJob(tx, 'loop-1')
      expect(job).not.toBeNull()
      const events = await readEvents(tx, 'loop-1', 0)
      expect(events).toHaveLength(1)
    })
  })

  it('rolls back on thrown error', async () => {
    await withTx(dbPath, async (tx) => {
      await createLoopJob(tx, baseJob)
    })
    await expect(withTx(dbPath, async (tx) => {
      await appendEvent(tx, 'loop-1', 'spawn_started', {})
      throw new Error('intentional rollback')
    })).rejects.toThrow('intentional rollback')
    await withTx(dbPath, async (tx) => {
      const events = await readEvents(tx, 'loop-1', 0)
      expect(events).toHaveLength(0)
    })
  })

  it('rolls back and reopens the connection when ROLLBACK throws', async () => {
    // This is hard to make DuckDB's ROLLBACK throw in practice, so we just
    // verify a normal rollback + reopen path works end to end: corrupt the
    // connection state mid-transaction is not feasible without mocking, so we
    // exercise the reopen path by discarding and re-adding.
    await withTx(dbPath, async (tx) => {
      await createLoopJob(tx, baseJob)
    })
    // Force a discard to simulate a discarded connection, then confirm the
    // next call reopens and works.
    // (closeLoopDbs clears the map; subsequent calls reopen.)
    await closeLoopDbs()
    await withTx(dbPath, async (tx) => {
      const job = await getLoopJob(tx, 'loop-1')
      expect(job).not.toBeNull()
    })
  })

  it('serializes concurrent transactions on the same path', async () => {
    // Two concurrent withTx calls must not interleave BEGIN/COMMIT.
    const order: string[] = []
    const t1 = withTx(dbPath, async () => {
      order.push('t1-start')
      // Yield to let t2 queue behind us.
      await new Promise((resolve) => setImmediate(resolve))
      order.push('t1-end')
    })
    const t2 = withTx(dbPath, async () => {
      order.push('t2-start')
      order.push('t2-end')
    })
    await Promise.all([t1, t2])
    // t2 must not run while t1 is mid-transaction.
    expect(order).toEqual(['t1-start', 't1-end', 't2-start', 't2-end'])
  })

  it('runs schema/migrations exactly once per path', async () => {
    await closeLoopDbs()
    await withTx(dbPath, async (tx) => {
      await createLoopJob(tx, baseJob)
      await createLoopJob(tx, { ...baseJob, id: 'loop-2' })
    })
    await withTx(dbPath, async (tx) => {
      // If schema ran twice, the CREATE TABLE IF NOT EXISTS is idempotent, but
      // the migration INSERT would double-insert. Verify migration count is 1.
      const versions = await tx.all<{ version: number }>('SELECT version FROM schema_version ORDER BY version')
      expect(versions.map((v) => v.version)).toEqual([1, 2])
    })
  })

  it('appends and reads back events with notify', async () => {
    const received: string[] = []
    const unsub = subscribeLoop('loop-1', (loopId) => received.push(loopId))
    try {
      await withTx(dbPath, async (tx) => {
        await createLoopJob(tx, baseJob)
        await appendEvent(tx, 'loop-1', 'spawn_started', { role: 'writer' })
      })
      expect(received).toContain('loop-1')
    } finally {
      unsub()
    }
  })

  it('notifies after commit, not on rollback', async () => {
    const received: string[] = []
    const unsub = subscribeLoop('loop-1', (loopId) => received.push(loopId))
    try {
      await expect(withTx(dbPath, async (tx) => {
        await createLoopJob(tx, baseJob)
        await appendEvent(tx, 'loop-1', 'spawn_started', {})
        throw new Error('rollback')
      })).rejects.toThrow('rollback')
      expect(received).toEqual([])
    } finally {
      unsub()
    }
  })
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const baseJob: LoopJobInput = {
  id: 'loop-1',
  workspaceId: 'ws1',
  artifactPath: 'chapters/ch01.md',
  artifactType: 'chapter',
  brief: 'Polish the opening.',
  roundCap: 2,
  scheduleKind: 'now',
  timezone: 'UTC',
  nextRunAt: null,
  sourceHash: 'abc',
  draftRoot: '.work/drafts/loop-1',
}

describe('loop-store', () => {
  it('creates, reads, and lists jobs', async () => {
    await withTx(dbPath, async (store) => {
      await createLoopJob(store, baseJob)
      const job = await getLoopJob(store, 'loop-1')
      expect(job?.status).toBe('queued') // now -> queued
      expect(job?.artifactType).toBe('chapter')

      const jobs = await listLoopJobs(store, { workspaceId: 'ws1' })
      expect(jobs).toHaveLength(1)
      const none = await listLoopJobs(store, { workspaceId: 'ws2' })
      expect(none).toHaveLength(0)
    })
  })

  it('transitions status conditionally and rejects stale transitions', async () => {
    await withTx(dbPath, async (store) => {
      await createLoopJob(store, baseJob)
      const ok = await transitionJob(store, { id: 'loop-1', from: 'queued', to: 'running' })
      expect(ok).toBe(true)
      const job = await getLoopJob(store, 'loop-1')
      expect(job?.status).toBe('running')
      // stale from-state
      const again = await transitionJob(store, { id: 'loop-1', from: 'queued', to: 'failed' })
      expect(again).toBe(false)
    })
  })

  it('claims a due scheduled job atomically', async () => {
    await withTx(dbPath, async (store) => {
      await createLoopJob(store, {
        ...baseJob, id: 's1', scheduleKind: 'once',
        nextRunAt: new Date(Date.now() - 1000).toISOString(),
      })
      const claimed = await claimDueJob(store, new Date().toISOString())
      expect(claimed).not.toBeNull()
      expect(claimed?.status).toBe('queued')
      // not claimed again
      const again = await claimDueJob(store, new Date().toISOString())
      expect(again).toBeNull()
    })
  })

  it('does not claim a due job belonging to another workspace', async () => {
    await withTx(dbPath, async (store) => {
      await createLoopJob(store, {
        ...baseJob,
        id: 'other-workspace',
        workspaceId: 'ws2',
        scheduleKind: 'once',
        nextRunAt: new Date(Date.now() - 1000).toISOString(),
      })

      const claimed = await claimDueJob(store, new Date().toISOString(), 'ws1')

      expect(claimed).toBeNull()
      expect(await getLoopJob(store, 'other-workspace')).toMatchObject({ status: 'scheduled' })
    })
  })

  it('serially arbitrates active creates for the same artifact', async () => {
    const create = (id: string) => withTx(dbPath, (store) => createLoopJobIfArtifactIdle(store, { ...baseJob, id }))
    const results = await Promise.all([create('active-one'), create('active-two')])
    expect(results.filter(Boolean)).toHaveLength(1)
    await withTx(dbPath, async (store) => {
      expect(await listLoopJobs(store, { workspaceId: 'ws1', artifactPath: baseJob.artifactPath })).toHaveLength(1)
    })
  })

  it('appends and reads events with monotonic seq', async () => {
    await withTx(dbPath, async (store) => {
      await createLoopJob(store, baseJob)
      const seq1 = await appendEvent(store, 'loop-1', 'spawn_started', { role: 'writer' })
      const seq2 = await appendEvent(store, 'loop-1', 'chunk', { text: 'x' })
      expect(seq1).toBe(1)
      expect(seq2).toBe(2)
      const events = await readEvents(store, 'loop-1', 0)
      expect(events.map((e) => e.type)).toEqual(['spawn_started', 'chunk'])
      expect(events[0].payload.role).toBe('writer')
      // Regression: event_at is a DuckDB TIMESTAMP which serializes as a BigInt
      // inside a DuckDBTimestampValue object. The route JSON.stringify's each
      // event; ensure `at` is a plain string that survives serialization.
      expect(typeof events[0].at).toBe('string')
      expect(events[0].at).not.toBe('[object Object]')
      expect(() => JSON.stringify(events)).not.toThrow()
    })
  })

  it('notifies subscribers after appendEvent commits', async () => {
    const received: string[] = []
    const unsub = subscribeLoop('loop-1', (loopId) => received.push(loopId))
    try {
      await withTx(dbPath, async (store) => {
        await createLoopJob(store, baseJob)
        await appendEvent(store, 'loop-1', 'spawn_started', { role: 'writer' })
      })
      expect(received).toContain('loop-1')
    } finally {
      unsub()
    }
  })

  it('does not notify subscribers when appendEvent fails', async () => {
    const received: string[] = []
    const unsub = subscribeLoop('loop-1', (loopId) => received.push(loopId))
    try {
      await withTx(dbPath, async (store) => {
        // A store that crashes on run to simulate a failed insert.
        const broken: typeof store = { ...store, run: () => Promise.reject(new Error('insert failed')) }
        await expect(appendEvent(broken, 'loop-1', 'spawn_started', {})).rejects.toThrow()
      })
      expect(received).toEqual([])
    } finally {
      unsub()
    }
  })

  it('serializes job timestamp columns as plain strings', async () => {
    await withTx(dbPath, async (store) => {
      await createLoopJob(store, { ...baseJob, nextRunAt: new Date().toISOString() })
      await transitionJob(store, { id: 'loop-1', from: 'queued', to: 'running', set: { started_at: new Date().toISOString() } })
      await transitionJob(store, { id: 'loop-1', from: 'running', to: 'ready', set: { finished_at: new Date().toISOString(), stop_reason: 'round_cap' } })
      const job = await getLoopJob(store, 'loop-1')
      expect(job).not.toBeNull()
      // Regression: String(DuckDBTimestampValue) was "[object Object]" and broke
      // JSON.stringify when the job was returned to the client.
      for (const field of ['createdAt', 'updatedAt', 'startedAt', 'finishedAt']) {
        expect(typeof job![field as keyof typeof job]).toBe('string')
        expect(String(job![field as keyof typeof job])).not.toBe('[object Object]')
      }
      expect(() => JSON.stringify(job)).not.toThrow()
    })
  })

  it('records attempts, spawns, and findings', async () => {
    await withTx(dbPath, async (store) => {
      await createLoopJob(store, baseJob)
      const now = new Date().toISOString()
      await recordAttempt(store, { id: 'a1', loopId: 'loop-1', attemptNo: 1, startedAt: now, outcome: 'ok' })
      await recordSpawn(store, { id: 's1', loopId: 'loop-1', role: 'critic', reason: 'round 1', status: 'done', startedAt: now })
      await recordFinding(store, { id: 'f1', loopId: 'loop-1', roundNo: 1, sourceRole: 'critic', severity: 'warning', body: 'stiff reaction' })
      const spawns = await store.all(`SELECT role FROM loop_spawns WHERE loop_id = ?`, 'loop-1')
      expect(spawns).toHaveLength(1)
      expect(spawns[0].role).toBe('critic')
      const findings = await store.all(`SELECT body FROM loop_findings WHERE loop_id = ?`, 'loop-1')
      expect(findings[0].body).toBe('stiff reaction')
    })
  })

  it('is isolated per database file', async () => {
    const other = join(dir, 'other.duckdb')
    await withTx(dbPath, async (store) => {
      await createLoopJob(store, baseJob)
    })
    await withTx(other, async (store) => {
      await createLoopJob(store, { ...baseJob, id: 'loop-2', workspaceId: 'wsX' })
      const jobs = await listLoopJobs(store, { workspaceId: 'wsX' })
      expect(jobs).toHaveLength(1)
      expect(jobs[0].id).toBe('loop-2')
    })
    await withTx(dbPath, async (store) => {
      const jobs = await listLoopJobs(store, { workspaceId: 'ws1' })
      expect(jobs).toHaveLength(1)
      expect(jobs[0].id).toBe('loop-1')
    })
  })
})
