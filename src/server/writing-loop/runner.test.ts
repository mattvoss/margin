// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { buildRagContext, type RunnerDeps } from './runner.server'
import type { LoopJob } from './loop-store.server'
import { ragConfig } from '../rag-config.server'

const baseSettings = {
  active_endpoint: 'primary',
  endpoints: { primary: { url: 'https://openai', model: 'gpt-4o', embedding_model: 'text-embedding-3' } },
}

function ragDeps(opts: { enabled?: boolean; artifactType: LoopJob['artifactType'] }): RunnerDeps {
  const config = ragConfig(
    opts.enabled === false ? { MARGIN_RAG_ENABLED: 'false' } : { MARGIN_RAG_ENABLED: 'true' },
    baseSettings,
  )
  return {
    workspaceDir: '/tmp/ws',
    promptDir: undefined,
    llm: vi.fn(),
    modelRef: () => undefined,
    store: {
      getJob: vi.fn(),
      transitionJob: vi.fn(),
      appendEvent: vi.fn(),
      recordSpawn: vi.fn(),
      recordFinding: vi.fn(),
      recordAttempt: vi.fn(),
    },
    rag: { config, plannerEndpoint: { model: 'gpt-4o', baseUrl: 'https://openai' } },
  }
}

function job(artifactPath: string, artifactType: LoopJob['artifactType']): LoopJob {
  return {
    id: 'loop-1',
    workspaceId: 'ws',
    artifactPath,
    artifactType,
    status: 'queued' as const,
    brief: '',
    fixed: '',
    open: '',
    targetReader: '',
    roundCap: 1,
    scheduleKind: 'now' as const,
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
  }
}

describe('buildRagContext (Phase 3)', () => {
  it('anchors a chapter from its declared chapter number', () => {
    const text = '# Chapter 7\n\nChapter 7 opens the siege.\n'
    const ctx = buildRagContext(ragDeps({ artifactType: 'chapter' }), job('chapters/chapter-7.md', 'chapter'), { text })
    expect(ctx?.currentChapter).toBe(7)
    expect(ctx?.profile).toBe('continuity')
    expect(ctx?.plannerEndpoint).toMatchObject({ model: 'gpt-4o', baseUrl: 'https://openai' })
  })

  it('falls back to the filename when no chapter is declared', () => {
    const text = '# Opening\n\nProse.\n'
    const ctx = buildRagContext(ragDeps({ artifactType: 'chapter' }), job('chapters/chapter-3.md', 'chapter'), { text })
    expect(ctx?.currentChapter).toBe(3)
  })

  it('anchors null for an unparseable chapter path', () => {
    const ctx = buildRagContext(ragDeps({ artifactType: 'chapter' }), job('chapters/intro.md', 'chapter'), { text: '# Intro\n' })
    expect(ctx?.currentChapter).toBeNull()
    // Tool is still present, but the anchor is null.
    expect(ctx).toBeDefined()
  })

  it('anchors from the processed chapter, not the editor file', () => {
    // The loop processes chapter 7, even though this test represents a workspace
    // where the editor might be on a different chapter. buildRagContext only
    // reads job.artifactPath and the source text.
    const text = '# Chapter 7\n'
    const ctx = buildRagContext(ragDeps({ artifactType: 'chapter' }), job('chapters/chapter-7.md', 'chapter'), { text })
    expect(ctx?.currentChapter).toBe(7)
  })

  it('returns undefined for a non-chapter artifact', () => {
    const ctx = buildRagContext(ragDeps({ artifactType: 'world' }), job('characters/elara.md', 'world'), { text: 'Elara' })
    expect(ctx).toBeUndefined()
  })

  it('returns undefined for an outline artifact', () => {
    const ctx = buildRagContext(ragDeps({ artifactType: 'outline' }), job('plans/outline.md', 'outline'), { text: 'Outline' })
    expect(ctx).toBeUndefined()
  })

  it('returns a shared budget object that mutates in place', () => {
    const ctx = buildRagContext(ragDeps({ artifactType: 'chapter' }), job('chapters/c1.md', 'chapter'), { text: '# Chapter 1' })
    expect(ctx).toBeDefined()
    const budget = ctx!.searchBudget
    budget.calls += 1
    budget.results += 5
    expect(ctx!.searchBudget).toBe(budget)
    expect(budget.calls).toBe(1)
  })
})
