import { describe, it, expect } from 'vitest'
import { cleanRead, hasInlineComments } from './cleanRead'
import {
  splitFences,
  stripCommentChunk,
  stripComments,
  hasComments,
  findComments,
} from './markdownComments'

describe('splitFences', () => {
  it('splits code from prose', () => {
    const t = 'before\n```\ncode\n```\nafter\n'
    expect(splitFences(t)).toEqual([
      { code: false, text: 'before\n' },
      { code: true, text: '```\ncode\n```\n' },
      { code: false, text: 'after\n' },
    ])
  })

  it('treats inline backticks as prose, not fences', () => {
    const t = 'a `code span` b\n'
    expect(splitFences(t)).toEqual([{ code: false, text: 'a `code span` b\n' }])
  })
})

describe('stripCommentChunk', () => {
  it('removes whole comment lines and inline comments', () => {
    const input = 'one <!-- c --> two\n<!-- only -->\nthree\n'
    expect(stripCommentChunk(input)).toBe('one two\nthree\n')
  })

  it('collapses a comment leading line and left-strips', () => {
    const input = '  <!-- note -->\nvisible\n'
    expect(stripCommentChunk(input)).toBe('visible\n')
  })

  it('note: it is fence-unaware; caller handles code blocks', () => {
    // stripCommentChunk does not know fences; cleanRead/stripComments do.
    const input = 'c <!-- not here -->\n```\n<!-- x -->\n```\n'
    expect(stripCommentChunk(input)).toBe('c\n```\n```\n')
  })
})

describe('stripComments', () => {
  it('fence-aware, strips comments, collapses blank runs, ends with one newline', () => {
    const input = 'a\n\n\n<!-- c -->\n```\n<!-- kept -->\n```\nb\n'
    expect(stripComments(input)).toBe('a\n\n```\n<!-- kept -->\n```\nb\n')
  })
})

describe('findComments', () => {
  it('reports html and percent tokens with absolute offsets, excluding code blocks', () => {
    const text = 'a <!-- html --> b\n%% block %%\nc\n```\n<!-- code -->\n```\n'
    const toks = findComments(text)
    expect(toks).toHaveLength(2)
    expect(toks[0].style).toBe('html')
    expect(toks[0].inner).toBe(' html ')
    expect(toks[1].style).toBe('percent')
    expect(toks[1].inner).toBe(' block ')
  })
})

describe('hasComments', () => {
  it('detects comments and stray delimiters', () => {
    expect(hasComments('a <!-- b --> c')).toBe(true)
    expect(hasComments('<!-- unclosed')).toBe(true)
  })
  it('ignores comments in code blocks', () => {
    expect(hasComments('```\n<!-- not a comment -->\n```')).toBe(false)
  })
})

describe('cleanRead prose', () => {
  const header = '[Notes](.context/ch01.md)'

  it('strips notes line, internal links, comments; keeps images and urls', () => {
    const input =
      `${header}\n\nIntro.\n\n` +
      '<!-- setup --> A scene with [Mo Chi](../kb/characters/mo-chi.md) ' +
      'and [image](../kb/world/map.md)] and ![Map](assets/map.png "cap") ' +
      'see https://example.com and mailto:a@b.com.\n\n' +
      '```\n<!-- not stripped -->\n```\n'
    expect(cleanRead(input, { mode: 'prose' })).toBe(
      'Intro.\n\n' +
        'A scene with Mo Chi and image] and ![Map](assets/map.png "cap") ' +
        'see https://example.com and mailto:a@b.com.\n\n' +
        '```\n<!-- not stripped -->\n```\n',
    )
  })

  it('preserves a comment that is not the first non-empty line', () => {
    const input = 'Not a notes line.\n\n<!-- c -->x\n'
    expect(cleanRead(input, { mode: 'prose' })).toBe('Not a notes line.\n\nx\n')
  })

  it('strips a multiline comment and a %% block comment', () => {
    expect(cleanRead('<!-- multi\nline --> text\n', { mode: 'prose' })).toBe('text\n')
    expect(cleanRead('%% block %%\n[link](../kb/x.md)\n', { mode: 'prose' })).toBe('link\n')
  })

  it('focus keeps internal links and the notes line, only strips comments', () => {
    const input = `${header}\n\n[text](../kb/y.md) <!-- c -->\n`
    expect(cleanRead(input, { mode: 'focus' })).toBe(
      `${header}\n\n[text](../kb/y.md)\n`,
    )
  })

  it('keepNotesLink keeps the notes line in prose (links still unwrapped)', () => {
    const input = '[Notes](.context/x.md)\n\nbody\n'
    expect(cleanRead(input, { mode: 'prose', keepNotesLink: true })).toBe('Notes\n\nbody\n')
  })

  it('focus keeps percent comments only stripped and links intact', () => {
    const input = '%% block %%\n[link](../kb/x.md)\n'
    expect(cleanRead(input, { mode: 'focus' })).toBe('[link](../kb/x.md)\n')
  })
})

describe('hasInlineComments', () => {
  it('is true when comments remain in prose and false otherwise', () => {
    expect(hasInlineComments('a <!-- b --> c')).toBe(true)
    expect(hasInlineComments('plain prose')).toBe(false)
    expect(hasInlineComments('```\n<!-- not -->\n```')).toBe(false)
    expect(hasInlineComments('<!-- unclosed')).toBe(true)
  })
})
