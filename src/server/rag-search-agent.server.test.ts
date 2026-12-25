import { describe, expect, it, vi } from 'vitest'
import { APICallError } from 'ai'
import type { RagSearchResult } from './rag-index.server'

import { mergeAgenticRagResults, paginateAgenticRagResults, searchAgenticRagPage, searchWithQueryAgent } from './rag-search-agent.server'

function result(input: Partial<RagSearchResult> & Pick<RagSearchResult, 'filePath' | 'text' | 'score'>): RagSearchResult {
  return {
    docType: 'chapter',
    chunkType: 'prose',
    entityName: 'Arrival',
    chapterNum: 1,
    sceneNum: 1,
    sceneId: 'arrival-scene',
    sectionHeader: 'Scene 1',
    relevance: {
      baseScore: input.score,
      vectorScore: input.score,
      keywordScore: 0,
      exactMatchBoost: 0,
      contextAdjustment: 0,
      profileAdjustment: 0,
      proximityAdjustment: 0,
      chapterDistance: null,
      historicalIntent: false,
      futureRelative: false,
    },
    ...input,
  }
}

describe('agentic workspace RAG search', () => {
  it('merges duplicate excerpts, keeps the strongest score, and orders ties deterministically', () => {
    const weaker = result({ filePath: 'chapters/a.md', text: 'The brass key was hidden.', score: 0.6 })
    const stronger = result({ filePath: 'chapters/a.md', text: 'The brass key was hidden.', score: 0.9 })
    const other = result({ filePath: 'chapters/b.md', text: 'Elena crossed the station.', score: 0.9, sceneId: 'station-scene' })

    expect(mergeAgenticRagResults([weaker, other, stronger])).toEqual([stronger, other])
  })

  it('paginates the deduplicated aggregate without gaps or duplicates', () => {
    const first = result({ filePath: 'chapters/a.md', text: 'First source.', score: 0.9 })
    const second = result({ filePath: 'chapters/b.md', text: 'Second source.', score: 0.8, sceneId: 'second' })
    const third = result({ filePath: 'chapters/c.md', text: 'Third source.', score: 0.7, sceneId: 'third' })

    const pageOne = paginateAgenticRagResults({ results: [first, second, third, first], offset: 0, limit: 2 })
    const pageTwo = paginateAgenticRagResults({ results: [first, second, third, first], offset: 2, limit: 2 })

    expect(pageOne).toMatchObject({ results: [first, second], totalResults: 3, nextOffset: 2 })
    expect(pageTwo).toMatchObject({ results: [third], totalResults: 3, nextOffset: null })
  })

  it('fetches later per-query pages before paginating the deduplicated aggregate', async () => {
    const first = result({ filePath: 'chapters/a.md', text: 'First source.', score: 0.9 })
    const second = result({ filePath: 'chapters/a.md', text: 'Second source.', score: 0.8, sceneNum: 2 })
    const third = result({ filePath: 'chapters/b.md', text: 'Third source.', score: 0.7, sceneId: 'third' })
    const search = vi.fn(async (_query: string, _offset: number, _limit: number) => {
      const byQuery = _query === 'first query' ? [first, second, third] : [second, third]

      return byQuery.slice(_offset, _offset + _limit)
    })

    const page = await searchAgenticRagPage({
      queries: ['first query', 'second query'],
      offset: 2,
      limit: 2,
      search,
    })

    expect(search).toHaveBeenNthCalledWith(1, 'first query', 0, 50)
    expect(search).toHaveBeenNthCalledWith(2, 'second query', 0, 50)
    expect(page).toMatchObject({ results: [third], totalResults: 3, nextOffset: null })
  })

  it('passes structured retrieval results to the model and merges separate query calls', async () => {
    const firstMatch = result({ filePath: 'chapters/one.md', text: 'Elena hid the key.', score: 0.8 })
    const secondMatch = result({ filePath: 'chapters/two.md', text: 'Marcus found the letter.', score: 0.7, sceneId: 'letter-scene' })
    const searches: string[] = []
    const planner = vi.fn(async (options: unknown) => {
      const typedOptions = options as {
        tools: Record<string, { execute: (input: { query: string }, context: { abortSignal?: AbortSignal }) => Promise<unknown> }>
      }
      const search = typedOptions.tools.search_workspace_memory!.execute
      await search({ query: 'Elena hid key' }, {})
      await search({ query: 'Marcus found letter' }, {})

      return { text: 'This generated answer must not be returned.' }
    })

    const response = await searchWithQueryAgent({
      model: {} as never,
      query: 'Where did Elena hide the key, and what did Marcus find?',
      profile: 'continuity',
      currentChapter: 4,
      search: async query => {
        searches.push(query)
        return query.includes('Elena') ? [firstMatch] : [secondMatch]
      },
    }, planner as never)

    expect(searches).toEqual(['Elena hid key', 'Marcus found letter'])
    expect(response).toMatchObject({
      results: [firstMatch, secondMatch],
      queries: ['Elena hid key', 'Marcus found letter'],
      usedFallback: false,
    })
    expect(response).not.toHaveProperty('text')
  })

  it('executes no more than three searches even if the model over-calls its tool', async () => {
    const search = vi.fn(async (query: string, offset: number, limit: number) => {
      expect(query).toMatch(/^query /)
      expect(offset).toBe(0)
      expect(limit).toBe(1)
      return []
    })
    const planner = vi.fn(async (options: unknown) => {
      const typedOptions = options as {
        tools: Record<string, { execute: (input: { query: string }, context: { abortSignal?: AbortSignal }) => Promise<unknown> }>
      }
      const execute = typedOptions.tools.search_workspace_memory!.execute
      await Promise.all(Array.from({ length: 5 }, (_, index) => execute({ query: `query ${index}` }, {})))

      return { text: '' }
    })

    const response = await searchWithQueryAgent({
      model: {} as never,
      query: 'Find the events',
      profile: 'general',
      currentChapter: null,
      search: async query => {
        search(query, 0, 1)

        return []
      },
    }, planner as never)

    expect(search).toHaveBeenCalledTimes(3)
    expect(response.results).toEqual([])
  })

  it('falls back to the raw query when planner generation fails', async () => {
    const search = vi.fn(async (query: string, offset: number, limit: number) => {
      expect(query).toBe('What happened after the argument?')
      expect(offset).toBe(0)
      expect(limit).toBe(1)
      return []
    })
    const planner = vi.fn().mockRejectedValue(new Error('Tool calls are not supported'))

    const response = await searchWithQueryAgent({
      model: {} as never,
      query: 'What happened after the argument?',
      profile: 'general',
      currentChapter: null,
      search: async query => {
        search(query, 0, 1)

        return []
      },
    }, planner as never)

    expect(search).toHaveBeenCalledExactlyOnceWith('What happened after the argument?', 0, 1)
    expect(response.usedFallback).toBe(true)
    expect(response.queries).toEqual(['What happened after the argument?'])
  })

  it('does not hide retrieval failures behind the raw-query fallback', async () => {
    const retrievalError = new Error('Embedding provider failed')
    const search = vi.fn(async (query: string, offset: number, limit: number) => {
      expect(query).toBe('Focused query')
      expect(offset).toBe(0)
      expect(limit).toBe(8)
      throw retrievalError
    })
    const planner = vi.fn(async (options: unknown) => {
      const typedOptions = options as {
        tools: Record<string, { execute: (input: { query: string }, context: { abortSignal?: AbortSignal }) => Promise<unknown> }>
      }
      await typedOptions.tools.search_workspace_memory!.execute({ query: 'Focused query' }, {})

      return { text: '' }
    })

    await expect(searchWithQueryAgent({
      model: {} as never,
      query: 'Find the event',
      profile: 'general',
      currentChapter: null,
      search: async (query, offset, limit) => search(query, offset ?? 0, limit ?? 1),
    }, planner as never)).rejects.toBe(retrievalError)
    expect(search).toHaveBeenCalledOnce()
  })

  it('falls back to direct search when the chat endpoint rejects tool calls', async () => {
    const error = new APICallError({
      message: 'The endpoint does not support tool calls.',
      url: 'http://chat.test/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 400,
      responseHeaders: {},
      responseBody: '{}',
      isRetryable: false,
    })
    const search = vi.fn(async (query: string, offset: number, limit: number) => {
      expect(query).toBe('Find the event')
      expect(offset).toBe(0)
      expect(limit).toBe(1)
      return []
    })
    const planner = vi.fn().mockRejectedValue(error)

    await expect(searchWithQueryAgent({
      model: {} as never,
      query: 'Find the event',
      profile: 'general',
      currentChapter: null,
      search: async query => {
        search(query, 0, 1)

        return []
      },
    }, planner as never)).resolves.toMatchObject({ usedFallback: true, queries: ['Find the event'] })
    expect(search).toHaveBeenCalledOnce()
  })

  it('does not fall back after request cancellation', async () => {
    const abort = new DOMException('Aborted', 'AbortError')
    const search = vi.fn(async (query: string, offset: number, limit: number) => {
      expect(query).toBe('Find the event')
      expect(offset).toBe(0)
      expect(limit).toBe(1)
      return []
    })
    const planner = vi.fn().mockRejectedValue(abort)

    await expect(searchWithQueryAgent({
      model: {} as never,
      query: 'Find the event',
      profile: 'general',
      currentChapter: null,
      search: async (query, offset = 0, limit = 1) => search(query, offset, limit),
      abortSignal: AbortSignal.abort(),
    }, planner as never)).rejects.toBe(abort)
    expect(search).not.toHaveBeenCalled()
  })
})
