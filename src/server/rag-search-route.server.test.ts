// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createRagEmbedder: vi.fn(() => async () => [1, 0]),
  ragConfig: vi.fn(),
  readWorkspaceFile: vi.fn(),
  requestSettings: vi.fn(),
  requestWorkspaceDir: vi.fn(),
  currentChapterNumber: vi.fn(),
  DEFAULT_AGENT_RAG_PAGE_SIZE: 8,
  MAX_SEARCH_PAGE_SIZE: 50,
  formatRagContext: vi.fn(),
  getRagStatus: vi.fn(),
  paginateRagResults: vi.fn(),
  paginateAgenticRagResults: vi.fn(),
  ragDatabasePath: vi.fn(),
  searchRagIndex: vi.fn(),
  withRagStore: vi.fn(),
  searchWorkspaceRag: vi.fn(),
  createRagQueryPlannerModel: vi.fn(),
  searchWithQueryAgent: vi.fn(),
  searchAgenticRagPage: vi.fn(),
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
  DEFAULT_AGENT_RAG_PAGE_SIZE: 8,
  DEFAULT_SEARCH_PAGE_SIZE: 20,
  formatRagContext: mocks.formatRagContext,
  getRagStatus: mocks.getRagStatus,
  MAX_SEARCH_PAGE_SIZE: mocks.MAX_SEARCH_PAGE_SIZE,
  paginateRagResults: mocks.paginateRagResults,
  ragDatabasePath: mocks.ragDatabasePath,
  searchRagIndex: mocks.searchRagIndex,
  withRagStore: mocks.withRagStore,
}))

vi.mock('./rag-tool.server', () => ({ searchWorkspaceRag: mocks.searchWorkspaceRag }))

vi.mock('./rag-search-agent.server', () => ({
  createRagQueryPlannerModel: mocks.createRagQueryPlannerModel,
  paginateAgenticRagResults: mocks.paginateAgenticRagResults,
  searchAgenticRagPage: mocks.searchAgenticRagPage,
  searchWithQueryAgent: mocks.searchWithQueryAgent,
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
    mocks.requestSettings.mockResolvedValue({
      active_endpoint: 'active',
      endpoints: {
        active: { url: 'http://chat.test/v1', model: 'chat-model', api_key: 'chat-key', embedding_model: 'embed-model' },
      },
    })
    mocks.currentChapterNumber.mockReturnValue(4)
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
    mocks.searchRagIndex.mockResolvedValue(results)
    mocks.searchWithQueryAgent.mockImplementation(async (input: { search: (query: string, offset?: number, limit?: number) => Promise<unknown> }) => {
      await input.search('Elena hid the key', 0, 8)

      return { results, queries: ['Elena hid the key'], usedFallback: false }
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
})
