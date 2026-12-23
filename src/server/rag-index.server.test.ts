import { describe, expect, it } from 'vitest'
import { classifyDocument, currentChapterNumber, formatRagContext, parseWorkspaceDocument, searchRagIndex, type RagStore } from './rag-index.server'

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
