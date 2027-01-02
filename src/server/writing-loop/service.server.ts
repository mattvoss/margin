/** Workspace-scoped Writing Loop service used by the HTTP routes. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import type { LlmFn } from './agents.server'
import { resolveWorkspacePath } from '../storage.server'
import { mergeDraftIntoSource, applyAccept, contentHash } from './accept.server'
import { detectArtifactType } from './context.server'
import { dateTimeToCron, LoopScheduler } from './loop-scheduler.server'
import type { RagConfig } from '../rag-config.server'
import type { RagQueryPlannerEndpoint } from '../rag-search-agent.server'
import {
  appendEvent,
  claimJob,
  retryLoopJob,
  createLoopJobIfArtifactIdle,
  getLoopJob,
  listLoopJobs,
  loopsDbPath,
  readEvents,
  recordAttempt,
  recordFinding,
  recordSpawn,
  transitionOwnedJob,
  withTx,
  closeLoopDbs,
  type LoopJob,
  type LoopJobInput,
  type LoopStatus,
} from './loop-store.server'
import { LoopRunner } from './runner.server'

const MIN_ROUND_CAP = 1
const MAX_ROUND_CAP = 5
const DEFAULT_ROUND_CAP = 2
const SCHEDULER_POLL_INTERVAL_MS = 60_000
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown'])

function withTrailingNewline(content: string, source: string): string {
  return source.endsWith('\n') ? `${content}\n` : content
}

function isHiddenArtifactPath(path: string): boolean {
  return path.split(/[\\/]/).some((part) => part.startsWith('.'))
}

export interface CreateLoopInput {
  artifactPath: string
  unsavedChanges?: boolean
  artifactType?: import('./loop-store.server').ArtifactType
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
  /**
   * RAG context exposed to the writer as `search_workspace_memory`.
   * Optional; when absent, the writer does not receive the temporal search tool.
   */
  rag?: { config: RagConfig; plannerEndpoint?: RagQueryPlannerEndpoint } | undefined
  now?: () => Date
}

export interface DraftMergeResult {
  merged: string
  conflicts: number
  status: 'merged' | 'conflict' | 'stale' | 'missing'
  hunks: ReturnType<typeof mergeDraftIntoSource>['hunks']
  currentSourceHash?: string
}

export class LoopService {
  private readonly dbPath: string
  private schedulerInstance: LoopScheduler | null = null
  private readonly activeRuns = new Map<string, AbortController>()
  private readonly backgroundRuns = new Map<string, Promise<void>>()
  private schedulerStarted = false
  private dueCheckTimer: ReturnType<typeof setInterval> | null = null
  private readonly queuedByDocument = new Set<string>()

  private readonly deps: LoopServiceDeps

  private enqueueDocument(job: LoopJob): void {
    const queueKey = `${job.workspaceId}\u0000${job.artifactPath}`
    this.queuedByDocument.add(queueKey)
    void this.startInBackground(job.id, job).finally(() => this.queuedByDocument.delete(queueKey))
  }

  constructor(deps: LoopServiceDeps) {
    this.deps = deps
    this.dbPath = deps.dbPath ?? loopsDbPath()
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }

  private async persistCreatedJob(tx: import('./loop-store.server').LoopTx, input: LoopJobInput, source: string): Promise<void> {
    const workDir = resolve(this.deps.workspaceDir, '.work', 'loops', input.id)
    await mkdir(workDir, { recursive: true })
    await writeFile(resolve(workDir, 'base.md'), source, 'utf8')
    await this.ensureGitignore()
    try {
      const created = await createLoopJobIfArtifactIdle(tx, input)
      if (!created) throw new Error('A writing loop already exists for this document.')
    } catch (error) {
      await rm(workDir, { recursive: true, force: true })
      throw error
    }
  }

