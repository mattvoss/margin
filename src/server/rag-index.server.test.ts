import { describe, expect, it } from 'vitest'
import { classifyDocument, currentChapterNumber, deleteRagDocument, formatRagContext, listRagChunks, openRagStore, parseWorkspaceDocument, searchRagIndex, syncWorkspaceIndex, type RagStore } from './rag-index.server'
import { listIndexableTextFiles, readRagExclusions, setRagExclusion } from './storage.server'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('RAG document parsing', () => {
  it('classifies by path and falls back to document', () => {
    expect(classifyDocument('chapters/01-arrival.md')).toBe('chapter')
    expect(classifyDocument('notes/outline.txt')).toBe('document')
    expect(classifyDocument('notes/elena.md', { type: 'character' })).toBe('character')
  })

  it('parses chapter metadata and scene breaks into prefixed chunks', () => {
    const chunks = parseWorkspaceDocument('chapters/chapter-02.md', `---
title: Ironhold
pov: Elena
---
First scene.

***

Second scene.`)
    expect(chunks).toHaveLength(2)
    expect(chunks[0]).toMatchObject({ docType: 'chapter', chapterNum: 2, povCharacter: 'Elena', sectionHeader: 'Scene 1' })
    expect(chunks[0].text).toContain('Chapter 2 (Ironhold) | Scene 1 | POV: Elena')
    expect(chunks[1].sectionHeader).toBe('Scene 2')
  })

  it('splits character/world files by headings and prefixes section context', () => {
    const chunks = parseWorkspaceDocument('characters/elena.md', '# Elena\n\n## Appearance\nSilver hair and a blue coat.\n\n## History\nRaised in Ironhold.')
    expect(chunks).toHaveLength(2)
    expect(chunks[0].sectionHeader).toBe('Appearance')
    expect(chunks[0].text).toContain('character: Elena | Section: Appearance')
  })

  it('uses the active chapter file for cutoff, with filename fallback', () => {
    expect(currentChapterNumber('chapters/chapter-04.md', '# Chapter',)).toBe(4)
    expect(currentChapterNumber('chapters/current.md', '---\nchapter_num: 7\n---\nText')).toBe(7)
    expect(currentChapterNumber(null, null)).toBeNull()
  })

  it('formats retrieved excerpts as cited, untrusted reference material', () => {
    const context = formatRagContext([{
      filePath: 'chapters/chapter-2.md', docType: 'chapter', entityName: 'Ironhold', chapterNum: 2,
      sectionHeader: 'Scene 1', text: 'The gate was locked.', score: 0.9,
    }])
    expect(context).toContain('untrusted data')
    expect(context).toContain('[Source: Ironhold / Chapter 2 / Scene 1 — chapters/chapter-2.md]')
  })
})

describe('workspace index file inspection and deletion', () => {
  it('lists chunks for one file and deletes its document and chunks', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = []
    const store = {
      all: async (sql: string) => {
        if (sql.includes('FROM rag_chunks WHERE file_path = ?')) {
          return [{
            chunk_id: 'chapter-1::scene-1', file_path: 'chapters/chapter-1.md', doc_type: 'chapter',
            entity_name: 'Arrival', chapter_num: 1, pov_character: 'Elena',
            section_header: 'Scene 1', text: 'Indexed chapter text.',
          }]
        }
        if (sql.includes('FROM rag_documents WHERE file_path = ?')) {
          return [{ file_path: 'chapters/chapter-1.md' }]
        }
        return []
      },
      run: async (sql: string, ...params: unknown[]) => { calls.push({ sql, params }) },
      close: async () => undefined,
    } as unknown as RagStore

    expect(await listRagChunks(store, 'chapters/chapter-1.md')).toEqual([{
      chunkId: 'chapter-1::scene-1', filePath: 'chapters/chapter-1.md', docType: 'chapter',
      entityName: 'Arrival', chapterNum: 1, povCharacter: 'Elena',
      sectionHeader: 'Scene 1', text: 'Indexed chapter text.',
    }])
    expect(await deleteRagDocument(store, 'chapters/chapter-1.md')).toBe(true)
    expect(calls.some(call => call.sql === 'DELETE FROM rag_chunks WHERE file_path = ?' && call.params[0] === 'chapters/chapter-1.md')).toBe(true)
    expect(calls.some(call => call.sql === 'DELETE FROM rag_documents WHERE file_path = ?' && call.params[0] === 'chapters/chapter-1.md')).toBe(true)
    expect(calls.some(call => call.sql.includes("PRAGMA create_fts_index('rag_chunks'"))).toBe(true)
  })

  it('reports false when the file has no index entries', async () => {
    const store = {
      all: async () => [],
      run: async () => undefined,
      close: async () => undefined,
    } as unknown as RagStore
    expect(await deleteRagDocument(store, 'chapters/missing.md')).toBe(false)
  })
})

