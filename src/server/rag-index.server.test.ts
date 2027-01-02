import { describe, expect, it, vi } from 'vitest'
import { chapterNumbersFromCurrentState, classifyDocument, currentChapterNumber, deleteRagDocument, DEFAULT_AGENT_RAG_PAGE_SIZE, DEFAULT_SEARCH_PAGE_SIZE, formatRagContext, formatRagScenes, hydrateRagScenes, listRagChunks, MAX_SEARCH_PAGE_SIZE, MAX_TEMPORAL_CHAPTERS, MAX_TEMPORAL_RESULTS, MAX_TEMPORAL_RESULTS_PER_CHAPTER, openRagStore, paginateRagResults, parseWorkspaceDocument, parseWorkspaceIndexDocument, ragDatabasePath, resolveAnchorChapter, searchRagIndex, searchTemporalRagEvidence, syncWorkspaceIndex, type RagStore } from './rag-index.server'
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

  it('keeps full parent scenes and splits long prose at paragraph boundaries', () => {
    const firstParagraph = Array.from({ length: 150 }, (_, index) => `word${index}`).join(' ')
    const secondParagraph = Array.from({ length: 150 }, (_, index) => `phrase${index}`).join(' ')
    const parsed = parseWorkspaceIndexDocument('chapters/chapter-4.md', `---\nchapter_num: 4\npov: Elena\ncharacters_present: Elena, Marcus\nlocation: Ashport Docks\ntimeline_marker: present\n---\n${firstParagraph}\n\n${secondParagraph}`)

    expect(parsed.scenes).toHaveLength(1)
    expect(parsed.scenes[0]?.text).toContain(`${firstParagraph}\n\n${secondParagraph}`)
    expect(parsed.chunks.length).toBeGreaterThan(1)
    expect(parsed.chunks[0]).toMatchObject({
      chunkType: 'prose', sceneNum: 1, povCharacter: 'Elena',
      charactersPresent: ['Elena', 'Marcus'], location: 'Ashport Docks', timelineMarker: 'present',
    })
    expect(parsed.chunks.every(chunk => chunk.sceneId === parsed.scenes[0]?.sceneId)).toBe(true)
    expect(parsed.chunks.every(chunk => chunk.text.includes('POV: Elena'))).toBe(true)
  })

  it('chunks an oversized single paragraph without dropping trailing words', () => {
    const words = Array.from({ length: 500 }, (_, index) => `word${index}`)
    const parsed = parseWorkspaceIndexDocument('chapters/chapter-4.md', words.join(' '))
    const combined = parsed.chunks.map(chunk => chunk.text.split(' — ')[1]).join(' ')

    expect(parsed.chunks.length).toBeGreaterThan(1)
    expect([...new Set(combined.split(/\s+/))]).toHaveLength(words.length)
    expect(combined).toContain(words[0]!)
    expect(combined).toContain(words.at(-1)!)
  })

  it('classifies explicit summary and lore documents into canonical retrieval types', () => {
    const summary = parseWorkspaceDocument('notes/ironhold.md', '---\ntype: scene_summary\nchapter_num: 3\n---\nElena enters Ironhold.')
    const lore = parseWorkspaceDocument('notes/ironhold-lore.md', '---\ndoc_type: lore\n---\nIronhold was built beneath the cliffs.')

    expect(summary[0]?.chunkType).toBe('scene_summary')
    expect(lore[0]?.chunkType).toBe('lore')
  })

  it('parses character lists and does not infer missing scene metadata', () => {
    const parsed = parseWorkspaceIndexDocument('chapters/chapter-1.md', '---\nchapter_num: 1\ncharacters_present:\n  - Elena\n  - Marcus\n---\nShe opened the door.')

    expect(parsed.chunks[0]).toMatchObject({ charactersPresent: ['Elena', 'Marcus'], location: null, timelineMarker: null })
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

  it('resolves chapter order from frontmatter and documented numeric filename patterns', () => {
    expect(currentChapterNumber('chapters/03-arrival.md', '# Arrival')).toBe(3)
    expect(currentChapterNumber('chapters/3_arrival.md', '# Arrival')).toBe(3)
    expect(currentChapterNumber('chapters/arrival.md', '# Arrival')).toBeNull()
  })

  it('reads multi-digit chapter numbers from chapter-NN filenames', () => {
    // Guards the chapter-16 -> 6 regression: the capture group must be parsed whole,
    // not indexed character-by-character.
    expect(currentChapterNumber('chapters/chapter-16.md', '# Chapter 16')).toBe(16)
    expect(currentChapterNumber('chapters/chapter-4.md', '# Chapter')).toBe(4)
    expect(currentChapterNumber('chapters/chapter-100.md', '# Chapter 100')).toBe(100)
  })

  it('prefers the active editor chapter over every fallback', async () => {
    const resolution = await resolveAnchorChapter({
      activeChapterPath: 'chapters/chapter-16.md',
      activeChapterContent: '# Chapter 16',
      lastFocusedChapterPath: 'chapters/chapter-06.md',
      lastFocusedChapterContent: '# Chapter 6',
      currentState: { current_state: { location: 'Chapter 6', description: 'The docks.' } },
    })
    expect(resolution).toEqual({ chapter: 16, path: 'chapters/chapter-16.md', source: 'active' })
  })

  it('falls back to the last-focused chapter when the editor is not a chapter', async () => {
    const resolution = await resolveAnchorChapter({
      activeChapterPath: 'characters/active.md',
      activeChapterContent: '# Cast',
      lastFocusedChapterPath: 'chapters/chapter-16.md',
      lastFocusedChapterContent: '# Chapter 16',
      currentState: { current_state: { location: '', description: '' } },
    })
    expect(resolution).toEqual({ chapter: 16, path: 'chapters/chapter-16.md', source: 'last-focused' })
  })

  it('does not let a failed last-focused read override a valid active chapter', async () => {
    const resolution = await resolveAnchorChapter({
      activeChapterPath: 'chapters/chapter-16.md',
      activeChapterContent: '# Chapter 16',
      lastFocusedChapterPath: 'chapters/chapter-06.md',
      lastFocusedChapterContent: null,
      currentState: { current_state: { location: '', description: '' } },
    })
    expect(resolution).toEqual({ chapter: 16, path: 'chapters/chapter-16.md', source: 'active' })
  })

  it('uses a single unambiguous current-state chapter reference as the last fallback', async () => {
    const resolution = await resolveAnchorChapter({
      activeChapterPath: 'characters/active.md',
      activeChapterContent: '# Cast',
      lastFocusedChapterPath: null,
      lastFocusedChapterContent: null,
      currentState: { current_state: { location: 'The docks', description: 'Matt waits in Chapter 6.' } },
    })
    expect(resolution).toEqual({ chapter: 6, path: null, source: 'current-state' })
  })

  it('treats conflicting current-state chapter references as unresolved', async () => {
    const resolution = await resolveAnchorChapter({
      activeChapterPath: null,
      activeChapterContent: null,
      lastFocusedChapterPath: null,
      lastFocusedChapterContent: null,
      currentState: { current_state: { location: 'Chapter 6', description: 'Later in Chapter 16.' } },
    })
    expect(resolution).toEqual({ chapter: null, path: null, source: 'none' })
  })

  it('returns no anchor when nothing identifies a chapter', async () => {
    const resolution = await resolveAnchorChapter({
      activeChapterPath: 'characters/active.md',
      activeChapterContent: '# Cast',
      lastFocusedChapterPath: null,
      lastFocusedChapterContent: null,
      currentState: { current_state: { location: '', description: '' } },
    })
    expect(resolution).toEqual({ chapter: null, path: null, source: 'none' })
  })

  it('extracts chapter numbers referenced in the current state', () => {
    expect(chapterNumbersFromCurrentState({ location: '', description: '' })).toEqual([])
    expect(chapterNumbersFromCurrentState({ location: 'Chapter 6', description: 'The docks.' })).toEqual([6])
    expect(chapterNumbersFromCurrentState({ location: '', description: '@chapters/chapter-16.md' })).toEqual([16])
    expect(chapterNumbersFromCurrentState(undefined)).toEqual([])
  })

  it('formats retrieved excerpts as cited, untrusted reference material', () => {
    const context = formatRagContext([{
      filePath: 'chapters/chapter-2.md', docType: 'chapter', chunkType: 'prose', entityName: 'Ironhold', chapterNum: 2,
      sceneNum: 1, sceneId: 'chapter-2::scene-1',
      sectionHeader: 'Scene 1', text: 'The gate was locked.', score: 0.9,
      relevance: { baseScore: 0.9, vectorScore: 0.9, keywordScore: 0, exactMatchBoost: 0, contextAdjustment: 0, profileAdjustment: 0, proximityAdjustment: 0, chapterDistance: 0, historicalIntent: false, futureRelative: false },
    }])
    expect(context).toContain('untrusted data')
    expect(context).toContain('[Source: Ironhold / Chapter 2 / Scene 1 · relevance 0.90 — chapters/chapter-2.md]')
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
            chunk_type: 'document', scene_num: null, scene_id: null, characters_present: '[]', location: null, timeline_marker: null,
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
      chunkType: 'document',
      entityName: 'Arrival', chapterNum: 1, povCharacter: 'Elena',
      sceneNum: null, sceneId: null, charactersPresent: [], location: null, timelineMarker: null,
      sectionHeader: 'Scene 1', text: 'Indexed chapter text.',
    }])
    expect(await deleteRagDocument(store, 'chapters/chapter-1.md')).toBe(true)
      expect(calls.some(call => call.sql === 'DELETE FROM rag_chunks WHERE file_path = ?' && call.params[0] === 'chapters/chapter-1.md')).toBe(true)
      expect(calls.some(call => call.sql === 'DELETE FROM rag_scenes WHERE file_path = ?' && call.params[0] === 'chapters/chapter-1.md')).toBe(true)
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
      await mkdir(join(workspaceDir, '.work', 'drafts', 'loop-test'), { recursive: true })
      await writeFile(join(workspaceDir, 'chapters/ch1.md'), 'Chapter one.')
      await writeFile(join(workspaceDir, 'secrets/notes.md'), 'Private notes.')
      await writeFile(join(workspaceDir, '.work', 'drafts', 'loop-test', 'draft.md'), 'Not indexable.')
      await setRagExclusion({ workspaceDir, path: 'secrets', excluded: true })
      expect(await readRagExclusions(workspaceDir)).toEqual(['secrets'])
      expect(await listIndexableTextFiles(workspaceDir)).toEqual(['chapters/ch1.md'])
      expect(await listIndexableTextFiles(workspaceDir)).not.toContain('.work/drafts/loop-test/draft.md')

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
      expect(calls.some(call => call.sql.includes('DELETE FROM rag_scenes') && call.params[0] === 'chapters/ch1.md')).toBe(true)
    } finally {
      await rm(workspaceDir, { recursive: true, force: true })
    }
  })

  it('retains the existing index when an indexed source disappears before it can be read', async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), 'margin-rag-disappeared-'))
    const runCalls: string[] = []
    const store = {
      all: async (sql: string) => sql.includes('FROM rag_documents')
        ? [{ file_path: 'chapters/gone.md', content_hash: 'old', embedding_model: 'test-model', index_version: '2' }]
        : [],
      run: async (sql: string) => { runCalls.push(sql) },
      close: async () => undefined,
    } as unknown as RagStore
    const config = {
      enabled: true, extractionEnabled: false, databasePath: undefined,
      embeddingUrl: undefined, embeddingApiKey: undefined, embeddingModel: 'test-model',
      topK: 5, minimumScore: 0, maxPromptChars: 1000,
    }

    try {
      await mkdir(join(workspaceDir, 'chapters'), { recursive: true })
      const result = await syncWorkspaceIndex({ workspaceDir, store, config, embed: async () => [1, 0], paths: ['chapters/gone.md'] })

      expect(result.failures).toEqual([{ path: 'chapters/gone.md', reason: 'The source file disappeared during indexing; retry sync.' }])
      expect(runCalls.some(sql => sql.includes('DELETE FROM rag_chunks'))).toBe(false)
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
  it('defines bounded, distinct defaults for UI and agent result pages', () => {
    expect(DEFAULT_SEARCH_PAGE_SIZE).toBe(20)
    expect(DEFAULT_AGENT_RAG_PAGE_SIZE).toBe(8)
    expect(MAX_SEARCH_PAGE_SIZE).toBe(50)
  })

  it('returns no candidates when vector dimensions do not match the active query', async () => {
    const store = {
      all: async () => [{ chunk_id: 'wrong-dimension', file_path: 'chapters/chapter-1.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Test', chapter_num: 1, scene_num: 1, scene_id: 'scene-1', section_header: 'Scene 1', text: 'Brass key.', embedding: [1, 0, 0] }],
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({ store: store as unknown as RagStore, query: 'brass key', embed: async () => [1, 0], model: 'test-model', currentChapter: null })

    expect(results).toEqual([])
  })

  it('embeds a complete sentence query and ranks excerpts by semantic relevance', async () => {
    const query = 'Where did Elena hide the brass key after escaping Ironhold?'
    const rows = [
      {
        chunk_id: 'relevant', file_path: 'chapters/chapter-2.md', doc_type: 'chapter', chunk_type: 'prose',
        entity_name: 'Ironhold Escape', chapter_num: 2, scene_num: 1, scene_id: 'relevant-scene',
        section_header: 'The escape', text: 'Elena tucked the brass key beneath a loose stone in the outer wall.',
        embedding: [0.8, 0.6],
      },
      {
        chunk_id: 'unrelated', file_path: 'chapters/chapter-3.md', doc_type: 'chapter', chunk_type: 'prose',
        entity_name: 'Market', chapter_num: 3, scene_num: 1, scene_id: 'unrelated-scene',
        section_header: 'Market day', text: 'The market stalls opened before sunrise.',
        embedding: [0.6, -0.8],
      },
    ]
    const store = {
      all: async () => rows,
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({
      store: store as unknown as RagStore,
      query,
      embed: async text => {
        expect(text).toBe(query)
        return [0.8, 0.6]
      },
      model: 'test-model',
      currentChapter: null,
    })

    expect(results.map(result => result.sceneId)).toEqual(['relevant-scene'])
  })

  it('can limit chapter evidence searches to a specified chapter using a supplied query vector', async () => {
    const rows = [
      { chunk_id: 'chapter-12-hit', file_path: 'chapters/chapter-12.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Chapter 12', chapter_num: 12, scene_num: 2, scene_id: 'chapter-12-scene-2', section_header: 'Scene 2', text: 'Matt wears the grey coat.', embedding: [1, 0] },
      { chunk_id: 'chapter-11-hit', file_path: 'chapters/chapter-11.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Chapter 11', chapter_num: 11, scene_num: 1, scene_id: 'chapter-11-scene-1', section_header: 'Scene 1', text: 'Matt wears the brown coat.', embedding: [1, 0] },
      { chunk_id: 'chapter-13-future', file_path: 'chapters/chapter-13.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Chapter 13', chapter_num: 13, scene_num: 1, scene_id: 'chapter-13-scene-1', section_header: 'Scene 1', text: 'Matt wears the black coat.', embedding: [1, 0] },
    ]
    const sqlCalls: Array<{ sql: string; params: unknown[] }> = []
    const store = {
      all: async (sql: string, ...params: unknown[]) => {
        sqlCalls.push({ sql, params })

        return sql.includes('FROM rag_chunks') && !sql.includes('match_bm25')
          ? rows.filter(row => row.chapter_num === Number(params[0]))
          : []
      },
      run: async () => undefined,
      close: async () => undefined,
    }
    const embed = vi.fn(async () => [0, 1])

    const results = await searchRagIndex({
      store: store as unknown as RagStore,
      query: 'Matt clothing',
      embed,
      queryVector: [1, 0],
      model: 'test-model',
      currentChapter: 16,
      chapterNumber: 12,
      temporalSearch: true,
      scoring: { minimumScore: 0 },
    })

    expect(results.map(result => result.chapterNum)).toEqual([12])
    expect(results[0]?.relevance.vectorScore).toBe(1)
    expect(results[0]?.score).toBe(results[0]?.relevance.baseScore + results[0]?.relevance.proximityAdjustment + results[0]?.relevance.profileAdjustment + results[0]?.relevance.contextAdjustment)
    expect(embed).not.toHaveBeenCalled()
    expect(sqlCalls.some(call => call.sql.includes('chapter_num = ?') && call.params[0] === 12)).toBe(true)
  })

  it('searches the current chapter and prior indexed chapters in chronology order without mixing recency into relevance', async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), 'margin-rag-temporal-'))
    const config = {
      enabled: true,
      databasePath: undefined,
      embeddingUrl: 'http://embedding.test/v1',
      embeddingApiKey: undefined,
      embeddingModel: 'test-model',
      topK: 5,
      minimumScore: 0.4,
      maxPromptChars: 1000,
    }
    const databasePath = ragDatabasePath(config, workspaceDir)
    const store = await openRagStore(databasePath)

    try {
      await store.run(`INSERT INTO rag_chunks
        (chunk_id, file_path, doc_type, entity_name, chapter_num, scene_num, scene_id, chunk_type, section_header, text, embedding)
        VALUES
        ('c16-low', 'chapters/chapter-16.md', 'chapter', 'Chapter 16', 16, 2, 'chapter-16-scene-2', 'prose', 'Scene 2', 'Matt wears the grey coat.', CAST('[0.6,0.8]' AS DOUBLE[])),
        ('c15-high', 'chapters/chapter-15.md', 'chapter', 'Chapter 15', 15, 3, 'chapter-15-scene-3', 'prose', 'Scene 3', 'Matt changes into a red coat.', CAST('[1,0]' AS DOUBLE[])),
        ('c14-threshold', 'chapters/chapter-14.md', 'chapter', 'Chapter 14', 14, 1, 'chapter-14-scene-1', 'prose', 'Scene 1', 'Unrelated weather event.', CAST('[0.42,0.9075]' AS DOUBLE[])),
        ('c12-older', 'chapters/chapter-12.md', 'chapter', 'Chapter 12', 12, 1, 'chapter-12-scene-1', 'prose', 'Scene 1', 'Matt owns a blue coat.', CAST('[1,0]' AS DOUBLE[])),
        ('c17-future', 'chapters/chapter-17.md', 'chapter', 'Chapter 17', 17, 1, 'chapter-17-scene-1', 'prose', 'Scene 1', 'Matt wears a black coat.', CAST('[1,0]' AS DOUBLE[]))`)

      const results = await searchTemporalRagEvidence({
        workspaceDir,
        config,
        query: 'Matt clothing',
        queryVector: [1, 0],
        anchorChapter: 16,
      })

      expect(results.map(result => result.chapterNum)).toEqual([16, 15, 14, 12])
      expect(results.map(result => result.isAnchorChapter)).toEqual([true, false, false, false])
      expect(results.map(result => result.temporalDistance)).toEqual([0, 1, 2, 4])
      expect(results[0]?.relevance.vectorScore).toBeCloseTo(0.6)
      expect(results[0]?.score).toBeCloseTo(
        (results[0]?.relevance.baseScore ?? 0)
          + (results[0]?.relevance.proximityAdjustment ?? 0)
          + (results[0]?.relevance.profileAdjustment ?? 0)
          + (results[0]?.relevance.contextAdjustment ?? 0),
      )
      expect(results[0]?.relevance.proximityAdjustment).toBe(0)
      expect(results[1]?.score).toBeGreaterThan(results[0]?.score ?? 0)
      expect(results.some(result => result.chapterNum === 17)).toBe(false)
    } finally {
      await store.close()
      await rm(workspaceDir, { recursive: true, force: true })
    }
  })

  it('keeps temporal retrieval chapter and result budgets bounded', () => {
    expect(MAX_TEMPORAL_CHAPTERS).toBe(12)
    expect(MAX_TEMPORAL_RESULTS_PER_CHAPTER).toBe(8)
    expect(MAX_TEMPORAL_RESULTS).toBe(24)
  })

  it('keeps lore and story in separate result lanes without excluding future chapters', async () => {
    const rows = [
      { file_path: 'characters/elena.md', doc_type: 'character', entity_name: 'Elena', chapter_num: null, section_header: 'History', text: 'Elena escaped Ironhold', embedding: [1, 0] },
      { file_path: 'chapters/chapter-2.md', doc_type: 'chapter', entity_name: 'Ironhold', chapter_num: 2, section_header: 'Scene 1', text: 'Elena escaped', embedding: [1, 0] },
      { file_path: 'chapters/chapter-9.md', doc_type: 'chapter', entity_name: 'Ironhold', chapter_num: 9, section_header: 'Scene 3', text: 'Elena returns', embedding: [1, 0] },
    ]
    const store = {
      all: async () => rows,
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
    expect(results.map(result => result.docType)).toEqual(['character', 'chapter', 'chapter'])
    expect(results.some(result => result.chapterNum === 9)).toBe(true)
  })

  it('keeps relevant distant and future chapters while scoring nearby chapters higher', async () => {
    const rows = [
      { chunk_id: 'near', file_path: 'chapters/chapter-9.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Arrival', chapter_num: 9, scene_num: 1, scene_id: 'near-scene', section_header: 'Scene 1', text: 'Elena meets Marcus at the station.', embedding: [1, 0] },
      { chunk_id: 'far', file_path: 'chapters/chapter-2.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Meeting', chapter_num: 2, scene_num: 1, scene_id: 'far-scene', section_header: 'Scene 1', text: 'Elena met Marcus at the station years earlier.', embedding: [1, 0] },
      { chunk_id: 'future', file_path: 'chapters/chapter-12.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Return', chapter_num: 12, scene_num: 1, scene_id: 'future-scene', section_header: 'Scene 1', text: 'Elena meets Marcus at the station again.', embedding: [1, 0] },
    ]
    const store = {
      all: async () => rows,
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({
      store: store as unknown as RagStore,
      query: 'Elena meets Marcus at the station',
      embed: async () => [1, 0],
      model: 'test-model',
      currentChapter: 9,
      profile: 'continuity',
      scoring: { minimumScore: 0.45 },
    })

    expect(results).toContainEqual(expect.objectContaining({ sceneId: 'far-scene' }))
    expect(results.map(result => result.sceneId)).toContain('future-scene')
    expect(results[0]?.sceneId).toBe('near-scene')
    expect(results.find(result => result.sceneId === 'future-scene')?.relevance?.futureRelative).toBe(true)
  })

  it('returns all above-threshold matches before applying result pagination', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      chunk_id: `chapter-${index + 1}`,
      file_path: `chapters/chapter-${index + 1}.md`,
      doc_type: 'chapter',
      chunk_type: 'prose',
      entity_name: `Chapter ${index + 1}`,
      chapter_num: index + 1,
      scene_num: 1,
      scene_id: `scene-${index + 1}`,
      section_header: 'Scene 1',
      text: 'Elena finds the key.',
      embedding: [1, 0],
    }))
    const store = {
      all: async () => rows,
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({
      store: store as unknown as RagStore,
      query: 'Elena key',
      embed: async () => [1, 0],
      model: 'test-model',
      currentChapter: null,
      scoring: { minimumScore: 0.45 },
    })

    expect(results).toHaveLength(12)
  })

  it('does not penalize distant matches when the query explicitly asks about history', async () => {
    const rows = [
      { chunk_id: 'near', file_path: 'chapters/chapter-9.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Arrival', chapter_num: 9, scene_num: 1, scene_id: 'near-scene', section_header: 'Scene 1', text: 'Elena meets Marcus at the station.', embedding: [1, 0] },
      { chunk_id: 'past', file_path: 'chapters/chapter-2.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'First meeting', chapter_num: 2, scene_num: 1, scene_id: 'past-scene', section_header: 'Scene 1', text: 'Elena first met Marcus at the station.', embedding: [1, 0] },
    ]
    const store = {
      all: async () => rows,
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({
      store: store as unknown as RagStore,
      query: 'What happened when Elena first met Marcus?',
      embed: async () => [1, 0],
      model: 'test-model',
      currentChapter: 9,
      profile: 'continuity',
      scoring: { minimumScore: 0 },
    })

    expect(results.find(result => result.sceneId === 'past-scene')?.relevance?.proximityAdjustment).toBe(0)
  })

  it('keeps canonical character and lore scores independent of chapter distance', async () => {
    const store = {
      all: async () => [{
        chunk_id: 'character', file_path: 'characters/elena.md', doc_type: 'character', chunk_type: 'character_sheet',
        entity_name: 'Elena', chapter_num: 1, scene_num: null, scene_id: null, section_header: 'History',
        text: 'Elena keeps a silver key.', embedding: [1, 0],
      }],
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({
      store: store as unknown as RagStore,
      query: 'Elena silver key',
      embed: async () => [1, 0],
      model: 'test-model',
      currentChapter: 9,
      profile: 'continuity',
    })

    expect(results[0]?.relevance.chapterDistance).toBe(8)
    expect(results[0]?.relevance.proximityAdjustment).toBe(0)
  })

  it('retains earlier-event proximity penalties when asking for a historical match', async () => {
    const store = {
      all: async () => [{
        chunk_id: 'old-event', file_path: 'chapters/chapter-1.md', doc_type: 'chapter', chunk_type: 'prose',
        entity_name: 'First meeting', chapter_num: 1, scene_num: 1, scene_id: 'old-event',
        section_header: 'Scene 1', text: 'Elena and Marcus first met at the station.', embedding: [1, 0],
      }],
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({
      store: store as unknown as RagStore,
      query: 'What happened when Elena first met Marcus?',
      embed: async () => [1, 0],
      model: 'test-model',
      currentChapter: 9,
      profile: 'continuity',
      scoring: { minimumScore: 0 },
    })

    expect(results[0]?.relevance.historicalIntent).toBe(true)
    expect(results[0]?.relevance.proximityAdjustment).toBe(0)
  })

  it('recognizes questions explicitly referring to an earlier event', async () => {
    const store = {
      all: async () => [{
        chunk_id: 'old-event', file_path: 'chapters/chapter-1.md', doc_type: 'chapter', chunk_type: 'prose',
        entity_name: 'Station argument', chapter_num: 1, scene_num: 1, scene_id: 'old-event',
        section_header: 'Scene 1', text: 'The argument at the station ended with a promise.', embedding: [1, 0],
      }],
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({
      store: store as unknown as RagStore,
      query: 'What happened during their argument? ',
      embed: async () => [1, 0],
      model: 'test-model',
      currentChapter: 9,
      scoring: { minimumScore: 0 },
    })

    expect(results[0]?.relevance.historicalIntent).toBe(true)
    expect(results[0]?.relevance.proximityAdjustment).toBe(0)
  })

  it('applies a lower proximity penalty to future-relative results than distant past matches', async () => {
    const rows = [
      { chunk_id: 'near-past', file_path: 'chapters/chapter-8.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Near past', chapter_num: 8, scene_num: 1, scene_id: 'near-past', section_header: 'Scene 1', text: 'Elena finds the silver key.', embedding: [1, 0] },
      { chunk_id: 'future', file_path: 'chapters/chapter-10.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Future', chapter_num: 10, scene_num: 1, scene_id: 'future', section_header: 'Scene 1', text: 'Elena finds the silver key.', embedding: [1, 0] },
    ]
    const store = {
      all: async () => rows,
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({
      store: store as unknown as RagStore,
      query: 'Elena silver key',
      embed: async () => [1, 0],
      model: 'test-model',
      currentChapter: 9,
      scoring: { minimumScore: 0 },
    })

    expect(results.find(result => result.sceneId === 'future')?.relevance.futureRelative).toBe(true)
    expect(results.find(result => result.sceneId === 'future')?.relevance.proximityAdjustment)
      .toBeGreaterThan(results.find(result => result.sceneId === 'near-past')?.relevance.proximityAdjustment ?? -Infinity)
  })

  it('paginates ranked results without losing later matches and diversifies each page', async () => {
    const results = [
      { filePath: 'chapters/1.md', docType: 'chapter' as const, chunkType: 'prose' as const, entityName: 'A', chapterNum: 1, sceneNum: 1, sceneId: 'scene-a', sectionHeader: null, text: 'A1', score: 0.9, relevance: { baseScore: 0.9, vectorScore: 0.9, keywordScore: 0, exactMatchBoost: 0, contextAdjustment: 0, profileAdjustment: 0, proximityAdjustment: 0, chapterDistance: null, historicalIntent: false, futureRelative: false } },
      { filePath: 'chapters/1.md', docType: 'chapter' as const, chunkType: 'prose' as const, entityName: 'A', chapterNum: 1, sceneNum: 1, sceneId: 'scene-a', sectionHeader: null, text: 'A2', score: 0.8, relevance: { baseScore: 0.8, vectorScore: 0.8, keywordScore: 0, exactMatchBoost: 0, contextAdjustment: 0, profileAdjustment: 0, proximityAdjustment: 0, chapterDistance: null, historicalIntent: false, futureRelative: false } },
      { filePath: 'chapters/2.md', docType: 'chapter' as const, chunkType: 'prose' as const, entityName: 'B', chapterNum: 2, sceneNum: 1, sceneId: 'scene-b', sectionHeader: null, text: 'B1', score: 0.7, relevance: { baseScore: 0.7, vectorScore: 0.7, keywordScore: 0, exactMatchBoost: 0, contextAdjustment: 0, profileAdjustment: 0, proximityAdjustment: 0, chapterDistance: null, historicalIntent: false, futureRelative: false } },
    ]

    const page = paginateRagResults(results, { offset: 0, limit: 2 })
    const nextPage = paginateRagResults(results, { offset: page.nextOffset ?? 0, limit: 2 })

    expect(page.results.map(result => result.text)).toEqual(['A1', 'B1'])
    expect(page).toMatchObject({ totalResults: 3, nextOffset: 2 })
    expect(nextPage.results.map(result => result.text)).toEqual(['A2'])
    expect(nextPage.nextOffset).toBeNull()
  })

  it('uses the lore profile to rank canonical knowledge before relevant prose', async () => {
    const rows = [
      { chunk_id: 'prose', file_path: 'chapters/chapter-2.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Ironhold', chapter_num: 2, scene_num: 1, scene_id: 'scene-2-1', section_header: 'Scene 1', text: 'Ironhold has a silver gate.', embedding: [1, 0] },
      { chunk_id: 'lore', file_path: 'world/ironhold.md', doc_type: 'world', chunk_type: 'lore', entity_name: 'Ironhold', chapter_num: null, scene_num: null, scene_id: null, section_header: 'Architecture', text: 'Ironhold has a silver gate.', embedding: [1, 0] },
    ]
    const store = {
      all: async (_sql: string, ...params: unknown[]) => params.length && Number(params[0]) === 2
        ? rows.filter(row => row.doc_type !== 'chapter' || row.chapter_num === null || row.chapter_num <= Number(params[0]))
        : rows,
      run: async () => undefined,
      close: async () => undefined,
    }
    const search = (candidateRows: typeof rows) => searchRagIndex({
      store: { ...store, all: async () => candidateRows } as unknown as RagStore,
      query: 'Ironhold silver gate', embed: async () => [1, 0], model: 'test-model',
      currentChapter: null, profile: 'lore',
    })

    const canonicalResults = await search(rows)
    const fallbackResults = await search(rows.slice(0, 1))

    expect(canonicalResults.map(result => result.chunkType)).toEqual(['lore', 'prose'])
    expect(fallbackResults.map(result => result.chunkType)).toEqual(['prose'])
  })

  it('scores summaries from both earlier and later chapters against the active chapter', async () => {
    const rows = [
      { chunk_id: 'summary-2', file_path: 'summaries/chapter-2-summary.md', doc_type: 'document', chunk_type: 'scene_summary', entity_name: 'Chapter 2', chapter_num: 2, scene_num: 1, scene_id: 'summary-scene-2', text: 'Elena finds the key.', embedding: [1, 0] },
      { chunk_id: 'summary-7', file_path: 'summaries/chapter-7-summary.md', doc_type: 'document', chunk_type: 'scene_summary', entity_name: 'Chapter 7', chapter_num: 7, scene_num: 1, scene_id: 'summary-scene-7', text: 'Elena finds the key.', embedding: [1, 0] },
    ]
    const store = {
      all: async () => rows,
      run: async () => undefined,
      close: async () => undefined,
    }
    const results = await searchRagIndex({
      store: store as unknown as RagStore, query: 'Elena key', embed: async () => [1, 0],
      model: 'test-model', currentChapter: 3, profile: 'continuity',
    })

    expect(results.map(result => result.sceneId)).toEqual(['summary-scene-2', 'summary-scene-7'])
    expect(results.find(result => result.sceneId === 'summary-scene-2')?.relevance?.proximityAdjustment).toBeCloseTo(-0.00375)
    expect(results.find(result => result.sceneId === 'summary-scene-7')?.relevance?.proximityAdjustment).toBeCloseTo(-0.005)
  })

  it('returns the parent scene identifier with a child-beat retrieval hit', async () => {
    const store = {
      all: async () => [{ chunk_id: 'beat-1', file_path: 'chapters/chapter-2.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Ironhold', chapter_num: 2, scene_num: 3, scene_id: 'chapter-2-scene-3', section_header: 'Scene 3', text: 'Elena dropped the key.', embedding: [1, 0] }],
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({
      store: store as unknown as RagStore, query: 'dropped the key', embed: async () => [1, 0],
      model: 'test-model', currentChapter: 2,
    })

    expect(results[0]).toMatchObject({ chunkType: 'prose', sceneNum: 3, sceneId: 'chapter-2-scene-3' })
  })

  it('penalizes explicit character, location, and timeline conflicts instead of filtering them', async () => {
    const rows = [
      { chunk_id: 'match', file_path: 'chapters/chapter-2.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Dock', chapter_num: 2, scene_num: 1, scene_id: 'match-scene', pov_character: 'Elena', characters_present: '["Elena","Marcus"]', location: 'Ashport Docks', timeline_marker: 'present', section_header: 'Scene 1', text: 'Elena finds the silver key.', embedding: [1, 0] },
      { chunk_id: 'other-place', file_path: 'chapters/chapter-2b.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Town', chapter_num: 2, scene_num: 1, scene_id: 'town-scene', pov_character: 'Elena', characters_present: '["Elena"]', location: 'Ironhold', timeline_marker: 'present', section_header: 'Scene 1', text: 'Elena finds the silver key.', embedding: [1, 0] },
      { chunk_id: 'future', file_path: 'chapters/chapter-9.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Dock', chapter_num: 9, scene_num: 1, scene_id: 'future-scene', pov_character: 'Elena', characters_present: '["Elena"]', location: 'Ashport Docks', timeline_marker: 'present', section_header: 'Scene 1', text: 'Elena finds the silver key.', embedding: [1, 0] },
      { chunk_id: 'flashback', file_path: 'chapters/chapter-2.md', doc_type: 'chapter', chunk_type: 'prose', entity_name: 'Dock', chapter_num: 2, scene_num: 2, scene_id: 'past-scene', pov_character: 'Elena', characters_present: '["Elena"]', location: 'Ashport Docks', timeline_marker: 'flashback', section_header: 'Scene 2', text: 'Elena finds the silver key.', embedding: [1, 0] },
    ]
    const store = {
      all: async () => rows,
      run: async () => undefined,
      close: async () => undefined,
    }

    const results = await searchRagIndex({
      store: store as unknown as RagStore, query: 'Elena silver key', embed: async () => [1, 0],
      model: 'test-model', currentChapter: 2, profile: 'continuity',
      scoring: { presentCharacters: ['Marcus'], location: 'Ashport Docks', timelineMarker: 'present' },
    })

    expect(results.map(result => result.sceneId)).toEqual(['match-scene', 'future-scene', 'town-scene', 'past-scene'])
    expect(results.find(result => result.sceneId === 'town-scene')?.relevance?.contextAdjustment).toBe(-0.2)
    expect(results.find(result => result.sceneId === 'past-scene')?.relevance?.contextAdjustment).toBe(-0.2)
  })

  it('uses real DuckDB BM25 matches alongside vectors and ranks a proper-noun match first', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'margin-rag-bm25-'))
    const store = await openRagStore(join(directory, 'index.duckdb'))
    try {
      await store.run(`INSERT INTO rag_chunks (chunk_id, file_path, doc_type, entity_name, chapter_num, scene_num, scene_id, chunk_type, characters_present, text, embedding)
        VALUES ('named', 'chapters/chapter-2.md', 'chapter', 'Ironhold', 2, 1, 'scene-2-1', 'prose', '[]', 'The brass key was hidden in Ironhold.', CAST(? AS DOUBLE[])),
               ('semantic', 'chapters/chapter-3.md', 'chapter', 'Arrival', 3, 1, 'scene-3-1', 'prose', '[]', 'A metal object vanished in the fortress.', CAST(? AS DOUBLE[]))`, '[1,0]', '[0,1]')
      await store.run("PRAGMA create_fts_index('rag_chunks', 'chunk_id', 'text', overwrite = 1)")

      const results = await searchRagIndex({
        store, query: 'brass key Ironhold', embed: async () => [1, 0], model: 'test-model', currentChapter: null,
      })

      expect(results[0]?.filePath).toBe('chapters/chapter-2.md')
      expect(results[0]?.score).toBeGreaterThan(0.45)
    } finally {
      await store.close()
      await rm(directory, { recursive: true, force: true })
    }
  })
})

describe('parent scene hydration', () => {
  it('hydrates deduplicated parent scenes within a character budget', async () => {
    const sceneText = 'A complete scene with its prose rhythm and dialogue.'
    const store = {
      all: async () => [{
        scene_id: 'chapter-1::scene-1', file_path: 'chapters/chapter-1.md', doc_type: 'chapter',
        entity_name: 'Arrival', chapter_num: 1, scene_num: 1, pov_character: 'Elena',
        characters_present: '["Elena","Marcus"]', location: 'Ashport', timeline_marker: 'present', text: sceneText,
      }],
      run: async () => undefined,
      close: async () => undefined,
    } as unknown as RagStore

    const scenes = await hydrateRagScenes(store, ['chapter-1::scene-1', 'chapter-1::scene-1'], 20)
    const context = formatRagScenes(scenes)

    expect(scenes).toHaveLength(1)
    expect(scenes[0]?.text).toBe(sceneText.slice(0, 20))
    expect(context).toContain('PARENT SCENES')
    expect(context).toContain('untrusted reference material')
  })

  it('includes canonical chunk context in lore formatting without fetching parent scenes', () => {
    const context = formatRagContext([{
      filePath: 'world/ironhold.md', docType: 'world', chunkType: 'lore', entityName: 'Ironhold',
      chapterNum: null, sceneNum: null, sceneId: null, sectionHeader: 'Architecture',
      text: 'Ironhold was built beneath the cliffs.', score: 0.9,
      relevance: { baseScore: 0.9, vectorScore: 0.9, keywordScore: 0, exactMatchBoost: 0, contextAdjustment: 0, profileAdjustment: 0, proximityAdjustment: 0, chapterDistance: null, historicalIntent: false, futureRelative: false },
    }])

    expect(context).toContain('Ironhold was built beneath the cliffs.')
    expect(context).not.toContain('PARENT SCENES')
  })

  it('stores parent scenes and all child beats in the workspace index', async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), 'margin-rag-parent-sync-'))
    const config = {
      enabled: true, extractionEnabled: false, databasePath: undefined,
      embeddingUrl: undefined, embeddingApiKey: undefined, embeddingModel: 'test-model',
      topK: 5, minimumScore: 0, maxPromptChars: 1000,
    }

    try {
      await mkdir(join(workspaceDir, 'chapters'), { recursive: true })
      await writeFile(join(workspaceDir, 'chapters/chapter-1.md'), 'Elena sees the key.\n\nMarcus closes the door.')
      const store = await openRagStore(join(workspaceDir, 'rag.duckdb'))
      try {
        await syncWorkspaceIndex({ workspaceDir, store, config, embed: async () => [1, 0] })
        const chunks = await listRagChunks(store, 'chapters/chapter-1.md')
        const scenes = await hydrateRagScenes(store, chunks.map(chunk => chunk.sceneId).filter((sceneId): sceneId is string => Boolean(sceneId)))

        expect(chunks).toHaveLength(1)
        expect(scenes).toHaveLength(1)
        expect(scenes[0]?.text).toContain('Marcus closes the door.')
      } finally {
        await store.close()
      }
    } finally {
      await rm(workspaceDir, { recursive: true, force: true })
    }
  })
})

