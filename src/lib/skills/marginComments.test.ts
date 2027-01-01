import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile, mkdir, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addComment,
  listComments,
  showComment,
  replyComment,
  setStatus,
  deleteComment,
  commentSlug,
  boundQuote,
  formatReply,
  parseFrontMatter,
  dumpFrontMatter,
  locate,
} from './marginComments'

const NOW = '2026-12-31T10:00:00Z'
const now = () => NOW

let dir: string
let chapter: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'margin-cmt-'))
  chapter = join(dir, 'chapters', 'ch01.md')
  await mkdir(join(dir, 'chapters'), { recursive: true })
  await writeFile(chapter, '# The Crown\n\nA paragraph with the gate phrase here.\n', 'utf8')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('front matter', () => {
  it('round-trips meta with scalar and list fields in a stable order', () => {
    const meta = {
      status: 'open' as const,
      author: 'critic',
      created: NOW,
      quote: 'a passage',
      prefix: 'pre ',
      suffix: ' suf',
      quoteLength: 9,
      tags: ['plot', 'dialogue'],
      authorUserId: 'thread-1',
    }
    const { meta: parsed, body } = parseFrontMatter(dumpFrontMatter(meta))
    expect(parsed.status).toBe('open')
    expect(parsed.author).toBe('critic')
    expect(parsed.quote).toBe('a passage')
    expect(parsed.quoteLength).toBe(9)
    expect(parsed.prefix).toBe('pre ')
    expect(parsed.suffix).toBe(' suf')
    expect(parsed.tags).toEqual(['plot', 'dialogue'])
    expect(parsed.authorUserId).toBe('thread-1')
    expect(body).toBe('')
  })

  it('parses empty tag list as empty', () => {
    const { meta } = parseFrontMatter('---\nstatus: open\nauthor: x\ncreated: 2026-01-01T00:00:00Z\ntags: []\n---\n')
    expect(meta.tags).toEqual([])
  })
})

describe('commentSlug', () => {
  it('builds from the first four words', () => {
    expect(commentSlug('Too abrupt? plant the ring', new Set())).toBe('too-abrupt-plant-the')
  })
  it('appends base36 suffixes on collision', () => {
    const taken = new Set(['too-abrupt'])
    expect(commentSlug('too abrupt', taken)).toBe('too-abrupt-0001')
  })
  it('falls back to comment when body has no words', () => {
    expect(commentSlug('!!! ...', new Set())).toBe('comment')
  })
})

describe('boundQuote', () => {
  it('keeps short passages', () => {
    expect(boundQuote('short')).toEqual({ quote: 'short' })
  })
  it('bounds long passages with a separator and length', () => {
    const long = 'a'.repeat(500)
    const b = boundQuote(long)
    expect(b.quoteLength).toBe(500)
    expect(b.quote.length).toBe(200 + 3 + 200)
  })
})

describe('formatReply', () => {
  it('renders an attribution header and quoted lines', () => {
    expect(formatReply('critic', NOW, 'Nice fix.')).toBe('> **critic** · 2026-12-31T10:00:00Z\n>\n> Nice fix.')
  })
  it('escapes markdown in the author name', () => {
    expect(formatReply('a*b', NOW, 'x')).toContain('> **a\\*b**')
  })
})

describe('locate', () => {
  it('finds the first occurrence', () => {
    expect(locate('a start phrase here\ngate phrase again', 'gate phrase')).toBe(20)
  })
  it('throws when the quote is absent', () => {
    expect(() => locate('nope', 'nope?')).toThrow(/not found/)
  })
})

describe('add/list/show/setStatus/reply/delete lifecycle', () => {
  it('creates a quoted comment, lists it, and resolves it', async () => {
    const path = await addComment({
      chapterPath: chapter,
      body: 'Too abrupt?',
      quote: 'gate phrase',
      author: 'critic',
      now,
    })
    const files = await readdir(path.replace(/[^/]+$/, ''))
    expect(files).toHaveLength(1)
    expect(path).toMatch(/\.comments\/too-abrupt\.md$/)
    const source = await readFile(path, 'utf8')
    expect(source).toContain('On [The Crown](../ch01.md):')
    expect(source).toContain('gate phrase')

    const list = await listComments(dir)
    expect(list).toHaveLength(1)
    expect(list[0].chapter).toEqual({ label: 'The Crown', href: '../ch01.md' })
    expect(list[0].status).toBe('open')
    expect(list[0].quote).toBe('gate phrase')

    await setStatus('too-abrupt', dir, 'resolved')
    const again = await listComments(dir)
    expect(again[0].status).toBe('resolved')

    await showComment('too-abrupt', dir).then((s) => expect(s).toBe(source.replace(/status: open/, 'status: resolved')))
  })

  it('adds a reply and increments the reply count', async () => {
    await addComment({ chapterPath: chapter, body: 'Note body', author: 'writer', now })
    await replyComment('note-body', dir, { body: 'Replied.', author: 'writer', now })
    const list = await listComments(dir)
    expect(list[0].replies).toBe(1)
    expect(await showComment('note-body', dir)).toContain('> **writer** ·')
  })

  it('deletes a comment file', async () => {
    await addComment({ chapterPath: chapter, body: 'Delete me', author: 'x', now })
    await deleteComment('delete-me', dir)
    expect(await listComments(dir)).toHaveLength(0)
  })
})