  async create(input: CreateLoopInput): Promise<{ job: LoopJob; scheduled: boolean }> {
    if (input.unsavedChanges) throw new Error('Save or discard your editor changes before starting a writing loop.')
    validateBrief(input.brief)
    const sourcePath = await this.resolveArtifact(input.artifactPath)
    const source = await readFile(sourcePath, 'utf8')
    const workspaceId = this.deps.workspaceId
    const jobId = `loop-${randomUUID()}`
    const schedule = input.schedule ?? { kind: 'now' as const }
    const timezone = schedule.kind === 'once' ? schedule.timezone ?? 'UTC' : 'UTC'
    if (schedule.kind === 'once') dateTimeToCron(schedule.at, timezone)
    const nextRunAt = schedule.kind === 'once' ? schedule.at : this.now().toISOString()
    const roundCap = Math.max(MIN_ROUND_CAP, Math.min(MAX_ROUND_CAP, input.roundCap ?? DEFAULT_ROUND_CAP))
    const jobInput: LoopJobInput = {
      id: jobId,
      workspaceId,
      artifactPath: input.artifactPath,
      artifactType: input.artifactType ?? detectArtifactType(input.artifactPath),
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

    await withTx(this.dbPath, async (tx) => {
      if (schedule.kind === 'now' && this.queuedByDocument.has(`${workspaceId}\u0000${input.artifactPath}`)) {
        throw new Error('A writing loop already exists for this document.')
      }
      if (schedule.kind === 'now') this.queuedByDocument.add(`${workspaceId}\u0000${input.artifactPath}`)
      try {
        await this.persistCreatedJob(tx, jobInput, source)
      } catch (error) {
        this.queuedByDocument.delete(`${workspaceId}\u0000${input.artifactPath}`)
        throw error
      }
    })

    const job = await this.get(jobId)
    if (!job) throw new Error('Loop job was created but could not be loaded.')
    if (schedule.kind === 'now') {
      this.enqueueDocument(job)
      return { job, scheduled: false }
    }
    this.getScheduler().sync(job)
    return { job, scheduled: true }
  }

  async list(status?: LoopStatus | 'any'): Promise<LoopJob[]> {
    return withTx(this.dbPath, async (tx) => {
      return listLoopJobs(tx, { workspaceId: this.deps.workspaceId, status })
    })
  }

  async get(id: string): Promise<LoopJob | null> {
    return withTx(this.dbPath, async (tx) => {
      const job = await getLoopJob(tx, id)
      return job?.workspaceId === this.deps.workspaceId ? job : null
    })
  }

  async events(id: string, after = 0) {
    return withTx(this.dbPath, async (tx) => {
      await this.requireOwnedJob(tx, id)
      return readEvents(tx, id, after)
    })
  }

  async draft(id: string): Promise<{
    content: string
    base: string
    currentSource: string
    path: string
    currentSourceHash: string
    previewContent: string
    stale: boolean
    conflicts: number
    invalidDraft: boolean
    historical: boolean
  } | null> {
    return withTx(this.dbPath, async (tx) => {
      const job = await this.requireOwnedJob(tx, id)
      const draftPath = this.draftPath(job)
      const basePath = resolve(this.deps.workspaceDir, '.work', 'loops', id, 'base.md')
      const [content, base] = await Promise.all([
        readFile(draftPath, 'utf8').catch(() => null),
        readFile(basePath, 'utf8').catch(() => null),
      ])
      // For accepted or rejected jobs the working draft tree is removed. Fall
      // back to the proposedDraft text persisted in handback.json so the Draft
      // tab can still show what was proposed.
      let historical = false
      let sourceContent = content
      if (sourceContent == null) {
        const handbackRaw = await readFile(resolve(this.deps.workspaceDir, '.work', 'loops', id, 'handback.json'), 'utf8').catch(() => null)
        let proposedDraft: string | null = null
        if (handbackRaw) {
          try { proposedDraft = (JSON.parse(handbackRaw) as { proposedDraft?: string }).proposedDraft ?? null } catch { proposedDraft = null }
        }
        if (proposedDraft == null) return null
        sourceContent = proposedDraft
        historical = true
      }
      if (base == null) return null
      const sourcePath = await this.resolveArtifact(job.artifactPath)
      const currentSource = await readFile(sourcePath, 'utf8')
      let merge: { merged: string[]; conflicts: number; hunks: unknown[] }
      let invalidDraft = false
      try {
        const result = mergeDraftIntoSource(base, sourceContent, currentSource)
        merge = result
      } catch {
        // The draft fails validation (empty or mass-deleting). Don't block the
        // draft tab — return the raw content so the author can review and reject.
        invalidDraft = true
        merge = { merged: [], conflicts: 0, hunks: [] }
      }
      return {
        content: sourceContent,
        base,
        currentSource,
        path: `.work/drafts/${id}/${job.artifactPath}`,
        currentSourceHash: contentHash(currentSource),
        previewContent: invalidDraft ? sourceContent : withTrailingNewline(merge.merged.join('\n\n'), currentSource),
        stale: contentHash(currentSource) !== job.sourceHash,
        conflicts: merge.conflicts,
        invalidDraft,
        historical,
      }
    })
  }

  async handback(id: string): Promise<Record<string, unknown> | null> {
    return withTx(this.dbPath, async (tx) => {
      await this.requireOwnedJob(tx, id)
      try {
        const content = await readFile(resolve(this.deps.workspaceDir, '.work', 'loops', id, 'handback.json'), 'utf8').catch(() => null)
        if (!content) return null
        const value: unknown = JSON.parse(content)
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
      } catch (error) {
        if (error instanceof SyntaxError) return null
        throw error
      }
    })
  }

  async accept(id: string, expectedSourceHash: string): Promise<DraftMergeResult> {
    return withTx(this.dbPath, async (tx) => {
      const job = await this.requireOwnedJob(tx, id)
      if (job.status !== 'ready') throw new Error('Only a ready loop draft can be accepted.')
      const sourcePath = await this.resolveArtifact(job.artifactPath)
      const currentSource = await readFile(sourcePath, 'utf8')
      const currentSourceHash = contentHash(currentSource)
      if (expectedSourceHash !== job.sourceHash) {
        const preview = mergeDraftIntoSource(
          await readFile(resolve(this.deps.workspaceDir, '.work', 'loops', id, 'base.md'), 'utf8'),
          await readFile(this.draftPath(job), 'utf8'),
          currentSource,
        )
        return {
          merged: applyAccept(preview, false),
          conflicts: preview.conflicts,
          status: 'stale',
          hunks: preview.hunks,
          currentSourceHash,
        }
      }
      const draftPath = this.draftPath(job)
      const basePath = resolve(this.deps.workspaceDir, '.work', 'loops', id, 'base.md')
      const sourceChanged = contentHash(currentSource) !== job.sourceHash || expectedSourceHash !== job.sourceHash
      const [draftContent, baseContent] = await Promise.all([
        readFile(draftPath, 'utf8'),
        readFile(basePath, 'utf8'),
      ])
      const merge = mergeDraftIntoSource(baseContent, draftContent, currentSource)
      if (merge.conflicts > 0) {
        return { merged: withTrailingNewline(applyAccept(merge, false), currentSource), conflicts: merge.conflicts, status: 'conflict', hunks: merge.hunks }
      }

      const acceptedContent = withTrailingNewline(merge.merged.join('\n\n'), currentSource)
      if (sourceChanged) {
        return { merged: acceptedContent, conflicts: 0, status: 'stale', hunks: merge.hunks, currentSourceHash }
      }
      await writeFile(sourcePath, acceptedContent, 'utf8')
      if (!await transitionOwnedJob(tx, this.deps.workspaceId, { id, from: 'ready', to: 'accepted', set: { finished_at: this.now().toISOString() } })) {
        throw new Error('Loop changed while accepting the draft.')
      }
      await rm(resolve(this.deps.workspaceDir, '.work', 'drafts', id), { recursive: true, force: true })
      return { merged: acceptedContent, conflicts: 0, status: 'merged', hunks: merge.hunks }
    })
  }

  async acceptCurrent(id: string): Promise<DraftMergeResult> {
    const job = await this.get(id)
    if (!job) return { merged: '', conflicts: 0, status: 'missing', hunks: [] }
    return this.accept(id, job.sourceHash)
  }

  async confirmAccept(id: string, expectedCurrentHash: string): Promise<DraftMergeResult> {
    return withTx(this.dbPath, async (tx) => {
      const job = await this.requireOwnedJob(tx, id)
      if (job.status !== 'ready') throw new Error('Only a ready loop draft can be accepted.')
      const sourcePath = await this.resolveArtifact(job.artifactPath)
      let currentSource = await readFile(sourcePath, 'utf8')
      let currentSourceHash = contentHash(currentSource)
      if (currentSourceHash !== expectedCurrentHash) {
        return this.stalePreview(job, currentSource, currentSourceHash)
      }
      const [draftContent, baseContent] = await Promise.all([
        readFile(this.draftPath(job), 'utf8'),
        readFile(resolve(this.deps.workspaceDir, '.work', 'loops', id, 'base.md'), 'utf8'),
      ])
      const merge = mergeDraftIntoSource(baseContent, draftContent, currentSource)
      if (merge.conflicts > 0) {
        return { merged: withTrailingNewline(applyAccept(merge, false), currentSource), conflicts: merge.conflicts, status: 'conflict', hunks: merge.hunks }
      }
      const mergedContent = withTrailingNewline(merge.merged.join('\n\n'), currentSource)
      currentSource = await readFile(sourcePath, 'utf8')
      currentSourceHash = contentHash(currentSource)
      if (currentSourceHash !== expectedCurrentHash) return this.stalePreview(job, currentSource, currentSourceHash)
      await writeFile(sourcePath, mergedContent, 'utf8')
      const accepted = await transitionOwnedJob(tx, this.deps.workspaceId, { id, from: 'ready', to: 'accepted', set: { finished_at: this.now().toISOString() } })
      if (!accepted) throw new Error('Loop changed while accepting the draft.')
      await rm(resolve(this.deps.workspaceDir, '.work', 'drafts', id), { recursive: true, force: true })
      return { merged: mergedContent, conflicts: 0, status: 'merged', hunks: merge.hunks }
    })
  }

  private async stalePreview(job: LoopJob, currentSource: string, currentSourceHash: string): Promise<DraftMergeResult> {
    const [draftContent, baseContent] = await Promise.all([
      readFile(this.draftPath(job), 'utf8'),
      readFile(resolve(this.deps.workspaceDir, '.work', 'loops', job.id, 'base.md'), 'utf8'),
    ])
    const merge = mergeDraftIntoSource(baseContent, draftContent, currentSource)
    return {
      merged: withTrailingNewline(applyAccept(merge, false), currentSource),
      conflicts: merge.conflicts,
      status: 'stale',
      hunks: merge.hunks,
      currentSourceHash,
    }
  }

  async previewAccept(id: string): Promise<DraftMergeResult> {
    return withTx(this.dbPath, async (tx) => {
      const job = await this.requireOwnedJob(tx, id)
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
        merged: withTrailingNewline(applyAccept(merge, false), currentSource),
        conflicts: merge.conflicts,
        status: merge.conflicts > 0 ? 'conflict' : 'merged',
        hunks: merge.hunks,
      }
    })
  }

