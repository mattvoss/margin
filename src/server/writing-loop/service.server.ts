/** Workspace-scoped Writing Loop service used by the HTTP routes. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import type { LlmFn } from './agents.server'
import { resolveWorkspacePath } from '../storage.server'
import { mergeDraftIntoSource, applyAccept, contentHash } from './accept.server'
import { detectArtifactType } from './context.server'
import { dateTimeToCron, LoopScheduler } from './loop-scheduler.server'
import {
  appendEvent,
  claimDueJob,
  createLoopJob,
  getLoopJob,
  listLoopJobs,
  loopsDbPath,
  openLoopStoreSession,
  type LoopStoreSession,
  readEvents,
  recordAttempt,
  recordFinding,
  recordSpawn,
  transitionJob,
  withLoopStoreSession,
  type LoopJob,
  type LoopJobInput,
  type LoopStatus,
} from './loop-store.server'
import { LoopRunner } from './runner.server'

const MIN_ROUND_CAP = 1
const MAX_ROUND_CAP = 5
const DEFAULT_ROUND_CAP = 2
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown'])

export interface CreateLoopInput {
  artifactPath: string
  brief: string
  fixed?: string
  open?: string
  targetReader?: string
  roundCap?: number
  schedule?:
    | { kind: 'now' }
    | { kind: 'once'; at: string; timezone?: string }
  roleModelRefs?: Record<string, string>
}

export interface ResumeLoopInput {
  answer: string
}

export interface LoopServiceDeps {
  workspaceDir: string
  workspaceId: string
  dbPath?: string
  llm: LlmFn
  modelRef(role: string): string | undefined
  promptDir?: string
  now?: () => Date
}

export interface DraftMergeResult {
  merged: string
  conflicts: number
  status: 'merged' | 'conflict' | 'stale' | 'missing'
  hunks: ReturnType<typeof mergeDraftIntoSource>['hunks']
}

export class LoopService {
  private readonly dbPath: string
  private schedulerInstance: LoopScheduler | null = null
  private readonly activeRuns = new Map<string, AbortController>()
  private readonly backgroundRuns = new Map<string, Promise<void>>()
  private schedulerStarted = false
  private readonly runStores = new Map<string, LoopStoreSession>()
  private readonly pendingEventWrites = new Set<Promise<unknown>>()

  private readonly deps: LoopServiceDeps

  constructor(deps: LoopServiceDeps) {
    this.deps = deps
    this.dbPath = deps.dbPath ?? loopsDbPath()
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }

  async create(input: CreateLoopInput): Promise<{ job: LoopJob; scheduled: boolean }> {
    validateBrief(input.brief)
    const sourcePath = await this.resolveArtifact(input.artifactPath)
    const source = await readFile(sourcePath, 'utf8')
    const workspaceId = this.deps.workspaceId
    const jobId = `loop-${randomUUID()}`
    const schedule = input.schedule ?? { kind: 'now' as const }
    const timezone = schedule.kind === 'once' ? schedule.timezone ?? 'UTC' : 'UTC'
    const nextRunAt = schedule.kind === 'once' ? schedule.at : this.now().toISOString()
    const roundCap = Math.max(MIN_ROUND_CAP, Math.min(MAX_ROUND_CAP, input.roundCap ?? DEFAULT_ROUND_CAP))
    const jobInput: LoopJobInput = {
      id: jobId,
      workspaceId,
      artifactPath: input.artifactPath,
      artifactType: detectArtifactType(input.artifactPath),
      brief: input.brief,
      fixed: input.fixed ?? '',
      open: input.open ?? '',
      targetReader: input.targetReader ?? '',
      roundCap,
      scheduleKind: schedule.kind,
      cronExpr: schedule.kind === 'once' ? dateTimeToCron(schedule.at, timezone) : null,
      timezone,
      nextRunAt,
      sourceHash: contentHash(source),
      draftRoot: `.work/drafts/${jobId}`,
      baseSnapshotPath: `.work/loops/${jobId}/base.md`,
      configJson: JSON.stringify({ roleModelRefs: input.roleModelRefs ?? {} }),
      modelRefs: input.roleModelRefs ?? {},
    }

    const workDir = resolve(this.deps.workspaceDir, '.work', 'loops', jobId)
    await mkdir(workDir, { recursive: true })
    await writeFile(resolve(workDir, 'base.md'), source, 'utf8')
    await this.ensureGitignore()

    const store = await openLoopStoreSession(this.dbPath)
    try {
      const existing = await listLoopJobs(store, { workspaceId, artifactPath: input.artifactPath })
      if (existing.some((job) => ['scheduled', 'queued', 'running', 'needs_input', 'ready'].includes(job.status))) {
        throw new Error('A writing loop already exists for this document.')
      }
      await createLoopJob(store, jobInput)
    } finally {
      await store.close()
    }

    const job = await this.get(jobId)
    if (!job) throw new Error('Loop job was created but could not be loaded.')
    if (schedule.kind === 'now') {
      this.startInBackground(jobId)
      return { job, scheduled: false }
    }
    this.getScheduler().sync(job)
    return { job, scheduled: true }
  }

  async list(status?: LoopStatus | 'any'): Promise<LoopJob[]> {
    const store = await openLoopStoreSession(this.dbPath)
    try {
      return await listLoopJobs(store, { workspaceId: this.deps.workspaceId, status })
    } finally {
      await store.close()
    }
  }

  async get(id: string): Promise<LoopJob | null> {
    const store = await openLoopStoreSession(this.dbPath)
    try {
      return await getLoopJob(store, id)
    } finally {
      await store.close()
    }
  }

  async events(id: string, after = 0) {
    const activeStore = this.runStores.get(id)
    if (activeStore) {
      await this.requireOwnedJob(activeStore, id)
      return readEvents(activeStore, id, after)
    }

    const store = await openLoopStoreSession(this.dbPath)
    try {
      await this.requireOwnedJob(store, id)
      return await readEvents(store, id, after)
    } finally {
      await store.close()
    }
  }

  async draft(id: string): Promise<{ content: string; base: string; path: string } | null> {
    const store = await openLoopStoreSession(this.dbPath)
    try {
      const job = await this.requireOwnedJob(store, id)
      const draftPath = this.draftPath(job)
      const basePath = resolve(this.deps.workspaceDir, '.work', 'loops', id, 'base.md')
      const [content, base] = await Promise.all([
        readFile(draftPath, 'utf8').catch(() => null),
        readFile(basePath, 'utf8').catch(() => null),
      ])
      if (content == null || base == null) return null
      return { content, base, path: `.work/drafts/${id}/${job.artifactPath}` }
    } finally {
      await store.close()
    }
  }

  async accept(id: string, expectedSourceHash: string): Promise<DraftMergeResult> {
    const store = await openLoopStoreSession(this.dbPath)
    try {
      const job = await this.requireOwnedJob(store, id)
      if (job.status !== 'ready') throw new Error('Only a ready loop draft can be accepted.')
      const sourcePath = await this.resolveArtifact(job.artifactPath)
      const currentSource = await readFile(sourcePath, 'utf8')
      const draftPath = this.draftPath(job)
      const basePath = resolve(this.deps.workspaceDir, '.work', 'loops', id, 'base.md')
      const sourceChanged = contentHash(currentSource) !== job.sourceHash || expectedSourceHash !== job.sourceHash
      const [draftContent, baseContent] = await Promise.all([
        readFile(draftPath, 'utf8'),
        readFile(basePath, 'utf8'),
      ])
      const merge = mergeDraftIntoSource(baseContent, draftContent, currentSource)
      if (merge.conflicts > 0) {
        return { merged: applyAccept(merge, false), conflicts: merge.conflicts, status: 'conflict', hunks: merge.hunks }
      }

      const acceptedContent = merge.merged.join('\n\n')
      if (sourceChanged) {
        return { merged: acceptedContent, conflicts: 0, status: 'stale', hunks: merge.hunks }
      }
      await writeFile(sourcePath, acceptedContent, 'utf8')
      await transitionJob(store, { id, from: 'ready', to: 'accepted', set: { finished_at: this.now().toISOString() } })
      await rm(resolve(this.deps.workspaceDir, '.work', 'drafts', id), { recursive: true, force: true })
      return { merged: acceptedContent, conflicts: 0, status: 'merged', hunks: merge.hunks }
    } finally {
      await store.close()
    }
  }

  async acceptCurrent(id: string): Promise<DraftMergeResult> {
    const job = await this.get(id)
    if (!job) return { merged: '', conflicts: 0, status: 'missing', hunks: [] }
    return this.accept(id, job.sourceHash)
  }

  async confirmAccept(id: string, expectedCurrentHash: string): Promise<DraftMergeResult> {
    const store = await openLoopStoreSession(this.dbPath)
    try {
      const job = await this.requireOwnedJob(store, id)
      if (job.status !== 'ready') throw new Error('Only a ready loop draft can be accepted.')
      const sourcePath = await this.resolveArtifact(job.artifactPath)
      const currentSource = await readFile(sourcePath, 'utf8')
      if (contentHash(currentSource) !== expectedCurrentHash) {
        return { merged: currentSource, conflicts: 0, status: 'stale', hunks: [] }
      }
      const [draftContent, baseContent] = await Promise.all([
        readFile(this.draftPath(job), 'utf8'),
        readFile(resolve(this.deps.workspaceDir, '.work', 'loops', id, 'base.md'), 'utf8'),
      ])
      const merge = mergeDraftIntoSource(baseContent, draftContent, currentSource)
      if (merge.conflicts > 0) {
        return { merged: applyAccept(merge, false), conflicts: merge.conflicts, status: 'conflict', hunks: merge.hunks }
      }
      const mergedContent = merge.merged.join('\n\n')
      await writeFile(sourcePath, mergedContent, 'utf8')
      await transitionJob(store, { id, from: 'ready', to: 'accepted', set: { finished_at: this.now().toISOString() } })
      await rm(resolve(this.deps.workspaceDir, '.work', 'drafts', id), { recursive: true, force: true })
      return { merged: mergedContent, conflicts: 0, status: 'merged', hunks: merge.hunks }
    } finally {
      await store.close()
    }
  }

  async previewAccept(id: string): Promise<DraftMergeResult> {
    const store = await openLoopStoreSession(this.dbPath)
    try {
      const job = await this.requireOwnedJob(store, id)
      if (job.status !== 'ready') throw new Error('Only a ready loop draft can be previewed.')
      const sourcePath = await this.resolveArtifact(job.artifactPath)
      const basePath = resolve(this.deps.workspaceDir, '.work', 'loops', id, 'base.md')
      const [currentSource, draftContent, baseContent] = await Promise.all([
        readFile(sourcePath, 'utf8'),
        readFile(this.draftPath(job), 'utf8'),
        readFile(basePath, 'utf8'),
      ])
      const merge = mergeDraftIntoSource(baseContent, draftContent, currentSource)

      return {
        merged: applyAccept(merge, false),
        conflicts: merge.conflicts,
        status: merge.conflicts > 0 ? 'conflict' : 'merged',
        hunks: merge.hunks,
      }
    } finally {
      await store.close()
    }
  }

  async reject(id: string): Promise<void> {
    const store = await openLoopStoreSession(this.dbPath)
    try {
      const job = await this.requireOwnedJob(store, id)
      if (job.status !== 'ready' && job.status !== 'needs_input' && job.status !== 'failed') {
        throw new Error(`Cannot reject a loop while it is ${job.status}.`)
      }
      await rm(resolve(this.deps.workspaceDir, '.work', 'drafts', id), { recursive: true, force: true })
      await transitionJob(store, { id, from: job.status, to: 'rejected', set: { finished_at: this.now().toISOString() } })
    } finally {
      await store.close()
    }
  }

  async cancel(id: string): Promise<void> {
    const store = await openLoopStoreSession(this.dbPath)
    try {
      const job = await this.requireOwnedJob(store, id)
      if (job.status === 'accepted' || job.status === 'rejected' || job.status === 'cancelled') return
      await transitionJob(store, { id, from: job.status, to: 'cancelled', set: { stop_reason: 'author_cancelled' } })
      this.activeRuns.get(id)?.abort()
      this.activeRuns.delete(id)
      this.schedulerInstance?.cancel(id)
    } finally {
      await store.close()
    }
  }

  async resume(id: string, answer: string): Promise<LoopJob> {
    if (!answer.trim()) throw new Error('An answer is required to resume the loop.')
    const store = await openLoopStoreSession(this.dbPath)
    try {
      const job = await this.requireOwnedJob(store, id)
      if (job.status !== 'needs_input') throw new Error('This loop is not waiting for input.')
      const config = safeJson(job.configJson)
      config.resumeAnswer = answer
      await transitionJob(store, { id, from: 'needs_input', to: 'queued', set: { config_json: JSON.stringify(config) } })
      const queuedJob = { ...job, status: 'queued' as const }
      this.startInBackground(id)
      return queuedJob
    } finally {
      await store.close()
    }
  }

  async reschedule(id: string, at: string, timezone: string): Promise<LoopJob> {
    const store = await openLoopStoreSession(this.dbPath)
    try {
      const job = await this.requireOwnedJob(store, id)
      if (job.status !== 'scheduled') throw new Error('Only scheduled loops can be rescheduled.')
      const cronExpr = dateTimeToCron(at, timezone)
      await store.run(
        `UPDATE loop_jobs SET schedule_kind='once', cron_expr=?, timezone=?, next_run_at=?, updated_at=? WHERE id=?`,
        cronExpr, timezone, at, this.now().toISOString(), id,
      )
      const updated = await getLoopJob(store, id)
      if (!updated) throw new Error('Loop disappeared while rescheduling.')
      this.getScheduler().sync(updated)
      return updated
    } finally {
      await store.close()
    }
  }

  async retry(id: string): Promise<LoopJob> {
    const store = await openLoopStoreSession(this.dbPath)
    try {
      const job = await this.requireOwnedJob(store, id)
      if (!['failed', 'missed', 'cancelled'].includes(job.status)) {
        throw new Error(`Cannot retry a loop while it is ${job.status}.`)
      }
      await transitionJob(store, {
        id,
        from: job.status,
        to: 'queued',
        set: { finished_at: null, stop_reason: null, next_run_at: this.now().toISOString() },
      })
      const queued = await getLoopJob(store, id)
      if (!queued) throw new Error('Loop disappeared while retrying.')
      void this.run(id)
      return queued
    } finally {
      await store.close()
    }
  }

  async run(id: string): Promise<void> {
    if (this.activeRuns.has(id)) throw new Error('This writing loop is already running.')
    const job = await this.get(id)
    if (!job) throw new Error('Writing loop not found.')
    const controller = new AbortController()
    this.activeRuns.set(id, controller)
    try {
      await withLoopStoreSession(this.dbPath, async (store) => {
        this.runStores.set(id, store)
        try {
          const runner = this.makeRunner(store)
          await runner.runJob(job, controller.signal)
        } catch (error) {
          const currentJob = await getLoopJob(store, id)
          if (currentJob?.status === 'running') {
            await transitionJob(store, {
              id,
              from: 'running',
              to: 'failed',
              set: { stop_reason: error instanceof Error ? error.message : String(error) },
            })
          }
          throw error
        } finally {
          this.runStores.delete(id)
        }
      })
    } finally {
      this.activeRuns.delete(id)
    }
  }

  async waitForBackgroundRuns(): Promise<void> {
    await Promise.allSettled(this.backgroundRuns.values())
    await Promise.allSettled([...this.pendingEventWrites])
  }

  async processDueScheduled(): Promise<void> {
    const claimed = await withLoopStoreSession(this.dbPath, (store) => claimDueJob(store, this.now().toISOString()))
    if (claimed) await this.run(claimed.id)
  }

  private startInBackground(id: string): void {
    if (this.backgroundRuns.has(id)) return
    const task = Promise.resolve()
      .then(() => this.run(id))
      .finally(() => {
        this.backgroundRuns.delete(id)
      })
    void task.catch((error) => console.error(`Writing loop ${id} failed:`, error))
    this.backgroundRuns.set(id, task)
  }

  async startScheduler(): Promise<void> {
    if (this.schedulerStarted) return
    this.schedulerStarted = true
    await this.recoverInterruptedRuns()
    await this.getScheduler().start()
  }

  private async recoverInterruptedRuns(): Promise<void> {
    const jobs = await this.list('any')
    for (const job of jobs) {
      if (job.status === 'queued') {
        this.startInBackground(job.id)
        continue
      }
      if (job.status === 'running') {
        await withLoopStoreSession(this.dbPath, (store) => transitionJob(store, {
          id: job.id,
          from: 'running',
          to: 'failed',
          set: { stop_reason: 'server_restarted_during_run' },
        }))
        continue
      }
      if (job.status === 'scheduled' && job.nextRunAt && new Date(job.nextRunAt).getTime() <= this.now().getTime()) {
        await withLoopStoreSession(this.dbPath, async (store) => {
          const claimed = await claimDueJob(store, this.now().toISOString())
          if (claimed?.id === job.id) this.startInBackground(job.id)
        })
      }
    }
  }

  scheduler(): LoopScheduler {
    return this.getScheduler()
  }

  private getScheduler(): LoopScheduler {
    if (this.schedulerInstance) return this.schedulerInstance
    this.schedulerInstance = new LoopScheduler({
      listDueScheduled: async () => {
        const store = await openLoopStoreSession(this.dbPath)
        try {
          const rows = await store.all<{ id: string }>(
            "SELECT id FROM loop_jobs WHERE status='scheduled' AND next_run_at IS NOT NULL ORDER BY next_run_at",
          )
          const jobs: LoopJob[] = []
          for (const row of rows) {
            const job = await getLoopJob(store, row.id)
            if (job) jobs.push(job)
          }
          return jobs
        } finally {
          await store.close()
        }
      },
      concurrency: () => 1,
      nowIso: () => this.now().toISOString(),
      nowMs: () => this.now().getTime(),
      fire: async (job) => this.run(job.id),
    })
    return this.schedulerInstance
  }

  private draftPath(job: LoopJob): string {
    return resolve(this.deps.workspaceDir, '.work', 'drafts', job.id, job.artifactPath)
  }

  private async resolveArtifact(artifactPath: string): Promise<string> {
    if (!artifactPath || artifactPath.startsWith('.') || artifactPath.startsWith('/') || artifactPath.includes('..')) {
      throw new Error('Artifact path must be a visible workspace-relative file path.')
    }
    if (!MARKDOWN_EXTENSIONS.has(extname(artifactPath).toLowerCase())) throw new Error('Artifact must be Markdown.')
    return resolveWorkspacePath(this.deps.workspaceDir, artifactPath)
  }

  private async ensureGitignore(): Promise<void> {
    const gitignorePath = resolve(this.deps.workspaceDir, '.gitignore')
    const existing = await readFile(gitignorePath, 'utf8').catch(() => '')
    if (existing.split(/\r?\n/).includes('.work/')) return
    await writeFile(gitignorePath, `${existing.trimEnd()}${existing.trim() ? '\n' : ''}.work/\n`, 'utf8')
  }

  private async requireOwnedJob(store: LoopStoreSession, id: string): Promise<LoopJob> {
    const job = await getLoopJob(store, id)
    if (!job || job.workspaceId !== this.deps.workspaceId) throw new Error('Writing loop not found.')
    return job
  }

  private makeRunner(store: LoopStoreSession): LoopRunner {
    const appendTrackedEvent = (loopId: string, type: string, payload: Record<string, unknown>) => {
      const pending = appendEvent(store, loopId, type, payload)
      this.pendingEventWrites.add(pending)
      void pending.finally(() => this.pendingEventWrites.delete(pending))
      return pending
    }

    return new LoopRunner({
      workspaceDir: this.deps.workspaceDir,
      llm: this.deps.llm,
      modelRef: this.deps.modelRef,
      promptDir: this.deps.promptDir,
      store: {
        getJob: (id) => getLoopJob(store, id),
        transitionJob: (input) => transitionJob(store, {
          ...input,
          from: input.from as LoopStatus,
          to: input.to as LoopStatus,
        }),
        appendEvent: appendTrackedEvent,
        recordSpawn: (input) => recordSpawn(store, input as never),
        recordFinding: (input) => recordFinding(store, input as never),
        recordAttempt: (input) => recordAttempt(store, input as never),
      },
    })
  }
}

function safeJson(input: string | null): Record<string, unknown> {
  if (!input) return {}
  try {
    const value: unknown = JSON.parse(input)
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

const MIN_BRIEF_LENGTH = 1
const MAX_BRIEF_LENGTH = 20_000

function validateBrief(brief: string): void {
  if (brief.trim().length < MIN_BRIEF_LENGTH) throw new Error('A writing loop brief is required.')
  if (brief.length > MAX_BRIEF_LENGTH) throw new Error(`Brief must be at most ${MAX_BRIEF_LENGTH} characters.`)
}