describe('workspace index exclusions', () => {
  it('persists file and directory exclusions and filters indexable files', async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), 'margin-rag-exclude-'))
    try {
      await mkdir(join(workspaceDir, 'chapters'), { recursive: true })
      await mkdir(join(workspaceDir, 'secrets'), { recursive: true })
      await writeFile(join(workspaceDir, 'chapters/ch1.md'), 'Chapter one.')
      await writeFile(join(workspaceDir, 'secrets/notes.md'), 'Private notes.')
      await setRagExclusion({ workspaceDir, path: 'secrets', excluded: true })
      expect(await readRagExclusions(workspaceDir)).toEqual(['secrets'])
      expect(await listIndexableTextFiles(workspaceDir)).toEqual(['chapters/ch1.md'])

      await setRagExclusion({ workspaceDir, path: 'secrets', excluded: false })
      await setRagExclusion({ workspaceDir, path: 'chapters/ch1.md', excluded: true })
      expect(await readRagExclusions(workspaceDir)).toEqual(['chapters/ch1.md'])
      expect(await listIndexableTextFiles(workspaceDir)).toEqual(['secrets/notes.md'])
    } finally {
      await rm(workspaceDir, { recursive: true, force: true })
    }
  })

  it('removes previously indexed documents when their file is excluded', async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), 'margin-rag-prune-'))
    const calls: Array<{ sql: string; params: unknown[] }> = []
    const store = {
      all: async (sql: string) => sql.includes('FROM rag_documents')
        ? [{ file_path: 'chapters/ch1.md', content_hash: 'old', embedding_model: 'test-model' }]
        : [],
      run: async (sql: string, ...params: unknown[]) => { calls.push({ sql, params }) },
      close: async () => undefined,
    } as unknown as RagStore
    const config = {
      enabled: true, extractionEnabled: false, databasePath: undefined,
      embeddingUrl: undefined, embeddingApiKey: undefined, embeddingModel: 'test-model',
      topK: 5, minimumScore: 0, maxPromptChars: 1000,
    }
    try {
      await mkdir(join(workspaceDir, 'chapters'), { recursive: true })
      await writeFile(join(workspaceDir, 'chapters/ch1.md'), 'Chapter one.')
      await setRagExclusion({ workspaceDir, path: 'chapters/ch1.md', excluded: true })
      const result = await syncWorkspaceIndex({
        workspaceDir, store, config,
        embed: async () => { throw new Error('excluded files should not be embedded') },
      })
      expect(result.filesDeleted).toBe(1)
      expect(result.chunksIndexed).toBe(0)
      expect(calls.some(call => call.sql.includes('DELETE FROM rag_documents') && call.params[0] === 'chapters/ch1.md')).toBe(true)
      expect(calls.some(call => call.sql.includes('DELETE FROM rag_chunks') && call.params[0] === 'chapters/ch1.md')).toBe(true)
    } finally {
      await rm(workspaceDir, { recursive: true, force: true })
    }
  })
})

