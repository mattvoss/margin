import { describe, it, expect } from 'vitest'
import { extractProseText, extractProse, snippet, aiCheck } from './aiCheck'

const DOC = [
  '# Title',
  '',
  '> A blockquote with **bold** and [link](../kb/x.md).',
  '',
  '<!-- hidden note -->',
  '',
  'First paragraph with `code` and an ![image](a.png).',
  '',
  '```python',
  '<!-- not prose -->',
  'print("not scored")',
  '```',
  '',
  '- list item still prose prose prose prose prose prose prose prose prose prose',
  '  continued',
  '',
].join('\n')

describe('extractProseText', () => {
  it('counts prose words, excludes code/frontmatter/comments/images', () => {
    const r = extractProseText(DOC)
    expect(r.proseWords).toBeGreaterThan(0)
    expect(r.paragraphCount).toBe(3)
    expect(r.paragraphs.map((p) => p.line)).toEqual([3, 7, 14])
    expect(r.shortInputWarning).toBe(true)
  })

  it('warns on very short input', () => {
    expect(extractProseText('hi').shortInputWarning).toBe(true)
    expect(extractProseText('').shortInputWarning).toBe(false)
  })
})

describe('extractProse', () => {
  it('strips inline markdown to plain words', () => {
    const ps = extractProse('A **bold** and [linked](../x.md) sentence.\n')
    expect(ps[0].text).toBe('A bold and linked sentence.')
    expect(ps[0].words).toBe(5)
  })
})

describe('snippet', () => {
  it('returns short text as-is and truncates long text', () => {
    expect(snippet('short')).toBe('short')
    const long = 'word '.repeat(100)
    expect(snippet(long, 23)).toBe('word word word word...')
  })
})

describe('aiCheck', () => {
  it('returns unavailable without a backend but still extracts prose', () => {
    const payload = aiCheck(DOC)
    expect(payload.backend).toBe('unavailable')
    expect(payload.unavailable).toBeTruthy()
    expect(payload.paragraphs.length).toBe(3)
    expect(payload.whole).toBeUndefined()
  })

  it('scores when a backend is provided', () => {
    const payload = aiCheck(
      'The quick brown fox jumps over the lazy dog and runs past the old stone wall into the misty woods where shadows gather and silence falls upon the hollow glade as the final light fades behind the hills and nothing stirs.',
      { backend: { name: 'meld', ready: true, missingModules: () => [], score: () => ({ p_ai: 0.9, score: 1.2, flagged: true }), flaggedPhrases: () => ['phrase'] } },
    )
    expect(payload.backend).toBe('meld')
    expect(payload.whole?.flagged).toBe(true)
    expect(payload.paragraphs.length).toBeGreaterThan(0)
  })
})
