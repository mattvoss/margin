// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openLoopStore, appendEvent, withTx, closeLoopDbs } from './loop-store.server'
import { contentHash } from './accept.server'
import { LoopService } from './service.server'

let root: string
let workspaceDir: string
let dbPath: string
let service: LoopService

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'margin-loop-service-'))
  workspaceDir = join(root, 'workspace')
  dbPath = join(root, 'loops.duckdb')
  await mkdir(join(workspaceDir, 'chapters'), { recursive: true })
  await writeFile(join(workspaceDir, 'chapters', '01.md'), '# Chapter\n\nBase paragraph.\n')
  await writeFile(join(workspaceDir, 'chapters', '02.md'), '# Chapter Two\n\nBase paragraph.\n')
  service = new LoopService({
    workspaceDir,
    workspaceId: 'workspace-test',
    dbPath,
    llm: async () => ({ text: 'unused' }),
    modelRef: () => undefined,
    now: () => new Date('2027-01-01T00:00:00Z'),
  })
})
afterEach(async () => {
  await service.stopScheduler()
  await closeLoopDbs()
  await rm(root, { recursive: true, force: true })
})

describe('LoopService', () => {
  it('creates a queued loop from a visible markdown artifact and saves its base snapshot', async () => {
    const { job, scheduled } = await service.create({ artifactPath: 'chapters/01.md', brief: 'Clarify the opening.', schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' } })
    expect(job.status).toBe('scheduled')
    expect(job.workspaceId).toBe('workspace-test')
    expect(scheduled).toBe(true)
    expect(await readFile(join(workspaceDir, '.work', 'loops', job.id, 'base.md'), 'utf8')).toContain('Base paragraph')
    expect(await readFile(join(workspaceDir, '.gitignore'), 'utf8')).toContain('.work/')
  })

  it('persists per-role model overrides on the loop job', async () => {
    const { job } = await service.create({
      artifactPath: 'chapters/01.md',
      brief: 'Use a dedicated reviewer.',
      roleModelRefs: { critic: 'endpoint:reviewer' },
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' },
    })

    expect(job.modelRefs).toEqual({ critic: 'endpoint:reviewer' })
  })

  it('rejects unsaved editor content before creating any loop artifacts', async () => {
    await expect(service.create({
      artifactPath: 'chapters/01.md',
      brief: 'Start from saved content only.',
      unsavedChanges: true,
    })).rejects.toThrow(/save or discard/i)
    expect(await service.list()).toHaveLength(0)
  })


  it('persists handback data for an initial needs-input pause', async () => {
    const pausingService = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-test',
      dbPath,
      llm: async () => ({ text: JSON.stringify({ status: 'needs_input', question: 'Should the reveal remain off-page?', options: ['Yes', 'No'] }) }),
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    const { job } = await pausingService.create({ artifactPath: 'chapters/01.md', brief: 'Clarify the reveal.' })
    await pausingService.waitForBackgroundRuns()

    expect(await pausingService.get(job.id)).toMatchObject({ status: 'needs_input' })
    expect(await pausingService.handback(job.id)).toMatchObject({ needsInput: { question: 'Should the reveal remain off-page?' } })
    await pausingService.stopScheduler()
  })

  it('pauses when the model signals needs-input via a tool call with no final JSON', async () => {
    const toolOnlyService = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-tool-only',
      dbPath,
      llm: async () => ({ text: '', toolCalls: [{ toolName: 'set_needs_input', input: { question: 'Which direction should the story take?', options: ['Horror', 'Comedy', 'Drama', 'Sci-Fi'] } }] }),
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    const { job } = await toolOnlyService.create({ artifactPath: 'chapters/01.md', brief: 'Empty brief; pause via tool call only.' })
    await toolOnlyService.waitForBackgroundRuns()

    expect(await toolOnlyService.get(job.id)).toMatchObject({ status: 'needs_input' })
    expect(await toolOnlyService.handback(job.id)).toMatchObject({ needsInput: { question: 'Which direction should the story take?' } })
    await toolOnlyService.stopScheduler()
  })

  it('settles an immediate run before the service is closed', async () => {
    const writerService = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-test',
      dbPath,
      llm: async () => ({ text: 'This is the improved draft of the chapter.\n' }),
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    const { job, scheduled } = await writerService.create({ artifactPath: 'chapters/01.md', brief: 'Review the chapter.' })
    expect(scheduled).toBe(false)
    await writerService.waitForBackgroundRuns()
    expect(await writerService.get(job.id)).toMatchObject({ status: 'ready' })
    expect(await readFile(join(workspaceDir, '.work', 'loops', job.id, 'handback.json'), 'utf8')).toContain('roundsCompleted')
  })

  it('rehydrates and fires an overdue persisted one-shot schedule on start', async () => {
    const writerService = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-test',
      dbPath,
      llm: async () => ({ text: 'This is the improved draft of the chapter.\n' }),
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    const { job } = await writerService.create({
      artifactPath: 'chapters/01.md',
      brief: 'Run after service restart.',
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z', timezone: 'UTC' },
    })
    writerService.scheduler().stopAll()
    const store = await openLoopStore(dbPath)
    try {
      await store.run('UPDATE loop_jobs SET next_run_at=? WHERE id=?', '2026-12-30T23:59:00Z', job.id)
    } finally {
      await store.close()
    }
    const restartedService = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-test',
      dbPath,
      llm: async () => ({ text: 'This is the improved draft of the chapter.\n' }),
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    await restartedService.startScheduler()
    await restartedService.waitForBackgroundRuns()
    expect((await restartedService.get(job.id))?.status).toBe('ready')
    restartedService.scheduler().stopAll()
  })

  it('does not claim a future one-shot early during a periodic due check', async () => {
    const { job } = await service.create({
      artifactPath: 'chapters/01.md',
      brief: 'Future schedule stays scheduled.',
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z', timezone: 'UTC' },
    })
    await service.processDueScheduled()

    expect((await service.get(job.id))?.status).toBe('scheduled')
  })

  it('converts interrupted running jobs to failed during restart recovery', async () => {
    const { job } = await service.create({
      artifactPath: 'chapters/01.md',
      brief: 'Was interrupted.',
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z', timezone: 'UTC' },
    })
    service.scheduler().stopAll()
    const store = await openLoopStore(dbPath)
    try {
      await store.run("UPDATE loop_jobs SET status='running' WHERE id=?", job.id)
    } finally {
      await store.close()
    }
    await service.startScheduler()
    const recovered = await service.get(job.id)
    expect(recovered?.status).toBe('failed')
    expect(recovered?.stopReason).toBe('server_restarted_during_run')
    service.scheduler().stopAll()
  })

  it('rejects hidden, escaping, missing, and non-markdown targets', async () => {
    await expect(service.create({ artifactPath: '.secrets.md', brief: 'x' })).rejects.toThrow()
    await expect(service.create({ artifactPath: '../outside.md', brief: 'x' })).rejects.toThrow()
    await expect(service.create({ artifactPath: 'chapters/no.md', brief: 'x' })).rejects.toThrow()
    await expect(service.create({ artifactPath: 'chapters/01.txt', brief: 'x' })).rejects.toThrow()
  })

  it('rejects symlink artifacts that resolve outside the workspace', async () => {
    const outside = join(root, 'outside.md')
    await writeFile(outside, '# Private')
    const link = join(workspaceDir, 'chapters', 'external.md')
    await import('node:fs/promises').then(({ symlink }) => symlink(outside, link))
    await expect(service.create({ artifactPath: 'chapters/external.md', brief: 'Do not read outside workspace.' })).rejects.toThrow()
  })

  it('prevents a second active loop for the same artifact', async () => {
    const first = await service.create({ artifactPath: 'chapters/01.md', brief: 'first', schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' } })
    const second = await service.create({ artifactPath: 'chapters/02.md', brief: 'different artifact', schedule: { kind: 'once', at: '2027-01-03T00:00:00Z' } })
    expect(second.job.id).not.toBe(first.job.id)
    await expect(service.create({ artifactPath: 'chapters/01.md', brief: 'second', schedule: { kind: 'once', at: '2027-01-04T00:00:00Z' } })).rejects.toThrow(/already exists/)
  })

  it('atomically arbitrates concurrent creates for the same artifact', async () => {
    const scheduledCreate = (brief: string) => service.create({
      artifactPath: 'chapters/01.md',
      brief,
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' },
    })
    const results = await Promise.allSettled([scheduledCreate('First request.'), scheduledCreate('Concurrent request.')])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
  })

  it('rejects a loop when the open editor has unsaved content', async () => {
    await expect(service.create({
      artifactPath: 'chapters/01.md',
      brief: 'Must start from the current saved artifact.',
      unsavedChanges: true,
    })).rejects.toThrow(/save or discard/i)
  })

  it('lists jobs in the service workspace only', async () => {
    const { job } = await service.create({ artifactPath: 'chapters/01.md', brief: 'first' })
    await service.waitForBackgroundRuns()
    expect((await service.list()).map((item) => item.id)).toContain(job.id)
  })

  it('does not expose a job owned by another workspace through direct lookup', async () => {
    const otherWorkspace = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-other',
      dbPath,
      llm: async () => ({ text: 'unused' }),
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    const { job } = await otherWorkspace.create({
      artifactPath: 'chapters/01.md',
      brief: 'Private to another workspace.',
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' },
    })

    expect(await service.get(job.id)).toBeNull()
    otherWorkspace.scheduler().stopAll()
  })

  it('does not claim due jobs owned by another workspace during recovery', async () => {
    const otherWorkspace = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-other',
      dbPath,
      llm: async () => ({ text: 'unused' }),
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    const { job } = await otherWorkspace.create({
      artifactPath: 'chapters/01.md',
      brief: 'Belongs to a different browser workspace.',
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' },
    })
    otherWorkspace.scheduler().stopAll()
    const store = await openLoopStore(dbPath)
    try {
      await store.run('UPDATE loop_jobs SET next_run_at=? WHERE id=?', '2026-12-30T23:59:00Z', job.id)
    } finally {
      await store.close()
    }

    await service.startScheduler()
    await service.waitForBackgroundRuns()

    expect((await otherWorkspace.get(job.id))?.status).toBe('scheduled')
    otherWorkspace.scheduler().stopAll()
  })

  it('serializes append operations so an SSE reader sees active-run events', async () => {
    const { job } = await service.create({
      artifactPath: 'chapters/01.md',
      brief: 'Run and stream events.',
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' },
    })
    await withTx(dbPath, async (tx) => {
      await appendEvent(tx, job.id, 'round_started', { round: 1 })
      await appendEvent(tx, job.id, 'handback', { stop: 'round_cap' })
    })
    const events = await service.events(job.id, 0)
    expect(events.map((event) => event.type)).toEqual(['round_started', 'handback'])
    expect(events.map((event) => event.seq)).toEqual([1, 2])
  })


  it('does not block reads while a run is in progress (concurrency regression)', async () => {
    // LLM that never resolves on its own — simulates a long-running model call.
    let releaseLlm: () => void = () => {}
    const llmBlocked = new Promise((resolve) => { releaseLlm = () => resolve({ text: 'AI draft of the chapter that is longer than the base paragraph.' }) })
    const blockingService = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-test',
      dbPath,
      llm: () => llmBlocked as never,
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    const { job } = await blockingService.create({ artifactPath: 'chapters/01.md', brief: 'Block during run.' })
    // The run starts in the background; the LLM is blocked.
    // Wait for the run to reach 'running' status (the attempt record tx commits
    // before the LLM call, but after the transition).
    await new Promise((resolve) => setTimeout(resolve, 50))
    await new Promise((resolve) => setImmediate(resolve))

    // While the run is blocked on the LLM, reads must still resolve.
    const listResult = await Promise.race([
      blockingService.list(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('list() timed out')), 5000)),
    ])
    expect(listResult).toHaveLength(1)
    expect(['running']).toContain(listResult[0].status)

    const getResult = await Promise.race([
      blockingService.get(job.id),
      new Promise((_, reject) => setTimeout(() => reject(new Error('get() timed out')), 5000)),
    ])
    expect(getResult?.status).toBe('running')

    const eventsResult = await Promise.race([
      blockingService.events(job.id, 0),
      new Promise((_, reject) => setTimeout(() => reject(new Error('events() timed out')), 3000)),
    ])
    expect(Array.isArray(eventsResult)).toBe(true)

    // Release the LLM so the run completes and the service can close cleanly.
    releaseLlm()
    await blockingService.waitForBackgroundRuns()
    await blockingService.stopScheduler()
  })
  it('writes run events in seq order', async () => {
    const writerService = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-test',
      dbPath,
      llm: async () => ({ text: 'This is the improved draft of the chapter.\n' }),
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    const { job } = await writerService.create({ artifactPath: 'chapters/01.md', brief: 'Run with events.' })
    await writerService.waitForBackgroundRuns()
    const events = await writerService.events(job.id, 0)
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining([
      expect.stringMatching(/^status$/),
      'spawn_started',
      'spawn_done',
      'round_started',
    ]))
    // Verify seq is strictly increasing.
    for (let i = 1; i < events.length; i++) {
      expect(events[i].seq).toBeGreaterThan(events[i - 1].seq)
    }
    await writerService.stopScheduler()
  })

  it('does not start a second run while one is active', async () => {
    let releaseLlm: () => void = () => {}
    const llmBlocked = new Promise((resolve) => { releaseLlm = () => resolve({ text: 'AI draft of the chapter text here.\n' }) })
    const blockingService = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-test',
      dbPath,
      llm: () => llmBlocked as never,
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    const { job } = await blockingService.create({ artifactPath: 'chapters/01.md', brief: 'Block during run.' })
    await new Promise((resolve) => setTimeout(resolve, 50))

    // Starting a second run for the same job should throw.
    await expect(blockingService.run(job.id)).rejects.toThrow(/already running/i)

    releaseLlm()
    await blockingService.waitForBackgroundRuns()
    await blockingService.stopScheduler()
  })

  it('cancels an in-progress run', async () => {
    let releaseLlm: () => void = () => {}
    const llmBlocked = new Promise((resolve) => { releaseLlm = () => resolve({ text: 'AI draft of the chapter text here.\n' }) })
    const blockingService = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-test',
      dbPath,
      llm: () => llmBlocked as never,
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    const { job } = await blockingService.create({ artifactPath: 'chapters/01.md', brief: 'Cancel during run.' })
    await new Promise((resolve) => setTimeout(resolve, 50))

    await blockingService.cancel(job.id)
    expect((await blockingService.get(job.id))?.status).toBe('cancelled')

    // Release the LLM so the aborted run can clean up.
    releaseLlm()
    await blockingService.waitForBackgroundRuns()
    await blockingService.stopScheduler()
  })

  it('can read a ready draft, merge it over source changes, and reject it', async () => {
    const { job } = await service.create({ artifactPath: 'chapters/01.md', brief: 'revise', schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' } })
    await service.scheduler().stopAll()
    const store = await openLoopStore(dbPath)
    try {
      await store.run("UPDATE loop_jobs SET status='ready' WHERE id=?", job.id)
    } finally {
      await store.close()
    }
    const draftPath = join(workspaceDir, '.work', 'drafts', job.id, 'chapters', '01.md')
    await mkdir(join(workspaceDir, '.work', 'drafts', job.id, 'chapters'), { recursive: true })
    await writeFile(draftPath, '# Chapter\n\nAI revised paragraph.\n')
    const content = await service.draft(job.id)
    expect(content?.content).toContain('AI revised paragraph')
    const current = '# Chapter\n\nBase paragraph.\n\nUser addition.\n'
    await writeFile(join(workspaceDir, 'chapters', '01.md'), current)
    const stale = await service.accept(job.id, 'old-source-hash')
    expect(stale.status).toBe('stale')
    expect(stale.merged).toContain('User addition')
    expect(await readFile(join(workspaceDir, 'chapters', '01.md'), 'utf8')).toBe(current)

    const newerSource = `${current}\n\nAnother edit after preview.`
    await writeFile(join(workspaceDir, 'chapters', '01.md'), newerSource)
    const retryPreview = await service.confirmAccept(job.id, contentHash(current))
    expect(retryPreview.status).toBe('stale')
    expect(retryPreview.merged).toContain('Another edit after preview.')
    expect(await readFile(join(workspaceDir, 'chapters', '01.md'), 'utf8')).toBe(newerSource)

    const confirmed = await service.confirmAccept(job.id, contentHash(newerSource))
    expect(confirmed.status).toBe('merged')
    expect(await readFile(join(workspaceDir, 'chapters', '01.md'), 'utf8')).toContain('AI revised paragraph')

    const second = await service.create({ artifactPath: 'chapters/01.md', brief: 'another', schedule: { kind: 'once', at: '2027-01-03T00:00:00Z' } })
    await service.scheduler().stopAll()
    const store2 = await openLoopStore(dbPath)
    try { await store2.run("UPDATE loop_jobs SET status='ready' WHERE id=?", second.job.id) } finally { await store2.close() }
    await service.reject(second.job.id)
    expect(await service.draft(second.job.id)).toBeNull()
  })

  it('serves an invalid draft so the author can reject it', async () => {
    const { job } = await service.create({ artifactPath: 'chapters/01.md', brief: 'revise', schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' } })
    await service.scheduler().stopAll()
    const store = await openLoopStore(dbPath)
    try {
      await store.run("UPDATE loop_jobs SET status='ready' WHERE id=?", job.id)
    } finally {
      await store.close()
    }
    const draftPath = join(workspaceDir, '.work/drafts', job.id, 'chapters', '01.md')
    await mkdir(join(workspaceDir, '.work', 'drafts', job.id, 'chapters'), { recursive: true })
    // Write an empty draft that would fail assertDraftAcceptable.
    await writeFile(draftPath, '```json\n{"role":"writer","stopCondition":"proceed"}\n```')
    const content = await service.draft(job.id)
    expect(content).not.toBeNull()
    expect(content?.invalidDraft).toBe(true)
    // Accept still throws the draft_invalid error.
    await expect(service.accept(job.id, job.sourceHash)).rejects.toThrow(/draft_invalid/)
    // But reject succeeds.
    await expect(service.reject(job.id)).resolves.toBeUndefined()
  })

  it('shows the proposed draft for an accepted or rejected historical job', async () => {
    const { job } = await service.create({ artifactPath: 'chapters/01.md', brief: 'revise', schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' } })
    await service.scheduler().stopAll()
    const store = await openLoopStore(dbPath)
    try {
      await store.run("UPDATE loop_jobs SET status='ready' WHERE id=?", job.id)
    } finally {
      await store.close()
    }
    // Simulate a finished loop: handback.json carries proposedDraft, and the
    // working draft tree has been removed (as accept/reject do).
    const handbackDir = join(workspaceDir, '.work', 'loops', job.id)
    await mkdir(handbackDir, { recursive: true })
    await writeFile(join(handbackDir, 'base.md'), '# Chapter\n\nBase.\n')
    await writeFile(
      join(handbackDir, 'handback.json'),
      JSON.stringify({ artifactPath: job.artifactPath, artifactType: 'chapter', draftPath: '', stoppingReason: 'taste_only', roundsCompleted: 1, proposedDraft: '# Chapter\n\nProposed.\n' }),
    )
    await writeFile(join(workspaceDir, 'chapters', '01.md'), '# Chapter\n\nBase.\n')
    // No .work/drafts/<id>/ tree; draft() must fall back to proposedDraft.
    const content = await service.draft(job.id)
    expect(content).not.toBeNull()
    expect(content?.historical).toBe(true)
    expect(content?.content).toContain('Proposed.')
  })
})