  async reject(id: string): Promise<void> {
    await withTx(this.dbPath, async (tx) => {
      const job = await this.requireOwnedJob(tx, id)
      if (job.status !== 'ready' && job.status !== 'needs_input' && job.status !== 'failed') {
        throw new Error(`Cannot reject a loop while it is ${job.status}.`)
      }
      await rm(resolve(this.deps.workspaceDir, '.work', 'drafts', id), { recursive: true, force: true })
      if (!await transitionOwnedJob(tx, this.deps.workspaceId, { id, from: job.status, to: 'rejected', set: { finished_at: this.now().toISOString() } })) {
        throw new Error('Loop changed while rejecting the draft.')
      }
    })
  }

  async cancel(id: string): Promise<void> {
    await withTx(this.dbPath, async (tx) => {
      const job = await this.requireOwnedJob(tx, id)
      if (job.status === 'accepted' || job.status === 'rejected' || job.status === 'cancelled') return
      if (!await transitionOwnedJob(tx, this.deps.workspaceId, { id, from: job.status, to: 'cancelled', set: { stop_reason: 'author_cancelled' } })) return
      this.activeRuns.get(id)?.abort()
      this.activeRuns.delete(id)
      this.schedulerInstance?.cancel(id)
    })
  }

  async retryJob(id: string): Promise<LoopJob> {
    return withTx(this.dbPath, async (tx) => {
      const job = await this.requireOwnedJob(tx, id)
      if (!['failed', 'missed', 'cancelled'].includes(job.status)) {
        throw new Error(`Cannot retry a loop while it is ${job.status}.`)
      }
      const queued = await retryLoopJob(tx, id, this.deps.workspaceId, job.status, this.now().toISOString())
      if (!queued) throw new Error('Loop changed while retrying; refresh and try again.')
      await recordAttempt(tx, {
        id: `${id}-attempt-${queued.attemptCount + 1}`,
        loopId: id,
        attemptNo: queued.attemptCount + 1,
        startedAt: this.now().toISOString(),
        outcome: 'retry_queued',
      })
      if (queued.status === 'queued') this.enqueueDocument({ ...queued, status: job.status })
      return queued
    })
  }

