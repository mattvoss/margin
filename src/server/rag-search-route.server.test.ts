// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createRagEmbedder: vi.fn(() => async () => [1, 0]),
  ragConfig: vi.fn(),
  readWorkspaceFile: vi.fn(),
  requestSettings: vi.fn(),
  requestWorkspaceDir: vi.fn(),
  currentChapterNumber: vi.fn(),
  resolveAnchorChapter: vi.fn(),
  DEFAULT_AGENT_RAG_PAGE_SIZE: 8,
  MAX_SEARCH_PAGE_SIZE: 50,
  MAX_TEMPORAL_RESULTS: 24,
  formatRagContext: vi.fn(),
  getRagStatus: vi.fn(),
  paginateRagResults: vi.fn(),
  paginateAgenticRagResults: vi.fn(),
  ragDatabasePath: vi.fn(),
  searchRagIndex: vi.fn(),
  withRagStore: vi.fn(),
  searchWorkspaceRag: vi.fn(),
  searchTemporalWorkspaceRag: vi.fn(),
  searchTemporalRagEvidence: vi.fn(),
  createRagQueryPlannerModel: vi.fn(),
  searchWithQueryAgent: vi.fn(),
  runTemporalSearchAgent: vi.fn(),
  temporalAgentResult: { results: [], queries: [], clarification: [], fallback: false } as Record<string, unknown>,
  searchAgenticRagPage: vi.fn(),
  resolveTemporalSearchIntent: vi.fn(),
  extractTemporalEvidenceIntent: vi.fn(),
  mergeTemporalEvidence: vi.fn(),
  anchorClarificationQuestion: vi.fn(),
  chapterFromClarification: vi.fn(),
  resolveClarificationChapter: vi.fn(),
  updatePendingTemporalSearchAnswers: vi.fn(),
  validateClarificationAnswers: vi.fn(),
  clarificationQuestionsSchema: { parse: vi.fn((value: unknown) => value) },
  createPendingTemporalSearch: vi.fn(),
  takePendingTemporalSearch: vi.fn(),
  getPendingTemporalSearch: vi.fn(),
}))

vi.mock('./rag-config.server', () => ({
  createRagEmbedder: mocks.createRagEmbedder,
  ragConfig: mocks.ragConfig,
}))

vi.mock('./storage.server', () => ({
  readWorkspaceFile: mocks.readWorkspaceFile,
  requestSettings: mocks.requestSettings,
  requestWorkspaceDir: mocks.requestWorkspaceDir,
}))

vi.mock('./rag-index.server', () => ({
  currentChapterNumber: mocks.currentChapterNumber,
  resolveAnchorChapter: mocks.resolveAnchorChapter,
  DEFAULT_AGENT_RAG_PAGE_SIZE: 8,
  DEFAULT_SEARCH_PAGE_SIZE: 20,
  formatRagContext: mocks.formatRagContext,
  getRagStatus: mocks.getRagStatus,
  MAX_SEARCH_PAGE_SIZE: mocks.MAX_SEARCH_PAGE_SIZE,
  MAX_TEMPORAL_RESULTS: mocks.MAX_TEMPORAL_RESULTS,
  paginateRagResults: mocks.paginateRagResults,
  ragDatabasePath: mocks.ragDatabasePath,
  searchRagIndex: mocks.searchRagIndex,
  searchTemporalRagEvidence: mocks.searchTemporalRagEvidence,
  withRagStore: mocks.withRagStore,
}))

vi.mock('./rag-tool.server', () => ({
  searchWorkspaceRag: mocks.searchWorkspaceRag,
  searchTemporalWorkspaceRag: mocks.searchTemporalWorkspaceRag,
}))

vi.mock('./rag-search-agent.server', () => ({
  createRagQueryPlannerModel: mocks.createRagQueryPlannerModel,
  extractTemporalEvidenceIntent: mocks.extractTemporalEvidenceIntent,
  mergeTemporalEvidence: mocks.mergeTemporalEvidence,
  paginateAgenticRagResults: mocks.paginateAgenticRagResults,
  searchAgenticRagPage: mocks.searchAgenticRagPage,
  runTemporalSearchAgent: mocks.runTemporalSearchAgent,
  searchWithQueryAgent: mocks.searchWithQueryAgent,
}))