describe('workspace-scoped RAG databases', () => {
  it('keeps identical relative file paths isolated across workspace indexes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'margin-rag-workspaces-'))
    const workspaceA = join(root, 'workspace-a')
    const workspaceB = join(root, 'workspace-b')
    const config = {
      enabled: true, extractionEnabled: false, databasePath: undefined,
      embeddingUrl: undefined, embeddingApiKey: undefined, embeddingModel: 'test-model',
      topK: 5, minimumScore: 0, maxPromptChars: 1000,
    }

    await mkdir(join(workspaceA, 'chapters'), { recursive: true })
    await mkdir(join(workspaceB, 'chapters'), { recursive: true })
    await writeFile(join(workspaceA, 'chapters/chapter-1.md'), 'Elena keeps the silver key.')
    await writeFile(join(workspaceB, 'chapters/chapter-1.md'), 'Marcus hides the bronze coin.')

    try {
      const databaseA = ragDatabasePath(config, workspaceA)
      const databaseB = ragDatabasePath(config, workspaceB)
      expect(databaseA).not.toBe(databaseB)
      expect(ragDatabasePath(config, workspaceA)).toBe(databaseA)
      expect(ragDatabasePath({ ...config, databasePath: join(root, 'configured-rag.duckdb') }, workspaceA))
        .not.toBe(ragDatabasePath({ ...config, databasePath: join(root, 'configured-rag.duckdb') }, workspaceB))

      for (const [workspaceDir, databasePath] of [[workspaceA, databaseA], [workspaceB, databaseB]]) {
        const store = await openRagStore(databasePath)
        try {
          await syncWorkspaceIndex({ workspaceDir, store, config, embed: async () => [1, 0] })
        } finally {
          await store.close()
        }
      }

      const storeA = await openRagStore(databaseA)
      const storeB = await openRagStore(databaseB)
      try {
        const [resultsA, resultsB] = await Promise.all([
          searchRagIndex({ store: storeA, query: 'silver key', embed: async () => [1, 0], model: 'test-model', currentChapter: null }),
          searchRagIndex({ store: storeB, query: 'bronze coin', embed: async () => [1, 0], model: 'test-model', currentChapter: null }),
        ])

        expect(resultsA.map(result => result.text).join('\n')).toContain('Elena keeps the silver key.')
        expect(resultsA.map(result => result.text).join('\n')).not.toContain('Marcus hides the bronze coin.')
        expect(resultsB.map(result => result.text).join('\n')).toContain('Marcus hides the bronze coin.')
        expect(resultsB.map(result => result.text).join('\n')).not.toContain('Elena keeps the silver key.')
      } finally {
        await Promise.all([storeA.close(), storeB.close()])
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('legacy data preservation', () => {
  it('leaves unrelated existing tables and records untouched while creating RAG tables', async () => {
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
      expect(oldMemories).toEqual([{ memory_id: 'legacy-id', content: 'old extracted memory' }])
      expect(oldMentions).toEqual([{ memory_id: 'legacy-id', file_path: 'chapters/old.md' }])
      expect(ragTables.map(row => row.table_name).sort()).toEqual(['rag_chunks', 'rag_documents'])
      await store.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
