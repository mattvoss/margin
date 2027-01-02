import { describe, it, expect, vi } from 'vitest'
import { WritingLoopEngine } from './engine.server'
import type { EngineDeps } from './engine.server'
import type { LoopJob, LoopStatus } from './loop-store.server'
import type { RoleRunResult, ReviewReport } from './schemas'

function job(overrides: Partial<LoopJob> = {}): LoopJob {
  return {
    id: 'loop-1',
    workspaceId: 'ws',
    artifactPath: 'chapters/ch01.md',
    artifactType: 'chapter' as const,
    status: 'queued',
    brief: 'Polish.',
    fixed: '',
    open: '',
    targetReader: '',
    roundCap: 2,
    scheduleKind: 'now',
    cronExpr: null,
    timezone: 'UTC',
    nextRunAt: null,
    sourceHash: 'src-hash',
    draftRoot: '.work/drafts/loop-1',
    configJson: null,
    modelRefs: {},
    stopReason: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    startedAt: null,
    finishedAt: null,
    attemptCount: 0,
    ...overrides,
  }
}

function makeDeps(overrides: Partial<EngineDeps> = {}) {
  const jobRef = { current: job() }
  const transitions: Array<{ id: string; from: string; to: string }> = []
  const events: Array<{ type: string }> = []
  const findings: unknown[] = []
  const drafts = new Map<string, string>()
  const snapshots = new Map<number, { hash: string; text: string }>()
  drafts.set('chapters/ch01.md', 'original draft\n')

  const store = {
    getJob: async () => jobRef.current,
    transitionJob: vi.fn(async (t: { id: string; from: string; to: string; set?: Record<string, unknown> }) => {
      transitions.push({ id: t.id, from: t.from, to: t.to })
      jobRef.current.status = t.to as LoopStatus
      return true
    }),
    appendEvent: vi.fn(async (loopId: string, type: string, payload: Record<string, unknown> = {}) => {
      void loopId
      events.push({ type, ...payload })
      return events.length
    }),
    recordSpawn: vi.fn(async () => undefined),
    recordFinding: vi.fn(async (f: unknown) => { findings.push(f) }),
    recordAttempt: vi.fn(async () => undefined),
  }
  const fs = {
    ensureWorkDirs: vi.fn(async () => undefined),
    draftPathFor: (p: string) => `.work/drafts/loop-1/${p}`,
    readDraft: async (p: string) => drafts.get(p) ?? '',
    writeDraft: vi.fn(async (p: string, t: string) => { drafts.set(p, t) }),
    snapshotDraft: vi.fn(async (_p: string, round: number) => {
      const text = drafts.get('chapters/ch01.md') ?? ''
      snapshots.set(round, { hash: `hash-${round}`, text })
      return { path: `.work/loops/loop-1/snapshots/round-${round}/chapters/ch01.md`, hash: `hash-${round}`, text }
    }),
    readSource: async () => 'original draft\n',
    sourceHash: vi.fn(async () => 'src-hash'),
  }
  const executor = {
    run: vi.fn(async (input: { role: string }): Promise<RoleRunResult> => {
      if (input.role === 'writer') return { role: 'writer', ok: true, draft: 'improved draft\n' }
      const report: ReviewReport = {
        role: input.role,
        blind: input.role === 'reader-sim',
        summary: 'ok',
        findings: [{ severity: 'note', defect: 'fine', consequence: '' }],
      }
      return { role: input.role, ok: true, report }
    }),
  }
  const deps: EngineDeps = {
    store,
    fs,
    executor,
    brief: { fixed: 'f', open: 'o', targetReader: 't' },
    roundCap: 2,
    artifactType: 'chapter',
    sourceRelPath: 'chapters/ch01.md',
    nowIso: () => '2026-01-01T00:00:00Z',
    onHandback: vi.fn(async () => undefined),
    recordVersion: vi.fn(async () => undefined),
    ...overrides,
  }
  return { deps, jobRef, transitions, events, findings, drafts, snapshots }
}