  async resume(id: string, answer: string): Promise<LoopJob> {
    if (!answer.trim()) throw new Error('An answer is required to resume the loop.')
    return withTx(this.dbPath, async (tx) => {
      const job = await this.requireOwnedJob(tx, id)
      if (job.status !== 'needs_input') throw new Error('This loop is not waiting for input.')
      const config = safeJson(job.configJson)
      config.resumeAnswer = answer
      const resumed = await transitionOwnedJob(tx, this.deps.workspaceId, { id, from: 'needs_input', to: 'queued', set: { config_json: JSON.stringify(config) } })
      if (!resumed) throw new Error('Loop changed while resuming; refresh and try again.')
      const queuedJob = await getLoopJob(tx, id)
      if (!queuedJob) throw new Error('Loop disappeared while resuming.')
      this.startInBackground(id, queuedJob)
      return queuedJob
    })
  }

  async reschedule(id: string, at: string, timezone: string): Promise<LoopJob> {
    return withTx(this.dbPath, async (tx) => {
      const job = await this.requireOwnedJob(tx, id)
      if (job.status !== 'scheduled') throw new Error('Only scheduled loops can be rescheduled.')
      const cronExpr = dateTimeToCron(at, timezone)
      await tx.run(
        `UPDATE loop_jobs SET schedule_kind='once', cron_expr=?, timezone=?, next_run_at=?, updated_at=? WHERE id=?`,
        cronExpr, timezone, at, this.now().toISOString(), id,
      )
      const updated = await getLoopJob(tx, id)
      if (!updated) throw new Error('Loop disappeared while rescheduling.')
      this.getScheduler().sync(updated)
      return updated
    })
  }