vi.mock('./clarification', () => ({
  clarificationQuestionsSchema: mocks.clarificationQuestionsSchema,
  validateClarificationAnswers: mocks.validateClarificationAnswers,
}))

vi.mock('./temporal-search.server', () => ({
  anchorClarificationQuestion: mocks.anchorClarificationQuestion,
  chapterFromClarification: mocks.chapterFromClarification,
  resolveClarificationChapter: mocks.resolveClarificationChapter,
  resolveTemporalSearchIntent: mocks.resolveTemporalSearchIntent,
}))

vi.mock('./temporal-search-session.server', () => ({
  createPendingTemporalSearch: mocks.createPendingTemporalSearch,
  getPendingTemporalSearch: mocks.getPendingTemporalSearch,
  takePendingTemporalSearch: mocks.takePendingTemporalSearch,
  updatePendingTemporalSearchAnswers: mocks.updatePendingTemporalSearchAnswers,
}))

import { Route } from '../routes/api.rag.search'

const workspaceDir = '/workspace/novel'
const results = [
  { filePath: 'chapters/chapter-1.md', text: 'Elena hid the key.', score: 0.9 },
  { filePath: 'characters/elena.md', text: 'Elena kept a brass key.', score: 0.8 },
]

function handler() {
  return (Route as unknown as {
    options: { server: { handlers: { POST: (input: { request: Request }) => Promise<Response> } } }
  }).options.server.handlers.POST
}

