import { describe, expect, it, vi } from 'vitest'
import { APICallError } from 'ai'
import type { RagSearchResult } from './rag-index.server'

import { mergeAgenticRagResults, mergeTemporalEvidence, paginateAgenticRagResults, runTemporalSearchAgent, searchAgenticRagPage, searchWithQueryAgent, type AgenticRagSearchIntentExtractor } from './rag-search-agent.server'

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
  const generalIntent: AgenticRagSearchIntentExtractor = async () => ({
    mode: 'general',
    subject: null,
    factToFind: null,
    explicitChapter: null,
  })
  const mattClothingIntent: AgenticRagSearchIntentExtractor = async () => ({
    mode: 'current_state',
    subject: 'Matt',
    factToFind: 'clothing',
    explicitChapter: null,
  })

  it('merges duplicate excerpts, keeps the strongest score, and orders ties deterministically', () => {
    const weaker = result({ filePath: 'chapters/a.md', text: 'The brass key was hidden.', score: 0.6 })
    const stronger = result({ filePath: 'chapters/a.md', text: 'The brass key was hidden.', score: 0.9 })
    const other = result({ filePath: 'chapters/b.md', text: 'Elena crossed the station.', score: 0.9, sceneId: 'station-scene' })

    expect(mergeAgenticRagResults([weaker, other, stronger])).toEqual([stronger, other])
  })

  it('orders current-state evidence by temporal distance without modifying relevance scores', () => {
    const nearer = result({ filePath: 'chapters/chapter-16.md', text: 'Matt wears a grey coat.', score: 0.58, chapterNum: 16, temporalDistance: 0, isAnchorChapter: true })
    const older = result({ filePath: 'chapters/chapter-15.md', text: 'Matt put on a red coat.', score: 0.93, chapterNum: 15, temporalDistance: 1 })

    const merged = mergeTemporalEvidence([older, nearer])

    expect(merged.map(item => item.chapterNum)).toEqual([16, 15])
    expect(merged.map(item => item.score)).toEqual([0.58, 0.93])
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

  it('keeps temporal chronology when paginating evidence', () => {
    const nearer = result({
      filePath: 'chapters/chapter-16.md',
      text: 'Matt wears the grey coat.',
      score: 0.58,
      chapterNum: 16,
      temporalDistance: 0,
      isAnchorChapter: true,
    })
    const older = result({
      filePath: 'chapters/chapter-15.md',
      text: 'Matt removes the red coat.',
      score: 0.93,
      chapterNum: 15,
      temporalDistance: 1,
    })

    const page = paginateAgenticRagResults({ results: [older, nearer], offset: 0, limit: 2 })

    expect(page.results.map(item => item.chapterNum)).toEqual([16, 15])
    expect(page.results.map(item => item.score)).toEqual([0.58, 0.93])
  })

  it('caps aggregated temporal pages at the temporal excerpt budget', async () => {
    const temporalResults = Array.from({ length: 30 }, (_, index) => result({
      filePath: `chapters/chapter-${16 - index}.md`,
      text: `Matt state evidence ${index}.`,
      score: 0.7 - index * 0.001,
      chapterNum: 16 - index,
      temporalDistance: index,
      sceneId: `scene-${index}`,
    }))

    const page = await searchAgenticRagPage({
      queries: ['Matt coat', 'Matt clothing'],
      offset: 0,
      limit: 50,
      search: async () => temporalResults,
    })

    expect(page.totalResults).toBe(24)
    expect(page.results).toHaveLength(24)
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
      extractIntent: async () => ({ mode: 'general', subject: null, factToFind: null, explicitChapter: null }),
      runPlannerLoop: planner as never,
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

  it('runs general workspace searches through the temporal agent loop', async () => {
    const match = result({ filePath: 'notes/lore.md', text: 'The silver key is in the observatory.', score: 0.84 })
    let requestedToolName = ''
    const planner = vi.fn(async (options: unknown) => {
      const typedOptions = options as {
        tools: Record<string, { execute: (input: { query: string }, context: Record<string, unknown>) => Promise<unknown> }>
      }
      requestedToolName = 'search_workspace_memory'
      await typedOptions.tools.search_workspace_memory!.execute({ query: 'silver key location' }, {})

      return { text: 'Do not return generated text.' }
    })
    const generalSearch = vi.fn(async () => [match])

    const response = await runTemporalSearchAgent({
      model: {} as never,
      query: 'Where is the key?',
      intent: { mode: 'general', subject: 'key', factToFind: 'location', explicitChapter: null },
      profile: 'general',
      anchorChapter: null,
      answers: {},
      searchTemporalEvidence: vi.fn(async () => []),
      searchWorkspaceEvidence: generalSearch,
      runPlannerLoop: planner as never,
    })

    expect(requestedToolName).toBe('search_workspace_memory')
    expect(generalSearch).toHaveBeenCalledWith('silver key location')
    expect(response.results).toEqual([match])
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
      temporalMode: 'general',
      extractIntent: generalIntent,
      runPlannerLoop: planner as never,
      search: async query => {
        search(query, 0, 1)

        return []
      },
    })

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
      temporalMode: 'general',
      extractIntent: generalIntent,
      runPlannerLoop: planner as never,
      search: async query => {
        search(query, 0, 1)

        return []
      },
    })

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
      extractIntent: generalIntent,
      runPlannerLoop: planner as never,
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
      extractIntent: generalIntent,
      runPlannerLoop: planner as never,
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
      extractIntent: generalIntent,
      search: async (query, offset = 0, limit = 1) => search(query, offset, limit),
      abortSignal: AbortSignal.abort(),
    }, planner as never)).rejects.toMatchObject({ name: 'AbortError' })
    expect(search).not.toHaveBeenCalled()
  })

  it('asks for a current chapter anchor before temporal retrieval when none is open', async () => {
    const search = vi.fn(async () => [])
    const extractor: AgenticRagSearchIntentExtractor = async () => ({
      mode: 'current_state',
      subject: 'Matt',
      factToFind: 'clothing',
      explicitChapter: null,
    })

    const response = await searchWithQueryAgent({
      model: {} as never,
      query: 'What is Matt currently wearing?',
      profile: 'continuity',
      currentChapter: null,
      extractIntent: extractor,
      search,
    })

    expect(response.clarification).toMatchObject([{ id: 'temporal-anchor' }])
    expect(search).not.toHaveBeenCalled()
  })

  it('performs temporal retrieval for current-state prompts using the open chapter anchor', async () => {
    const evidence = [
      result({ filePath: 'chapters/chapter-16.md', text: 'Matt wears a grey coat.', score: 0.61, chapterNum: 16, temporalDistance: 0, isAnchorChapter: true }),
      result({ filePath: 'chapters/chapter-15.md', text: 'Matt removes the red coat.', score: 0.88, chapterNum: 15, temporalDistance: 1 }),
    ]
    const temporalSearch = vi.fn(async () => evidence)

    const response = await searchWithQueryAgent({
      model: {} as never,
      query: 'What is Matt currently wearing?',
      profile: 'continuity',
      currentChapter: 16,
      extractIntent: mattClothingIntent,
      searchTemporalEvidence: temporalSearch,
      runPlannerLoop: vi.fn(async (options: unknown) => {
        const tools = (options as { tools: Record<string, { execute: (input: unknown) => Promise<unknown> }> }).tools
        await tools.search_workspace_memory!.execute({ query: 'Matt clothing' })
        return { text: '' }
      }) as never,
      search: async () => [],
    }, vi.fn())

    expect(temporalSearch).toHaveBeenCalledWith(expect.objectContaining({
      anchorChapter: 16,
      query: 'Matt clothing',
    }))
    expect(response.results.map(item => item.chapterNum)).toEqual([16, 15])
    expect(response.results.map(item => item.score)).toEqual([0.61, 0.88])
    expect(response.temporalMode).toBe('current_state')
  })

  it('keeps temporal evidence within the aggregate excerpt budget across planner calls', async () => {
    const evidenceByCall = Array.from({ length: 3 }, (_, callIndex) => Array.from({ length: 10 }, (_, index) => result({
      filePath: `chapters/chapter-${16 - index}.md`,
      text: `Matt state evidence ${callIndex}-${index}.`,
      score: 0.7,
      chapterNum: 16 - index,
      temporalDistance: index,
    })))
    let callCount = 0
    const temporalSearch = vi.fn(async () => {
      const results = evidenceByCall[callCount] ?? []
      callCount += 1

      return results
    })
    const planner = vi.fn(async (options: unknown) => {
      const tools = (options as { tools: Record<string, { execute: (input: unknown) => Promise<unknown> }> }).tools
      for (let index = 0; index < 3; index += 1) {
        await tools.search_workspace_memory!.execute({ query: `Matt clothing query ${index}` })
      }

      return { text: '' }
    })

    const response = await searchWithQueryAgent({
      model: {} as never,
      query: 'What is Matt currently wearing?',
      profile: 'continuity',
      currentChapter: 16,
      extractIntent: mattClothingIntent,
      searchTemporalEvidence: temporalSearch,
      runPlannerLoop: planner as never,
      search: async () => [],
    })

    expect(response.results).toHaveLength(24)
    expect(response.queries).toHaveLength(3)
  })

  it('uses explicit chapter anchors for temporal evidence and asks with the same agent loop', async () => {
    const evidence = [
      result({ filePath: 'chapters/chapter-12.md', text: 'Matt wore the grey coat.', score: 0.7, chapterNum: 12, temporalDistance: 4 }),
      result({ filePath: 'chapters/chapter-12.md', text: 'Matt removed the grey coat.', score: 0.9, chapterNum: 12, temporalDistance: 4, sceneNum: 2 }),
    ]
    const searchTemporalEvidence = vi.fn(async () => evidence)
    const extractor: AgenticRagSearchIntentExtractor = async () => ({
      mode: 'at_chapter',
      subject: 'Matt',
      factToFind: 'clothing',
      explicitChapter: 12,
    })
    const runPlanner = vi.fn(async (options: unknown) => {
      const tools = (options as { tools: Record<string, { execute?: (input: unknown) => Promise<unknown> }> }).tools
      const searchResult = await tools.search_temporal_evidence!.execute!({ query: 'Matt clothing' })
      expect(searchResult).toMatchObject({ available: true, results: evidence })
      expect(searchTemporalEvidence).toHaveBeenCalledOnce()

      return {
        toolCalls: [{ toolName: 'ask_user', input: { questions: [{
          id: 'which-scene',
          question: 'Which scene should I focus on?',
          options: ['The arrival', 'The departure'],
        }] } }],
      }
    })
    const response = await runTemporalSearchAgent({
      model: {} as never,
      query: 'What was Matt wearing in Chapter 12?',
      profile: 'continuity',
      anchorChapter: 16,
      answers: {},
      intent: await extractor({ model: {} as never, query: '', currentChapter: 16, profile: 'continuity' }),
      searchTemporalEvidence,
      runPlannerLoop: runPlanner as never,
    })

    expect(searchTemporalEvidence).toHaveBeenCalledWith(expect.objectContaining({ anchorChapter: 16, query: 'Matt clothing', chapterNumber: 12 }))
    expect(response.clarification).toMatchObject([{ id: 'which-scene' }])
    expect(response.results).toEqual([])
  })

  it('searches, then asks about conflicting state evidence in the same loop', async () => {
    const evidence = [
      result({ filePath: 'chapters/chapter-16.md', text: 'Matt wears a grey coat.', score: 0.7, chapterNum: 16, temporalDistance: 0 }),
      result({ filePath: 'chapters/chapter-15.md', text: 'Matt removes the grey coat.', score: 0.8, chapterNum: 15, temporalDistance: 1 }),
    ]
    const temporalSearch = vi.fn(async () => evidence)
    const planner = vi.fn(async (options: unknown) => {
      const tools = (options as { tools: Record<string, { execute?: (input: unknown) => Promise<unknown> }> }).tools
      await tools.search_temporal_evidence!.execute!({ query: 'Matt clothing' })

      return {
        toolCalls: [{ toolName: 'ask_user', input: { questions: [{
          id: 'state-conflict',
          question: 'Did Matt put the grey coat back on after removing it?',
          options: ['Yes, later in Chapter 16', 'No'],
        }] } }],
      }
    })
    const extractor: AgenticRagSearchIntentExtractor = async () => ({
      mode: 'current_state', subject: 'Matt', factToFind: 'clothing', explicitChapter: null,
    })

    const response = await runTemporalSearchAgent({
      model: {} as never,
      query: 'What is Matt wearing currently?',
      profile: 'continuity',
      anchorChapter: 16,
      answers: {},
      intent: await extractor({ model: {} as never, query: '', currentChapter: 16, profile: 'continuity' }),
      searchTemporalEvidence: temporalSearch,
      runPlannerLoop: planner as never,
    })

    expect(temporalSearch).toHaveBeenCalledOnce()
    expect(response.clarification).toMatchObject([{ id: 'state-conflict' }])
    expect(response.results).toEqual([])
  })
})
