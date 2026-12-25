import { describe, expect, it } from 'vitest'
import { anchorClarificationQuestion, chapterFromClarification, resolveClarificationChapter, resolveTemporalSearchIntent } from './temporal-search.server'

describe('temporal workspace search intent', () => {
  it('uses the editor chapter as the current-state anchor', () => {
    expect(resolveTemporalSearchIntent('What is Matt currently wearing?', 16))
      .toEqual({ mode: 'current_state', anchorChapter: 16 })
  })

  it('uses an explicit chapter instead of the open editor chapter', () => {
    expect(resolveTemporalSearchIntent('What was Matt wearing in Chapter 12?', 16))
      .toEqual({ mode: 'at_chapter', anchorChapter: 12 })
  })

  it('does not infer an anchor from indexed chapters when the current chapter is unknown', () => {
    expect(resolveTemporalSearchIntent('What is Matt currently wearing?', null))
      .toEqual({ mode: 'current_state', anchorChapter: null })
  })

  it('creates a questionnaire prompt for an unknown current story anchor', () => {
    expect(anchorClarificationQuestion()).toMatchObject({
      id: 'temporal-anchor',
      question: expect.stringContaining('Which chapter'),
    })
  })

  it('parses only a positive chapter number from the anchor answer', () => {
    expect(chapterFromClarification('Chapter 12')).toBe(12)
    expect(chapterFromClarification('The open chapter is not tied to this story')).toBeNull()
    expect(chapterFromClarification('Chapter 0')).toBeNull()
  })

  it('does not accept an unanchored response as a resolved current-state chapter', () => {
    expect(resolveClarificationChapter('This is not tied to a chapter', null, 'current_state')).toBeNull()
  })

  it('keeps the known current-state anchor when a follow-up answer omits the anchor question', () => {
    expect(resolveClarificationChapter(undefined, 16, 'current_state')).toBe(16)
  })
})