function request(body: Record<string, unknown>) {
  return new Request('http://localhost/api/rag/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('workspace RAG search route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.ragConfig.mockReturnValue({
      enabled: true,
      databasePath: undefined,
      embeddingUrl: 'http://embedding.test/v1',
      embeddingApiKey: undefined,
      embeddingModel: 'embed-model',
      topK: 5,
      minimumScore: 0.45,
      maxPromptChars: 6000,
    })
    mocks.requestWorkspaceDir.mockResolvedValue(workspaceDir)
    mocks.createRagQueryPlannerModel.mockReturnValue({ id: 'planner-model' })
    mocks.requestSettings.mockResolvedValue({
      active_endpoint: 'active',
      endpoints: {
        active: { url: 'http://chat.test/v1', model: 'chat-model', api_key: 'chat-key', embedding_model: 'embed-model' },
      },
    })
    mocks.resolveAnchorChapter.mockResolvedValue({ chapter: 4, path: 'chapters/chapter-4.md', source: 'active' })
    mocks.resolveTemporalSearchIntent.mockImplementation((query: string, chapter: number | null) => ({
      mode: /currently|right now/i.test(query) ? 'current_state' : 'general',
      anchorChapter: chapter,
    }))
    mocks.anchorClarificationQuestion.mockReturnValue({
      id: 'temporal-anchor',
      question: 'Which chapter or point in the story should I treat as current?',
      options: ['Chapter 1', 'Chapter 2'],
    })
    mocks.chapterFromClarification.mockImplementation((answer: string | undefined) => {
      const match = answer?.match(/\d+/)?.[0]
      return match ? Number(match) : null
    })
    mocks.resolveClarificationChapter.mockImplementation((answer: string | undefined, chapter: number | null) => {
      return mocks.chapterFromClarification(answer) ?? chapter
    })
    mocks.validateClarificationAnswers.mockImplementation((_questions, answers) => answers)
    mocks.createPendingTemporalSearch.mockImplementation(input => ({ ...input, id: 'clarify-1' }))
    mocks.takePendingTemporalSearch.mockReturnValue(null)
    mocks.getPendingTemporalSearch.mockReturnValue(null)
    mocks.updatePendingTemporalSearchAnswers.mockImplementation((id, _context, answers, questions) => ({ id, answers, questions }))
    mocks.extractTemporalEvidenceIntent.mockResolvedValue({ subject: 'Elena', factToFind: 'key', explicitChapter: null })
    mocks.mergeTemporalEvidence.mockImplementation((value: typeof results) => value)
    mocks.runTemporalSearchAgent.mockImplementation(async () => ({ ...mocks.temporalAgentResult }))
    mocks.ragDatabasePath.mockReturnValue('/private/index.duckdb')
    mocks.getRagStatus.mockResolvedValue({ documentCount: 2, chunkCount: 4, lastSyncAt: null })
    mocks.withRagStore.mockImplementation(async (_path: string, callback: (store: object) => Promise<unknown>) => callback({}))
    mocks.formatRagContext.mockReturnValue('Cited source excerpts')
    mocks.paginateRagResults.mockImplementation((all: typeof results, { offset, limit }) => {
      const page = all.slice(offset ?? 0, (offset ?? 0) + (limit ?? 20))

      return {
        results: page,
        totalResults: all.length,
        nextOffset: (offset ?? 0) + page.length < all.length ? (offset ?? 0) + page.length : null,
      }
    })
    mocks.paginateAgenticRagResults.mockImplementation(({ results: all, offset, limit }) => {
      const page = all.slice(offset, offset + limit)

      return {
        results: page,
        totalResults: all.length,
        nextOffset: offset + page.length < all.length ? offset + page.length : null,
      }
    })
    mocks.searchAgenticRagPage.mockImplementation(async ({ queries, offset, limit, search }) => {
      const queryResults = await Promise.all(queries.map((query: string) => search(query, 0, 50)))
      const allResults = queryResults.flat()
      const pageResults = allResults.slice(offset, offset + limit)

      return {
        results: pageResults,
        totalResults: allResults.length,
        nextOffset: offset + pageResults.length < allResults.length ? offset + pageResults.length : null,
      }
    })
    mocks.searchWorkspaceRag.mockResolvedValue({ available: true, results: [results[0]], context: '' })
    mocks.searchTemporalWorkspaceRag.mockResolvedValue(results)
    mocks.searchRagIndex.mockResolvedValue(results)
    mocks.searchWithQueryAgent.mockImplementation(async (input: { search: (query: string, offset?: number, limit?: number) => Promise<unknown> }) => {
      await input.search('Elena hid the key', 0, 8)

      return { results, queries: ['Elena hid the key'], usedFallback: false, temporalMode: 'general', temporalDistance: null, currentChapter: 4 }
    })
  })

  it('uses the active chat model, scoped RAG search, and paginates merged excerpts', async () => {
    const response = await handler()({
      request: request({
        query: 'Where did Elena hide the key, and what was it made of?',
        currentChapterPath: 'chapters/chapter-4.md',
        profile: 'lore',
        offset: 1,
        limit: 1,
      }),
    })

    expect(mocks.createRagQueryPlannerModel).toHaveBeenCalledWith({
      model: 'chat-model',
      baseUrl: 'http://chat.test/v1',
      apiKey: 'chat-key',
    })
    expect(mocks.searchWithQueryAgent).toHaveBeenCalledWith(expect.objectContaining({
      query: 'Where did Elena hide the key, and what was it made of?',
      profile: 'lore',
      currentChapter: 4,
      search: expect.any(Function),
    }))
    expect(mocks.searchWorkspaceRag).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceDir, currentChapter: 4, profile: 'lore' }),
      'Elena hid the key',
      expect.objectContaining({ offset: 0, limit: 8, throwOnUnavailable: true }),
    )
    expect(mocks.paginateAgenticRagResults).toHaveBeenCalledWith({ results, offset: 1, limit: 1 })
    await expect(response.json()).resolves.toMatchObject({
      available: true,
      currentChapter: 4,
      results: [results[1]],
      totalResults: 2,
      nextOffset: null,
      context: 'Cited source excerpts',
      plannedQueries: ['Elena hid the key'],
      plannerFallback: false,
    })
  })

  it('falls back to direct search when no active chat model is configured', async () => {
    mocks.requestSettings.mockResolvedValue({ active_endpoint: null, endpoints: {} })

    const response = await handler()({ request: request({ query: 'Elena hid the key' }) })

    expect(mocks.searchWithQueryAgent).not.toHaveBeenCalled()
    expect(mocks.searchRagIndex).toHaveBeenCalledWith(expect.objectContaining({ query: 'Elena hid the key', profile: 'general' }))
    await expect(response.json()).resolves.toMatchObject({ available: true, plannerFallback: true, plannedQueries: ['Elena hid the key'] })
  })

  it('reuses validated planned queries when loading a later page', async () => {
    const repeatedRequest = request({
      query: 'Where did Elena hide the key?',
      offset: 20,
      limit: 20,
      plannedQueries: ['Find Elena key', '', 'q'.repeat(1001), 42, 'Find hidden location'],
    })

    const response = await handler()({ request: repeatedRequest })

    expect(mocks.searchWithQueryAgent).not.toHaveBeenCalled()
    expect(mocks.searchAgenticRagPage).toHaveBeenCalledWith(expect.objectContaining({
      queries: ['Find Elena key', 'Find hidden location'],
      offset: 20,
      limit: 20,
      search: expect.any(Function),
    }))
    expect(mocks.searchWorkspaceRag.mock.calls.map(call => call[1])).toEqual(['Find Elena key', 'Find hidden location'])
    expect(mocks.searchWorkspaceRag.mock.calls.map(call => call[2])).toEqual([
      expect.objectContaining({ offset: 0, limit: 50 }),
      expect.objectContaining({ offset: 0, limit: 50 }),
    ])
    await expect(response.json()).resolves.toMatchObject({ plannerFallback: false, plannedQueries: ['Find Elena key', 'Find hidden location'] })
  })

  it('rejects blank and overlong queries at the route boundary', async () => {
    const blank = await handler()({ request: request({ query: '  ' }) })
    const tooLong = await handler()({ request: request({ query: 'q'.repeat(1001) }) })

    expect(blank.status).toBe(400)
    expect(tooLong.status).toBe(400)
    expect(mocks.searchWithQueryAgent).not.toHaveBeenCalled()
  })

  it('asks for an anchor and performs no search when current-state intent has no open chapter', async () => {
    mocks.resolveAnchorChapter.mockResolvedValue({ chapter: null, path: null, source: 'none' })
    mocks.resolveTemporalSearchIntent.mockReturnValue({ mode: 'current_state', anchorChapter: null })
    mocks.temporalAgentResult = { results: [], queries: [], clarification: [{
      id: 'temporal-anchor', question: 'Which chapter should I treat as current?', options: ['Chapter 1', 'Chapter 2'],
    }], fallback: false }

    const response = await handler()({ request: request({ query: 'What is Matt currently wearing?' }) })

    expect(mocks.runTemporalSearchAgent).toHaveBeenCalledWith(expect.objectContaining({
      anchorChapter: null,
      intent: expect.objectContaining({ mode: 'current_state' }),
    }))
    expect(mocks.createPendingTemporalSearch).toHaveBeenCalledWith(expect.objectContaining({
      workspaceDir,
      query: 'What is Matt currently wearing?',
      temporalMode: 'current_state',
      anchorChapter: null,
    }))
    expect(mocks.searchTemporalWorkspaceRag).not.toHaveBeenCalled()
    expect(mocks.searchWorkspaceRag).not.toHaveBeenCalled()
    await expect(response.json()).resolves.toMatchObject({
      available: true,
      status: 'needs_clarification',
      clarification_id: 'clarify-1',
      questions: [{ id: 'temporal-anchor' }],
    })
  })

  it('reports an unindexed explicit chapter instead of silently substituting another anchor', async () => {
    mocks.resolveTemporalSearchIntent.mockReturnValue({ mode: 'at_chapter', anchorChapter: 12 })
    mocks.withRagStore.mockImplementation(async (_path: string, callback: (store: object) => Promise<unknown>) => callback({
      all: async (sql: string) => sql.includes('DISTINCT chapter_num') ? [{ chapter_num: 16 }] : [],
    }))

    const response = await handler()({ request: request({
      query: 'What was Matt wearing in Chapter 12?',
      currentChapterPath: 'chapters/chapter-16.md',
    }) })

    expect(mocks.runTemporalSearchAgent).not.toHaveBeenCalled()
    expect(mocks.searchWorkspaceRag).not.toHaveBeenCalled()
    await expect(response.json()).resolves.toMatchObject({
      available: true,
      status: 'complete',
      results: [],
      evidenceNotice: expect.stringContaining('Chapter 12'),
    })
  })

  it('keeps the pending search while a second questionnaire round is required', async () => {
    const pending = {
      id: 'clarify-1',
      workspaceDir,
      query: 'What is Matt wearing currently?',
      profile: 'continuity',
      currentChapterPath: null,
      temporalMode: 'current_state',
      anchorChapter: 16,
      answers: {},
      questions: [{ id: 'temporal-anchor', question: 'Which chapter?', options: ['Chapter 16', 'Chapter 12'] }],
      expiresAt: Date.now() + 10_000,
    }
    mocks.resolveTemporalSearchIntent.mockReturnValue({ mode: 'current_state', anchorChapter: null })
    mocks.getPendingTemporalSearch.mockReturnValue(pending)
    mocks.validateClarificationAnswers.mockReturnValue({ 'temporal-anchor': 'Chapter 16' })
    mocks.resolveClarificationChapter.mockReturnValue(16)
    mocks.withRagStore.mockImplementation(async (_path: string, callback: (store: object) => Promise<unknown>) => callback({ all: async () => [{ chapter_num: 16 }] }))
    mocks.temporalAgentResult = {
      results: [], queries: [], clarification: [{ id: 'which-event', question: 'Which event?', options: ['Arrival', 'Departure'] }], fallback: false,
    }

    const response = await handler()({
      request: request({
        query: pending.query,
        profile: pending.profile,
        clarification_id: pending.id,
        clarification_answers: { 'temporal-anchor': 'Chapter 16' },
      }),
    })

    expect(mocks.updatePendingTemporalSearchAnswers).toHaveBeenCalledWith(
      pending.id,
      { workspaceDir, query: pending.query, profile: pending.profile, currentChapterPath: null },
      { 'temporal-anchor': 'Chapter 16' },
      [{ id: 'which-event', question: 'Which event?', options: ['Arrival', 'Departure'] }],
    )
    expect(mocks.takePendingTemporalSearch).not.toHaveBeenCalled()
    await expect(response.json()).resolves.toMatchObject({ status: 'needs_clarification', clarification_id: pending.id })
  })

  it('validates and binds clarification answers before resuming the temporal search', async () => {
    const resumed = {
      workspaceDir,
      query: 'What is Matt currently wearing?',
      profile: 'continuity',
      currentChapterPath: null,
      temporalMode: 'current_state',
      anchorChapter: 16,
      answers: { 'temporal-anchor': 'Chapter 16' },
      questions: [{ id: 'temporal-anchor', question: 'Which chapter?', options: ['Chapter 16', 'Chapter 12'] }],
      expiresAt: Date.now() + 60_000,
      id: 'clarify-1',
    }
    mocks.resolveTemporalSearchIntent.mockReturnValue({ mode: 'current_state', anchorChapter: null })
    mocks.getPendingTemporalSearch.mockReturnValue(resumed)
    mocks.takePendingTemporalSearch.mockReturnValue(resumed)
    mocks.resolveAnchorChapter.mockResolvedValue({ chapter: null, path: null, source: 'none' })
    mocks.withRagStore.mockImplementation(async (_path: string, callback: (store: object) => Promise<unknown>) => {
      const stored = await callback({ all: async () => [{ chapter_num: 16 }] })
      return stored
    })
    mocks.temporalAgentResult = {
      results, queries: ['Matt current clothing'], fallback: false,
      temporalMode: 'current_state', currentChapter: 16,
    }

    const response = await handler()({
      request: request({
        query: resumed.query,
        profile: resumed.profile,
        clarification_id: resumed.id,
        clarification_answers: { 'temporal-anchor': 'Chapter 16' },
      }),
    })

    expect(mocks.takePendingTemporalSearch).toHaveBeenCalledWith(resumed.id, {
      workspaceDir, query: resumed.query, profile: resumed.profile, currentChapterPath: null,
    })
    expect(mocks.resolveClarificationChapter).toHaveBeenCalledWith('Chapter 16', 16, 'current_state')
    expect(mocks.runTemporalSearchAgent).toHaveBeenCalledWith(expect.objectContaining({
      anchorChapter: 16,
      intent: expect.objectContaining({ anchorChapter: 16 }),
      answers: { 'temporal-anchor': 'Chapter 16' },
    }))
    await expect(response.json()).resolves.toMatchObject({ status: 'complete', available: true })
  })

  it('rejects stale or workspace-mismatched clarification IDs without searching', async () => {
    mocks.resolveTemporalSearchIntent.mockReturnValue({ mode: 'current_state', anchorChapter: null })
    mocks.takePendingTemporalSearch.mockReturnValue(null)

    const response = await handler()({
      request: request({
        query: 'What is Matt currently wearing?',
        clarification_id: 'stale-id',
        clarification_answers: { 'temporal-anchor': 'Chapter 16' },
      }),
    })

    expect(response.status).toBe(409)
    expect(mocks.searchWithQueryAgent).not.toHaveBeenCalled()
    expect(mocks.runTemporalSearchAgent).not.toHaveBeenCalled()
    expect(mocks.searchTemporalWorkspaceRag).not.toHaveBeenCalled()
    expect(mocks.searchWorkspaceRag).not.toHaveBeenCalled()
  })

  it('rejects clarification answers that do not match the pending questions', async () => {
    mocks.resolveTemporalSearchIntent.mockReturnValue({ mode: 'current_state', anchorChapter: null })
    mocks.getPendingTemporalSearch.mockReturnValue({
      id: 'clarify-1',
      workspaceDir,
      query: 'What is Matt currently wearing?',
      profile: 'general',
      currentChapterPath: null,
      temporalMode: 'current_state',
      anchorChapter: null,
      answers: {},
      questions: [{ id: 'temporal-anchor', question: 'Which chapter?', options: ['Chapter 16', 'Chapter 12'] }],
      expiresAt: Date.now() + 10_000,
    })
    mocks.validateClarificationAnswers.mockImplementation(() => {
      throw new Error('The clarification answers do not match the pending questions.')
    })

    const response = await handler()({
      request: request({
        query: 'What is Matt currently wearing?',
        clarification_id: 'clarify-1',
        clarification_answers: { unknown: 'Chapter 16' },
      }),
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      detail: 'The clarification answers do not match the pending questions.',
    })
    expect(mocks.runTemporalSearchAgent).not.toHaveBeenCalled()
    expect(mocks.searchTemporalWorkspaceRag).not.toHaveBeenCalled()
  })

  it('uses bounded temporal retrieval directly when no chat endpoint is configured', async () => {
    mocks.requestSettings.mockResolvedValue({ active_endpoint: null, endpoints: {} })
    mocks.resolveTemporalSearchIntent.mockReturnValue({ mode: 'current_state', anchorChapter: 4 })
    mocks.searchTemporalWorkspaceRag.mockResolvedValue([
      { ...results[0], chapterNum: 4, temporalDistance: 0, isAnchorChapter: true },
      { ...results[1], chapterNum: 3, temporalDistance: 1, isAnchorChapter: false },
    ])

    const response = await handler()({ request: request({
      query: 'What is Matt currently wearing?',
      currentChapterPath: 'chapters/chapter-4.md',
    }) })

    expect(mocks.searchRagIndex).not.toHaveBeenCalled()
    expect(mocks.searchTemporalWorkspaceRag).toHaveBeenCalledWith(expect.objectContaining({
      anchorChapter: 4,
      query: 'What is Matt currently wearing?',
    }))
    await expect(response.json()).resolves.toMatchObject({
      available: true,
      status: 'complete',
      plannerFallback: true,
      currentChapter: 4,
      results: [
        expect.objectContaining({ chapterNum: 4, temporalDistance: 0 }),
        expect.objectContaining({ chapterNum: 3, temporalDistance: 1 }),
      ],
    })
  })

  it('reuses planned queries through bounded temporal retrieval when loading a later page', async () => {
    mocks.resolveTemporalSearchIntent.mockReturnValue({ mode: 'current_state', anchorChapter: 4 })
    mocks.searchTemporalWorkspaceRag.mockResolvedValue([
      { ...results[0], chapterNum: 4, temporalDistance: 0, isAnchorChapter: true },
      { ...results[1], chapterNum: 3, temporalDistance: 1, isAnchorChapter: false },
    ])

    const response = await handler()({ request: request({
      query: 'What is Matt currently wearing?',
      currentChapterPath: 'chapters/chapter-4.md',
      offset: 1,
      limit: 1,
      plannedQueries: ['Matt clothing'],
    }) })

    expect(mocks.searchWorkspaceRag).not.toHaveBeenCalled()
    expect(mocks.runTemporalSearchAgent).not.toHaveBeenCalled()
    expect(mocks.searchTemporalWorkspaceRag).toHaveBeenCalledWith(expect.objectContaining({
      anchorChapter: 4,
      query: 'Matt clothing',
    }))
    expect(mocks.searchAgenticRagPage).toHaveBeenCalledWith(expect.objectContaining({
      queries: ['Matt clothing'],
      offset: 1,
      limit: 1,
      search: expect.any(Function),
    }))
    await expect(response.json()).resolves.toMatchObject({
      available: true,
      status: 'complete',
      currentChapter: 4,
      results: [expect.objectContaining({ chapterNum: 3, temporalDistance: 1 })],
    })
  })
})
