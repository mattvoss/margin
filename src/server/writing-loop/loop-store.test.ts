import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  withLoopStore,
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
    await withLoopStore(dbPath, async (store) => {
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
    await withLoopStore(dbPath, async (store) => {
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
    await withLoopStore(dbPath, async (store) => {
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
    await withLoopStore(dbPath, async (store) => {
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
    const create = (id: string) => withLoopStore(dbPath, (store) => createLoopJobIfArtifactIdle(store, { ...baseJob, id }))
    const results = await Promise.all([create('active-one'), create('active-two')])
    expect(results.filter(Boolean)).toHaveLength(1)
    await withLoopStore(dbPath, async (store) => {
      expect(await listLoopJobs(store, { workspaceId: 'ws1', artifactPath: baseJob.artifactPath })).toHaveLength(1)
    })
  })

  it('appends and reads events with monotonic seq', async () => {
    await withLoopStore(dbPath, async (store) => {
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
      await withLoopStore(dbPath, async (store) => {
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
      await withLoopStore(dbPath, async (store) => {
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
    await withLoopStore(dbPath, async (store) => {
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
    await withLoopStore(dbPath, async (store) => {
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
    await withLoopStore(dbPath, async (store) => {
      await createLoopJob(store, baseJob)
    })
    await withLoopStore(other, async (store) => {
      await createLoopJob(store, { ...baseJob, id: 'loop-2', workspaceId: 'wsX' })
      const jobs = await listLoopJobs(store, { workspaceId: 'wsX' })
      expect(jobs).toHaveLength(1)
      expect(jobs[0].id).toBe('loop-2')
    })
    await withLoopStore(dbPath, async (store) => {
      const jobs = await listLoopJobs(store, { workspaceId: 'ws1' })
      expect(jobs).toHaveLength(1)
      expect(jobs[0].id).toBe('loop-1')
    })
  })
})
