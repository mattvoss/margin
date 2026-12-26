// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSearchRagTool, searchWorkspaceEvidence } from './rag-tool.server'
import { openRagStore, ragDatabasePath, syncWorkspaceIndex } from './rag-index.server'
import { ragConfig } from './rag-config.server'

afterEach(() => vi.unstubAllGlobals())

const ragSettings = {
  active_endpoint: 'test',
  endpoints: { test: { url: 'http://embedding.test/v1', embedding_model: 'test-embedding' } },
}
const ragEnvironment = { MARGIN_RAG_ENABLED: 'true' }
const ragDefaults = ragConfig(ragEnvironment, ragSettings)

describe('workspace RAG memory tool', () => {
  it('asks for a chapter anchor instead of substituting an indexed chapter', async () => {
    const search = await searchWorkspaceEvidence({
      context: {
        workspaceDir: '/unused/workspace',
        config: { ...ragDefaults, enabled: true, embeddingUrl: 'http://embedding.test/v1', embeddingModel: 'test-embedding' },
        currentChapter: null,
        plannerEndpoint: { model: 'test-model', baseUrl: 'http://chat.test/v1' },
      },
      query: 'What is Matt currently wearing?',
    })

    expect(search.clarification).toMatchObject([{ id: 'temporal-anchor' }])
    expect(search.results).toEqual([])
  })

  it('retrieves cited excerpts through the shared evidence search', async () => {
    const root = await mkdtemp(join(tmpdir(), 'margin-rag-memory-pages-'))
    const workspaceDir = join(root, 'workspace')
    const config = { ...ragDefaults, databasePath: join(root, 'rag.duckdb') }
    await mkdir(join(workspaceDir, 'chapters'), { recursive: true })
    await Promise.all([
      writeFile(join(workspaceDir, 'chapters/chapter-1.md'), 'Elena hides the silver key.'),
      writeFile(join(workspaceDir, 'chapters/chapter-2.md'), 'Elena hides the silver key again.'),
    ])

    try {
      const store = await openRagStore(ragDatabasePath(config, workspaceDir))
      try {
        await syncWorkspaceIndex({ workspaceDir, store, config, embed: async () => [1, 0] })
      } finally {
        await store.close()
      }

      const chatResponse = Response.json({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: 0,
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'search_temporal_evidence', arguments: JSON.stringify({ query: 'silver key' }) } }] }, finish_reason: 'tool_calls' }],
      })
      const realFetch = globalThis.fetch
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('chat.test')) return chatResponse.clone()
        if (url.includes('embedding.test')) return Response.json({ data: [{ embedding: [1, 0] }] })
        return realFetch(input, init)
      }))
      const results = await searchWorkspaceEvidence({
        context: {
          workspaceDir,
          config,
          currentChapter: 2,
          plannerEndpoint: { model: 'test-model', baseUrl: 'http://chat.test/v1' },
        },
        query: 'silver key',
      })

      expect(results.results.length).toBeGreaterThan(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('searches the active workspace RAG index and does not return another workspace results', async () => {
    const root = await mkdtemp(join(tmpdir(), 'margin-rag-memory-tool-'))
    const workspaceA = join(root, 'workspace-a')
    const workspaceB = join(root, 'workspace-b')
    const config = { ...ragDefaults, databasePath: join(root, 'rag.duckdb') }
    await Promise.all([
      mkdir(join(workspaceA, 'chapters'), { recursive: true }),
      mkdir(join(workspaceB, 'chapters'), { recursive: true }),
    ])
    await Promise.all([
      writeFile(join(workspaceA, 'chapters/chapter-1.md'), 'Elena hides the silver key.'),
      writeFile(join(workspaceB, 'chapters/chapter-1.md'), 'Marcus hides the bronze coin.'),
    ])

    try {
      for (const workspaceDir of [workspaceA, workspaceB]) {
        const store = await openRagStore(ragDatabasePath(config, workspaceDir))
        try {
          await syncWorkspaceIndex({ workspaceDir, store, config, embed: async () => [1, 0] })
        } finally {
          await store.close()
        }
      }

      const chatResponse = Response.json({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: 0,
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'search_temporal_evidence', arguments: JSON.stringify({ query: 'silver key' }) } }] }, finish_reason: 'tool_calls' }],
      })
      const realFetch = globalThis.fetch
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('chat.test')) return chatResponse.clone()
        if (url.includes('embedding.test')) return Response.json({ data: [{ embedding: [1, 0] }] })
        return realFetch(input, init)
      }))
      const result = await searchWorkspaceEvidence({
        context: {
          workspaceDir: workspaceA,
          config,
          currentChapter: null,
          plannerEndpoint: { model: 'test-model', baseUrl: 'http://chat.test/v1' },
        },
        query: 'silver key',
      })

      expect(result.available).toBe(true)
      expect(result.results.map(row => row.filePath)).toEqual(['chapters/chapter-1.md'])
      expect(result.context).toContain('Elena hides the silver key.')
      expect(result.context).not.toContain('Marcus hides the bronze coin.')
      expect(result.note).toContain('untrusted reference material')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('scopes a model-named chapter to an evidence lookup without retargeting the draft anchor', async () => {
    const root = await mkdtemp(join(tmpdir(), 'margin-rag-memory-anchor-'))
    const workspaceDir = join(root, 'workspace')
    const config = { ...ragDefaults, databasePath: join(root, 'rag.duckdb') }
    await mkdir(join(workspaceDir, 'chapters'), { recursive: true })
    await Promise.all([
      writeFile(join(workspaceDir, 'chapters/chapter-6.md'), 'The docks: Elena meets the smuggler captain Varek.'),
      writeFile(join(workspaceDir, 'chapters/chapter-16.md'), 'Elena continues onward with the silver key hidden in her boot.'),
    ])

    try {
      const store = await openRagStore(ragDatabasePath(config, workspaceDir))
      try {
        await syncWorkspaceIndex({ workspaceDir, store, config, embed: async () => [1, 0] })
      } finally {
        await store.close()
      }

      const chatResponse = Response.json({
        id: 'chatcmpl-test',
        object: 'chat.completion',
        created: 0,
        model: 'test-model',
        choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'search_temporal_evidence', arguments: JSON.stringify({ query: 'Varek smuggler captain' }) } }] }, finish_reason: 'tool_calls' }],
      })
      const realFetch = globalThis.fetch
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('chat.test')) return chatResponse.clone()
        if (url.includes('embedding.test')) return Response.json({ data: [{ embedding: [1, 0] }] })
        return realFetch(input, init)
      }))

      const search = await searchWorkspaceEvidence({
        context: {
          workspaceDir,
          config,
          currentChapter: 16,
          plannerEndpoint: { model: 'test-model', baseUrl: 'http://chat.test/v1' },
        },
        query: 'What did the smuggler captain say in chapter 6?',
      })

      expect(search.available).toBe(true)
      // The model-named chapter scopes the evidence lookup to Chapter 6 only.
      expect(search.results.map(row => row.filePath)).toEqual(['chapters/chapter-6.md'])
      expect(search.results.every(row => row.chapterNum === 6)).toBe(true)
      // The writing target (anchor Chapter 16) is never expanded to chapters at or before it.
      expect(search.results.some(row => row.chapterNum === 16)).toBe(false)
      expect(search.note).toContain('untrusted reference material')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reports unavailable when workspace retrieval is disabled', async () => {
    const searchMemory = createSearchRagTool({
      workspaceDir: '/unused/workspace',
        config: { ...ragDefaults, enabled: false },
      currentChapter: null,
    }, { model: 'test-model', baseUrl: 'http://chat.test/v1' }) as unknown as { execute: (input: { query: string }, options: Record<string, unknown>) => Promise<{ available: boolean; results: unknown[] }> }

    await expect(searchMemory.execute({ query: 'old fact' }, {})).resolves.toMatchObject({ available: false, results: [] })
  })
})