  async run(id: string, claimedJob?: LoopJob): Promise<void> {
    if (this.activeRuns.has(id)) throw new Error('This writing loop is already running.')
    const job = claimedJob ?? await this.get(id)
    if (!job) throw new Error('Writing loop not found.')
    const controller = new AbortController()
    this.activeRuns.set(id, controller)
    try {
      // Record the attempt and bump the counter in one short transaction, then
      // hand off to the runner. The runner's store methods each open their own
      // short transactions, so LLM calls never hold the database queue.
      await withTx(this.dbPath, async (tx) => {
        const attemptNo = job.attemptCount + 1
        await recordAttempt(tx, {
          id: `${id}-attempt-${attemptNo}-${randomUUID()}`,
          loopId: id,
          attemptNo,
          scheduledFor: job.scheduleKind === 'once' ? job.nextRunAt : null,
          startedAt: this.now().toISOString(),
          outcome: 'started',
        })
        await tx.run('UPDATE loop_jobs SET attempt_count=? WHERE id=? AND workspace_id=? AND status=?', attemptNo, id, this.deps.workspaceId, job.status)
      })
      const runner = this.makeRunner()
      try {
        await runner.runJob(job, controller.signal)
      } catch (error) {
        await withTx(this.dbPath, async (tx) => {
          const currentJob = await getLoopJob(tx, id)
          if (currentJob?.status === 'running') {
            await transitionOwnedJob(tx, this.deps.workspaceId, {
              id,
              from: 'running',
              to: 'failed',
              set: { stop_reason: error instanceof Error ? error.message : String(error) },
            })
          }
        })
        throw error
      }
    } finally {
      this.activeRuns.delete(id)
    }
  }

