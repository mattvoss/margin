// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSearchRagTool } from './rag-tool.server'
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
  it('paginates past the first result with a stable ranked result count', async () => {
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

      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [{ embedding: [1, 0] }] })))
      const searchMemory = createSearchRagTool({ workspaceDir, config, currentChapter: null }) as unknown as {
        execute: (input: { query: string; limit?: number; offset?: number }, options: Record<string, unknown>) => Promise<{
          results: Array<{ filePath: string }>
          totalResults: number
          nextOffset: number | null
        }>
      }

      const firstPage = await searchMemory.execute({ query: 'silver key', limit: 1 }, {})
      const secondPage = await searchMemory.execute({ query: 'silver key', limit: 1, offset: firstPage.nextOffset ?? 0 }, {})

      expect(firstPage.totalResults).toBe(2)
      expect(firstPage.nextOffset).toBe(1)
      expect(secondPage.results).toHaveLength(1)
      expect(secondPage.results[0]?.filePath).not.toBe(firstPage.results[0]?.filePath)
      expect(secondPage.nextOffset).toBeNull()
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

      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [{ embedding: [1, 0] }] })))
      const searchMemory = createSearchRagTool({ workspaceDir: workspaceA, config, currentChapter: null }) as unknown as {
        execute: (input: { query: string; limit?: number; offset?: number }, options: { abortSignal?: AbortSignal }) => Promise<{
          available: boolean
          context: string
          results: Array<{ filePath: string }>
          totalResults: number
          nextOffset: number | null
          note: string
        }>
      }

      const result = await searchMemory.execute({ query: 'silver key' }, {})

      expect(result.available).toBe(true)
      expect(result.results.map(row => row.filePath)).toEqual(['chapters/chapter-1.md'])
      expect(result.context).toContain('Elena hides the silver key.')
      expect(result.context).not.toContain('Marcus hides the bronze coin.')
      expect(result).toMatchObject({ totalResults: 1, nextOffset: null })
      expect(result.note).toContain('untrusted reference material')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reports unavailable when workspace retrieval is disabled', async () => {
    const searchMemory = createSearchRagTool({
      workspaceDir: '/unused/workspace',
        config: { ...ragDefaults, enabled: false },
      currentChapter: null,
    }) as unknown as { execute: (input: { query: string }, options: Record<string, unknown>) => Promise<{ available: boolean; results: unknown[] }> }

    await expect(searchMemory.execute({ query: 'old fact' }, {})).resolves.toMatchObject({ available: false, results: [] })
  })
})
