import { describe, it, expect } from 'vitest'
import { styleStats } from './styleStats'
import { kbMetrics, fileMetrics } from './kbMetrics'

describe('styleStats', () => {
  it('computes basic counts and diversity', () => {
    const stats = styleStats('She said "hello world".\n\nShe ran. She ran. She ran.')
    expect(stats.words).toBe(10)
    expect(stats.sentences).toBe(4)
    expect(stats.paragraphs).toBe(2)
    expect(stats.dialogueRatio).toBeGreaterThan(0)
    expect(stats.lexicalDiversity).toBeLessThan(1)
    expect(stats.topWords.length).toBeGreaterThan(0)
    expect(stats.topWords[0]).toEqual({ word: 'ran', count: 3 })
  })

  it('handles empty input without NaN', () => {
    const stats = styleStats('')
    expect(stats.words).toBe(0)
    expect(Number.isFinite(stats.avgWordsPerSentence)).toBe(true)
  })
})

describe('kbMetrics', () => {
  it('aggregates file metrics', () => {
    const files = [
      { path: 'a.md', ...fileMetrics('A short doc.\n\n# Heading\n') },
      { path: 'b.md', ...fileMetrics('Another doc with a [link](x.md).') },
    ]
    const m = kbMetrics(files)
    expect(m.files).toBe(2)
    expect(m.headings).toBe(1)
    expect(m.links).toBe(1)
    expect(m.words).toBe(files[0].words + files[1].words)
    expect(m.avgWordsPerFile).toBe(m.words / 2)
  })
})
