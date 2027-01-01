// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openLoopStoreSession, appendEvent } from './loop-store.server'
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
  await service.scheduler().stopAll()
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

  it('settles an immediate run before the service is closed', async () => {
    const { job, scheduled } = await service.create({ artifactPath: 'chapters/01.md', brief: 'Review the chapter.' })
    expect(scheduled).toBe(false)
    await service.waitForBackgroundRuns()
    expect(await service.get(job.id)).toMatchObject({ status: 'ready' })
    expect(await readFile(join(workspaceDir, '.work', 'loops', job.id, 'handback.json'), 'utf8')).toContain('roundsCompleted')
  })

  it('rehydrates and fires an overdue persisted one-shot schedule on start', async () => {
    const { job } = await service.create({
      artifactPath: 'chapters/01.md',
      brief: 'Run after service restart.',
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z', timezone: 'UTC' },
    })
    service.scheduler().stopAll()
    const store = await openLoopStoreSession(dbPath)
    try {
      await store.run('UPDATE loop_jobs SET next_run_at=? WHERE id=?', '2026-12-30T23:59:00Z', job.id)
    } finally {
      await store.close()
    }
    const restartedService = new LoopService({
      workspaceDir,
      workspaceId: 'workspace-test',
      dbPath,
      llm: async () => ({ text: 'unused' }),
      modelRef: () => undefined,
      now: () => new Date('2027-01-01T00:00:00Z'),
    })
    await restartedService.startScheduler()
    await restartedService.waitForBackgroundRuns()
    expect((await restartedService.get(job.id))?.status).toBe('ready')
    restartedService.scheduler().stopAll()
  })

  it('converts interrupted running jobs to failed during restart recovery', async () => {
    const { job } = await service.create({
      artifactPath: 'chapters/01.md',
      brief: 'Was interrupted.',
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z', timezone: 'UTC' },
    })
    service.scheduler().stopAll()
    const store = await openLoopStoreSession(dbPath)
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

  it('prevents a second active loop for the same artifact', async () => {
    await service.create({ artifactPath: 'chapters/01.md', brief: 'first' })
    await expect(service.create({ artifactPath: 'chapters/01.md', brief: 'second' })).rejects.toThrow(/already exists/)
  })

  it('lists jobs in the service workspace only', async () => {
    const { job } = await service.create({ artifactPath: 'chapters/01.md', brief: 'first' })
    await service.waitForBackgroundRuns()
    expect((await service.list()).map((item) => item.id)).toContain(job.id)
  })

  it('serializes append operations so an SSE reader sees active-run events', async () => {
    const { job } = await service.create({
      artifactPath: 'chapters/01.md',
      brief: 'Run and stream events.',
      schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' },
    })
    const store = await openLoopStoreSession(dbPath)
    try {
      await appendEvent(store, job.id, 'round_started', { round: 1 })
      await appendEvent(store, job.id, 'handback', { stop: 'round_cap' })
    } finally {
      await store.close()
    }
    const events = await service.events(job.id, 0)
    expect(events.map((event) => event.type)).toEqual(['round_started', 'handback'])
    expect(events.map((event) => event.seq)).toEqual([1, 2])
  })

  it('can read a ready draft, merge it over source changes, and reject it', async () => {
    const { job } = await service.create({ artifactPath: 'chapters/01.md', brief: 'revise', schedule: { kind: 'once', at: '2027-01-02T00:00:00Z' } })
    await service.scheduler().stopAll()
    const store = await openLoopStoreSession(dbPath)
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

    const confirmed = await service.confirmAccept(job.id, contentHash(current))
    expect(confirmed.status).toBe('merged')
    expect(await readFile(join(workspaceDir, 'chapters', '01.md'), 'utf8')).toContain('AI revised paragraph')

    const second = await service.create({ artifactPath: 'chapters/01.md', brief: 'another', schedule: { kind: 'once', at: '2027-01-03T00:00:00Z' } })
    await service.scheduler().stopAll()
    const store2 = await openLoopStoreSession(dbPath)
    try { await store2.run("UPDATE loop_jobs SET status='ready' WHERE id=?", second.job.id) } finally { await store2.close() }
    await service.reject(second.job.id)
    expect(await service.draft(second.job.id)).toBeNull()
  })
})