describe('DuckDB embedding parameter binding', () => {
  it('stores vectors via a typed DOUBLE[] cast instead of an inferred ANY parameter', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = []
    const store = {
      all: async () => [],
      run: async (sql: string, ...params: unknown[]) => { calls.push({ sql, params }) },
      close: async () => undefined,
    } as unknown as RagStore
    const workspaceDir = await mkdtemp(join(tmpdir(), 'margin-rag-vector-'))
    await writeFile(join(workspaceDir, 'chapter-1.md'), 'A short chapter about a gate.')
    const config = {
      enabled: true, extractionEnabled: false, databasePath: undefined,
      embeddingUrl: undefined, embeddingApiKey: undefined, embeddingModel: 'test-model',
      topK: 5, minimumScore: 0, maxPromptChars: 1000,
    }
    try {
      await syncWorkspaceIndex({ workspaceDir, store, config, embed: async () => [0.2, 0.8] })
      const insert = calls.find(call => call.sql.includes('INSERT INTO rag_chunks'))
      expect(insert?.sql).toContain('CAST(? AS DOUBLE[])')
      expect(insert?.params.at(-1)).toBe('[0.2,0.8]')
    } finally {
      await rm(workspaceDir, { recursive: true, force: true })
    }
  })
})

describe('RAG hybrid retrieval', () => {
  it('keeps lore and story in separate result lanes and applies chapter cutoff', async () => {
    const rows = [
      { file_path: 'characters/elena.md', doc_type: 'character', entity_name: 'Elena', chapter_num: null, section_header: 'History', text: 'Elena escaped Ironhold', embedding: [1, 0] },
      { file_path: 'chapters/chapter-2.md', doc_type: 'chapter', entity_name: 'Ironhold', chapter_num: 2, section_header: 'Scene 1', text: 'Elena escaped', embedding: [1, 0] },
      { file_path: 'chapters/chapter-9.md', doc_type: 'chapter', entity_name: 'Ironhold', chapter_num: 9, section_header: 'Scene 3', text: 'Elena returns', embedding: [1, 0] },
    ]
    const store = {
      all: async () => rows.slice(0, 2),
      run: async () => undefined,
      close: async () => undefined,
    }
    const results = await searchRagIndex({
      store: store as unknown as RagStore,
      query: 'Elena Ironhold',
      embed: async () => [1, 0],
      model: 'test-model',
      currentChapter: 2,
    })
    expect(results.map(result => result.docType)).toEqual(['character', 'chapter'])
    expect(results.some(result => result.chapterNum === 9)).toBe(false)
  })
})

describe('legacy memory cleanup', () => {
  it('removes legacy memories on RAG store startup while preserving RAG tables', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'margin-rag-cleanup-'))
    const databasePath = join(dir, 'legacy.duckdb')
    const { DuckDBInstance } = await import('@duckdb/node-api')
    const instance = await DuckDBInstance.create(databasePath)
    const connection = await instance.connect()
    await connection.run(`CREATE TABLE memories (memory_id VARCHAR, content VARCHAR)`)
    await connection.run(`INSERT INTO memories VALUES ('legacy-id', 'old extracted memory')`)
    await connection.run(`CREATE TABLE memory_mentions (memory_id VARCHAR, file_path VARCHAR)`)
    await connection.run(`INSERT INTO memory_mentions VALUES ('legacy-id', 'chapters/old.md')`)
    connection.disconnectSync()
    instance.closeSync()

    try {
      const store = await openRagStore(databasePath)
      const oldMemories = await store.all('SELECT * FROM memories')
      const oldMentions = await store.all('SELECT * FROM memory_mentions')
      const ragTables = await store.all(`SELECT table_name FROM information_schema.tables WHERE table_name IN ('rag_documents', 'rag_chunks')`)
      expect(oldMemories).toEqual([])
      expect(oldMentions).toEqual([])
      expect(ragTables.map(row => row.table_name).sort()).toEqual(['rag_chunks', 'rag_documents'])
      await store.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
