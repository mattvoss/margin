import { describe, it, expect, vi } from 'vitest'
import { createRoleExecutor, type LlmFn } from './agents.server'
import { WritingLoopEngine } from './engine.server'
import type { EngineDeps } from './engine.server'
import type { LoopJob } from './loop-store.server'

const job = (): LoopJob => ({
  id: 'loop-1',
  workspaceId: 'ws',
  artifactPath: 'chapters/ch01.md',
  artifactType: 'chapter',
  status: 'queued',
  brief: 'Polish.',
  fixed: '',
  open: '',
  targetReader: '',
  roundCap: 1,
  scheduleKind: 'now',
  cronExpr: null,
  timezone: 'UTC',
  nextRunAt: null,
  sourceHash: 'h',
  draftRoot: '.work/drafts/loop-1',
  configJson: null,
  modelRefs: {},
  stopReason: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  startedAt: null,
  finishedAt: null,
  attemptCount: 0,
})

const criticReport = JSON.stringify({ role: 'critic', findings: [], stopCondition: 'taste_only' })

describe('agents.server integration', () => {
  it('engine + real executor run a full taste_only cycle with a fake LLM', async () => {
    const llm: LlmFn = async () => ({ text: criticReport })
    const executor = createRoleExecutor({
      llm,
      rolePrompt: async (f) => `# ${f}`,
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    })

    const deps: EngineDeps = {
      store: {
        getJob: async () => job(),
        transitionJob: vi.fn(async () => true),
        appendEvent: vi.fn(async () => 1),
        recordSpawn: vi.fn(async () => undefined),
        recordFinding: vi.fn(async () => undefined),
        recordAttempt: vi.fn(async () => undefined),
      },
      fs: {
        ensureWorkDirs: vi.fn(async () => undefined),
        draftPathFor: () => '.work/drafts/loop-1/chapters/ch01.md',
        readDraft: async () => 'Revised draft body.\n',
        writeDraft: vi.fn(async () => undefined),
        snapshotDraft: vi.fn(async () => ({ path: '/snap', hash: 'h1', text: 'base' })),
        readSource: async () => 'original\n',
        sourceHash: vi.fn(async () => 'src-hash'),
      },
      executor,
      brief: { fixed: 'f', open: 'o', targetReader: 't' },
      roundCap: 1,
      artifactType: 'chapter',
      sourceRelPath: 'chapters/ch01.md',
      nowIso: () => '2026-01-01T00:00:00Z',
      onHandback: vi.fn(async () => undefined),
      recordVersion: vi.fn(async () => undefined),
    }
    const engine = new WritingLoopEngine(deps)
    const outcome = await engine.run('loop-1')
    expect(outcome.stoppingReason).toBe('taste_only')
    expect(deps.onHandback).toHaveBeenCalled()
    expect(deps.store.recordFinding).not.toHaveBeenCalled() // no findings
  })
})
