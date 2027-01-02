/**
 * Writing Loop scheduler built on `node-cron`.
 *
 * node-cron is only the timer; the DuckDB loop store is the source of truth.
 * Tasks are registered from DB rows at boot and on create/update/cancel, and
 * destroyed on completion/cancel. The fire callback re-reads the DB and claims
 * the job atomically, so duplicate fires and boot/cancel races are harmless.
 */
import { nodeCron } from 'node-cron'
import type { ScheduledTask } from 'node-cron'
import type { LoopJob } from './loop-store.server'

export interface SchedulerDeps {
  /** Returns only scheduled, future jobs needing a cron task. */
  listDueScheduled: () => Promise<LoopJob[]>
  /** Run one fire: claim a due job and execute it. */
  fire: (job: LoopJob, nowIso: string) => Promise<void>
  /** Workspace concurrency limit (default 1). */
  concurrency: () => number
  /** ISO now. */
  nowIso: () => string
  /** Epoch ms now. */
  nowMs: () => number
}

export interface CronAdapter {
  schedule: (expression: string, fn: () => void, timezone: string) => CronHandle
}
export interface CronHandle {
  stop(): void
}

/** node-cron adapter */
class NodeCronAdapter implements CronAdapter {
  schedule(expression: string, fn: () => void, timezone: string): CronHandle {
    const task: ScheduledTask = nodeCron.schedule(
      expression,
      () => {
        try {
          fn()
        } catch (e) {
          console.error(`Margin loop cron error: ${errMsg(e)}`)
        }
      },
      { timezone: timezone },
    )
    return { stop: () => task.stop() }
  }
}

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e ?? 'error')
}

/** Convert a future local instant + IANA timezone to a 5-field cron expression. */
export function dateTimeToCron(atIso: string, timezone: string): string {
  const date = new Date(atIso)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'long',
  }).formatToParts(date)
  const get = (p: string) => parts.find((x) => x.type === p)?.value ?? ''
  const month = String(Number(get('month'))).padStart(2, '0')
  const day = String(Number(get('day'))).padStart(2, '0')
  const hour = String(Number(get('hour'))).padStart(2, '0')
  const minute = String(Number(get('minute'))).padStart(2, '0')
  const weekday = weekdayIndex(get('weekday'))
  return `${minute} ${hour} ${day} ${month} ${weekday}`
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6,
}
function weekdayIndex(long: string): number {
  return WEEKDAY_INDEX[long] ?? 0
}

export class LoopScheduler {
  private tasks = new Map<string, CronHandle>()
  private inFlight = new Set<string>()
  private running = 0
  private deps: SchedulerDeps
  private cron: CronAdapter
  constructor(deps: SchedulerDeps, cron: CronAdapter = new NodeCronAdapter()) {
    this.deps = deps
    this.cron = cron
  }

  /** Register all due scheduled jobs found in the DB (boot rehydration). */
  async start(): Promise<void> {
    const jobs = await this.deps.listDueScheduled()
    for (const job of jobs) {
      if (!job.nextRunAt || new Date(job.nextRunAt).getTime() > this.deps.nowMs()) {
        this.sync(job)
      }
    }
    await this.reconcileMissed()
  }

  async checkDue(): Promise<void> {
    const jobs = await this.deps.listDueScheduled()
    const dueJobs = jobs.filter((job) => job.nextRunAt && new Date(job.nextRunAt).getTime() <= this.deps.nowMs())
    const oldestDue = dueJobs.sort((left, right) => (left.nextRunAt ?? '').localeCompare(right.nextRunAt ?? ''))[0]
    if (oldestDue) await this.onFire(oldestDue)
  }

  async reconcileMissed(): Promise<void> {
    const jobs = await this.deps.listDueScheduled()
    const dueJobs = jobs.filter((job) => job.nextRunAt && new Date(job.nextRunAt).getTime() <= this.deps.nowMs())
    const oldestDue = dueJobs.sort((left, right) => (left.nextRunAt ?? '').localeCompare(right.nextRunAt ?? ''))[0]
    if (oldestDue) await this.onFire(oldestDue)
  }

  private register(job: LoopJob): void {
    if (this.tasks.has(job.id)) {
      this.tasks.get(job.id)?.stop()
      this.tasks.delete(job.id)
    }
    if (job.scheduleKind === 'now') return
    const expr = job.cronExpr
    if (!expr) return
    const handle = this.cron.schedule(expr, () => this.onFire(job), job.timezone)
    this.tasks.set(job.id, handle)
  }

  scheduleOnce(job: LoopJob, atIso: string): void {
    const cronExpr = dateTimeToCron(atIso, job.timezone)
    this.register({ ...job, cronExpr, nextRunAt: atIso })
  }

  scheduleCron(job: LoopJob, expr: string): void {
    this.register({ ...job, cronExpr: expr })
  }

  /** Hook: called from the routes layer when a job is created/updated. */
  sync(job: LoopJob): void {
    this.register(job)
  }

  cancel(id: string): void {
    this.tasks.get(id)?.stop()
    this.tasks.delete(id)
  }

  hasTask(id: string): boolean {
    return this.tasks.has(id)
  }

  private async onFire(job: LoopJob): Promise<void> {
    if (this.inFlight.has(job.id)) return
    if (this.running >= this.deps.concurrency()) return
    this.inFlight.add(job.id)
    this.running++
    try {
      await this.deps.fire(job, this.deps.nowIso())
    } catch (e) {
      console.error(`Margin loop fire error for ${job.id}: ${errMsg(e)}`)
    } finally {
      this.running--
      this.inFlight.delete(job.id)
      // One-shot tasks destroy themselves after firing; recurring tasks remain.
      if (job.scheduleKind === 'now' || job.scheduleKind === 'once') {
        this.cancel(job.id)
      }
    }
  }

  stopAll(): void {
    for (const [id, handle] of this.tasks) {
      void id
      handle.stop()
    }
    this.tasks.clear()
    this.inFlight.clear()
    this.running = 0
  }
}
