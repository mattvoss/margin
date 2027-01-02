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