  async waitForBackgroundRuns(): Promise<void> {
    await Promise.allSettled(this.backgroundRuns.values())
  }

  async processDueScheduled(): Promise<void> {
    if (this.activeRuns.size > 0) return
    await withTx(this.dbPath, async (tx) => {
      const rows = await tx.all<{ id: string }>(
        "SELECT id FROM loop_jobs WHERE workspace_id=? AND status IN ('scheduled','missed') AND (next_run_at<=? OR next_run_at IS NULL) ORDER BY next_run_at ASC LIMIT 1",
        this.deps.workspaceId,
        this.now().toISOString(),
      )
      const claimed = rows[0] ? await claimJob(tx, rows[0].id, this.deps.workspaceId, this.now().toISOString()) : null
      if (claimed) this.startInBackground(claimed.id, claimed)
    })
  }

  private startInBackground(id: string, job?: LoopJob): Promise<void> {
    const running = this.backgroundRuns.get(id)
    if (running) return running
    const task = Promise.resolve()
      .then(() => this.run(id, job))
      .finally(() => {
        this.backgroundRuns.delete(id)
      })
    void task.catch((error) => console.error(`Writing loop ${id} failed:`, error))
    this.backgroundRuns.set(id, task)
    return task
  }

  async startScheduler(): Promise<void> {
    if (this.schedulerStarted) return
    this.schedulerStarted = true
    await this.recoverInterruptedRuns()
    const scheduler = this.getScheduler()
    await scheduler.start()
    await scheduler.reconcileMissed()
    this.dueCheckTimer = setInterval(() => {
      void scheduler.checkDue().catch((error) => console.error('Writing loop schedule check failed:', error))
    }, SCHEDULER_POLL_INTERVAL_MS)
  }

