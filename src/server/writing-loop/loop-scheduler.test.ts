import { describe, it, expect, vi } from 'vitest'
import { dateTimeToCron, LoopScheduler, type CronAdapter, type CronHandle } from './loop-scheduler.server'
import type { LoopJob } from './loop-store.server'

const baseJob: LoopJob = {
  id: 'j1',
  workspaceId: 'ws',
  artifactPath: 'chapters/ch01.md',
  artifactType: 'chapter',
  status: 'scheduled',
  brief: 'brief',
  fixed: '',
  open: '',
  targetReader: '',
  roundCap: 2,
  scheduleKind: 'once',
  cronExpr: null,
  timezone: 'UTC',
  nextRunAt: null,
  sourceHash: 'h',
  draftRoot: '.work/drafts/j1',
  configJson: null,
  modelRefs: {},
  stopReason: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  startedAt: null,
  finishedAt: null,
  attemptCount: 0,
}

function fakeAdapter(holder: { fn?: () => void }): CronAdapter {
  return {
    schedule: (_expr: string, fn: () => void, _tz: string) => {
      void _expr
      void _tz
      holder.fn = fn
      return { stop: () => undefined } as CronHandle
    },
  }
}

describe('dateTimeToCron', () => {
  it('converts an instant in a timezone to a 5-field expression', () => {
    // 2026-01-02T07:30:00Z in America/New_York is 2026-01-02 02:30 EST (Friday).
    const expr = dateTimeToCron('2026-01-02T07:30:00Z', 'America/New_York')
    expect(expr).toBe('30 02 02 01 5')
  })
})

describe('LoopScheduler', () => {
  it('registers a one-shot task and fires once (task destroyed after firing)', async () => {
    const holder: { fn?: () => void } = {}
    const adapter = fakeAdapter(holder)
    const fired = vi.fn()
    const deps = {
      listDueScheduled: () => Promise.resolve([]),
      fire: async (job: LoopJob) => fired(job.id),
      concurrency: () => 1,
      nowIso: () => '2026-01-01T00:00:00Z',
      nowMs: () => 0,
    }
    const sched = new LoopScheduler(deps, adapter)
    await sched.start()
    sched.scheduleOnce({ ...baseJob, scheduleKind: 'once', nextRunAt: '2026-01-02T07:30:00Z' }, '2026-01-02T07:30:00Z')
    expect(holder.fn).toBeDefined()
    await holder.fn!()
    await Promise.resolve()
    await Promise.resolve()
    expect(fired).toHaveBeenCalledWith('j1')
    expect((sched as unknown as { tasks: Map<string, unknown> }).tasks.size).toBe(0)
  })

  it('does not re-fire an in-flight job', async () => {
    const holder: { fn?: () => void } = {}
    const adapter = fakeAdapter(holder)
    const deps = {
      listDueScheduled: () => Promise.resolve([]),
      fire: vi.fn().mockResolvedValue(undefined),
      concurrency: () => 1,
      nowIso: () => '2026-01-01T00:00:00Z',
      nowMs: () => 0,
    }
    const sched = new LoopScheduler(deps, adapter)
    sched.scheduleCron({ ...baseJob, scheduleKind: 'cron', cronExpr: '*/5 * * * *' }, '*/5 * * * *')
    const tick = holder.fn!
    tick() // begins fire, marks in-flight
    tick() // must be skipped while in-flight
    tick()
    expect(deps.fire).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    await Promise.resolve()
    expect((sched as unknown as { inFlight: Set<string> }).inFlight.size).toBe(0)
  })

  it('respects concurrency limit', async () => {
    const holder: { fn?: () => void } = {}
    const adapter = fakeAdapter(holder)
    const deps = {
      listDueScheduled: () => Promise.resolve([]),
      fire: vi.fn(),
      concurrency: () => 0,
      nowIso: () => '2026-01-01T00:00:00Z',
      nowMs: () => 0,
    }
    const sched = new LoopScheduler(deps, adapter)
    sched.scheduleCron({ ...baseJob, scheduleKind: 'cron', cronExpr: '* * * * *' }, '* * * * *')
    await holder.fn!()
    expect(deps.fire).not.toHaveBeenCalled()
  })

  it('does not run a missed one-shot in the normal due check', async () => {
    const holder: { fn?: () => void } = {}
    const adapter = fakeAdapter(holder)
    const fire = vi.fn()
    const scheduler = new LoopScheduler({
      listDueScheduled: async () => [],
      fire,
      concurrency: () => 1,
      nowIso: () => '2027-01-01T00:00:00Z',
      nowMs: () => new Date('2027-01-01T00:00:00Z').getTime(),
    }, adapter)
    await scheduler.start()
    await scheduler.checkDue()
    expect(fire).not.toHaveBeenCalled()
  })
})