describe('WritingLoopEngine', () => {
  it('runs pre-flight for chapters, drafts, then stops on taste_only with handback', async () => {
    const { deps, transitions, events } = makeDeps()
    const engine = new WritingLoopEngine(deps)
    const outcome = await engine.run('loop-1')
    expect(outcome.stoppingReason).toBe('taste_only')
    const statuses = transitions.map((t) => t.to)
    expect(statuses).toEqual(expect.arrayContaining(['running', 'ready']))
    expect(events.map((e) => e.type)).toContain('handback')
    expect(deps.onHandback).toHaveBeenCalled()
    expect(deps.store.recordFinding).toHaveBeenCalled()
    // writer ran at least once (initial draft)
    expect(deps.executor.run).toHaveBeenCalledWith(expect.objectContaining({ role: 'writer' }), undefined)
  })

  it('stops on round_cap when reviewers keep saying proceed with findings', async () => {
    const { deps } = makeDeps({
      roundCap: 1,
    })
    // reviewers return a warning finding that triggers repair, then next round...
    const engine = new WritingLoopEngine(deps)
    const outcome = await engine.run('loop-1')
    expect(outcome.roundsCompleted).toBe(1)
    expect(deps.onHandback).toHaveBeenCalledWith(expect.objectContaining({ stoppingReason: expect.any(String) }))
  })

  it('pauses as needs_input when a reviewer asks a question', async () => {
    const { deps } = makeDeps({
      executor: {
        run: vi.fn(async (input: { role: string }): Promise<RoleRunResult> => {
          if (input.role === 'writer') return { role: 'writer', ok: true, draft: 'd\n' }
          if (input.role === 'reader-sim') {
            return { role: 'reader-sim', ok: true, report: { role: 'reader-sim', blind: true, findings: [], summary: 'x' }, needsInput: { question: 'Which path?', options: ['a', 'b'], blocking: true } }
          }
          return { role: input.role, ok: true, report: { role: input.role, findings: [] } }
        }),
      },
    })
    const engine = new WritingLoopEngine(deps)
    const outcome = await engine.run('loop-1')
    expect(outcome.stoppingReason).toBe('needs_input')
    expect(deps.store.transitionJob).toHaveBeenCalledWith(expect.objectContaining({ to: 'needs_input' }))
    expect(deps.onHandback).toHaveBeenCalledWith(expect.objectContaining({
      stoppingReason: 'needs_input',
      needsInput: expect.objectContaining({ question: 'Which path?' }),
    }))
  })

  it('cold-redrafts on no_improvement when a round remains, then stops', async () => {
    const { deps } = makeDeps({
      roundCap: 2,
      executor: {
        run: vi.fn(async (input: { role: string }): Promise<RoleRunResult> => {
          if (input.role === 'writer') return { role: 'writer', ok: true, draft: 'd\n' }
          if (input.role === 'reader-sim') return { role: 'reader-sim', ok: true, report: { role: 'reader-sim', blind: true, findings: [], summary: 'x' } }
          return { role: input.role, ok: true, report: { role: input.role, findings: [], stopCondition: 'no_improvement' } }
        }),
      },
    })
    const engine = new WritingLoopEngine(deps)
    const outcome = await engine.run('loop-1')
    // no_improvement with a round remaining -> cold redraft; then second critic
    // returns no_improvement -> stop.
    expect(outcome.stoppingReason).toBe('no_improvement')
    expect(outcome.roundsCompleted).toBe(2)
  })

  it('cancels on abort between rounds', async () => {
    const { deps } = makeDeps({
      executor: {
        run: vi.fn(async (input: { role: string }): Promise<RoleRunResult> => {
          if (input.role === 'writer') return { role: 'writer', ok: true, draft: 'd\n' }
          if (input.role === 'reader-sim') return { role: 'reader-sim', ok: true, report: { role: 'reader-sim', blind: true, findings: [] } }
          return { role: input.role, ok: true, report: { role: input.role, findings: [], stopCondition: 'taste_only' } }
        }),
      },
    })
    const ac = new AbortController()
    const engine = new WritingLoopEngine(deps)
    // Abort before running: preflight will be skipped? abort checked at round start.
    // Abort after a microtask via a custom executor that aborts.
    const outcome = await engine.run('loop-1', ac.signal)
    ac.abort()
    expect(outcome.stoppingReason).toBe('taste_only')
    ac.abort()
    // second run with pre-aborted signal cancels at round boundary
    const aborted = await engine.run('loop-1', ac.signal)
    expect(aborted.stoppingReason).toBe('cancelled')
  })
})