  private async recoverInterruptedRuns(): Promise<void> {
    const jobs = await this.list('any')
    const runningJob = jobs.some((job) => job.status === 'running')
    const queuedJobs = jobs.filter((job) => job.status === 'queued')
    const orderedQueued = queuedJobs.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    if (!runningJob && orderedQueued.length > 0) this.enqueueDocument(orderedQueued[0])

    const dueJobs = jobs.filter((job) => job.status === 'scheduled' && job.nextRunAt && new Date(job.nextRunAt).getTime() <= this.now().getTime())
    const oldestDue = dueJobs.sort((left, right) => (left.nextRunAt ?? '').localeCompare(right.nextRunAt ?? ''))[0]
    if (!runningJob && oldestDue) {
      await withTx(this.dbPath, async (tx) => {
        const claimed = await claimJob(tx, oldestDue.id, this.deps.workspaceId, this.now().toISOString())
        if (claimed) this.enqueueDocument(claimed)
      })
    }

    for (const job of jobs) {
      if (job.status === 'running') {
        await withTx(this.dbPath, async (tx) => {
          await transitionOwnedJob(tx, this.deps.workspaceId, {
            id: job.id,
            from: 'running',
            to: 'failed',
            set: { stop_reason: 'server_restarted_during_run' },
          })
        })
        continue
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
        return withTx(this.dbPath, async (tx) => {
          const rows = await tx.all<{ id: string }>(
            "SELECT id FROM loop_jobs WHERE workspace_id = ? AND status='scheduled' AND next_run_at IS NOT NULL ORDER BY next_run_at",
            this.deps.workspaceId,
          )
          const jobs: LoopJob[] = []
          for (const row of rows) {
            const job = await getLoopJob(tx, row.id)
            if (job) jobs.push(job)
          }
          return jobs
        })
      },
      concurrency: () => 1,
      nowIso: () => this.now().toISOString(),
      nowMs: () => this.now().getTime(),
      fire: async (job) => {
        await this.claimAndRun(job.id, this.now().toISOString())
      },
    })
    return this.schedulerInstance
  }

  private async claimAndRun(id: string, at: string): Promise<void> {
    if (this.activeRuns.size > 0) return
    await withTx(this.dbPath, async (tx) => {
      const claimed = await claimJob(tx, id, this.deps.workspaceId, at)
      if (claimed) await this.startInBackground(claimed.id, claimed)
    })
  }

  async stopScheduler(): Promise<void> {
    if (this.dueCheckTimer) clearInterval(this.dueCheckTimer)
    this.dueCheckTimer = null
    this.schedulerInstance?.stopAll()
    this.schedulerStarted = false
  }

  async close(): Promise<void> {
    await closeLoopDbs()
  }

  private draftPath(job: LoopJob): string {
    return resolve(this.deps.workspaceDir, '.work', 'drafts', job.id, job.artifactPath)
  }

  private async resolveArtifact(artifactPath: string): Promise<string> {
    if (!artifactPath || isHiddenArtifactPath(artifactPath) || artifactPath.startsWith('/') || artifactPath.includes('..')) {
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

  private async requireOwnedJob(tx: import('./loop-store.server').LoopTx, id: string): Promise<LoopJob> {
    const job = await getLoopJob(tx, id)
    if (!job || job.workspaceId !== this.deps.workspaceId) throw new Error('Writing loop not found.')
    return job
  }

  private makeRunner(): LoopRunner {
    const dbPath = this.dbPath
    const workspaceId = this.deps.workspaceId
    const store = {
      getJob: (id: string) => withTx(dbPath, async (tx) => getLoopJob(tx, id)),
      transitionJob: (input: { id: string; from: string; to: string; set?: Record<string, unknown>; now?: string }) =>
        withTx(dbPath, async (tx) => transitionOwnedJob(tx, workspaceId, input)),
      appendEvent: (loopId: string, type: string, payload: Record<string, unknown>) =>
        withTx(dbPath, async (tx) => appendEvent(tx, loopId, type, payload)),
      recordSpawn: (input: Record<string, unknown>) => withTx(dbPath, async (tx) => recordSpawn(tx, input as never)),
      recordFinding: (input: Record<string, unknown>) => withTx(dbPath, async (tx) => recordFinding(tx, input as never)),
      recordAttempt: (input: Record<string, unknown>) => withTx(dbPath, async (tx) => recordAttempt(tx, input as never)),
    }

    return new LoopRunner({
      workspaceDir: this.deps.workspaceDir,
      llm: this.deps.llm,
      modelRef: this.deps.modelRef,
      promptDir: this.deps.promptDir,
      store,
      rag: this.deps.rag,
    })
  }
}

function safeJson(input: string | null): Record<string, unknown> {
  if (!input) return {}
  try {
    const value: unknown = JSON.parse(input)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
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
