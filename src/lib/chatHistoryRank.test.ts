import { describe, expect, it } from 'vitest'
import { cosineSimilarity, rankBySimilarity, type RankedCandidate } from './chatHistoryRank'

describe('cosineSimilarity', () => {
  it('is 1 for identical direction and 0 for orthogonal vectors', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1)
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0)
  })

  it('ignores magnitude', () => {
    expect(cosineSimilarity([1, 1], [10, 10])).toBeCloseTo(1)
  })

  it('returns 0 for empty or mismatched vectors', () => {
    expect(cosineSimilarity([], [1, 2])).toBe(0)
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0)
  })
})

const candidates: RankedCandidate[] = [
  { index: 0, vector: [1, 0, 0] }, // unrelated to query
  { index: 1, vector: [0.9, 0.1, 0.1] }, // close
  { index: 2, vector: [0.95, 0.05, 0.05] }, // closest
  { index: 3, vector: [0, 0, 1] }, // unrelated
]

describe('rankBySimilarity', () => {
  it('keeps only the relevant candidates, capped at topK, oldest-first', () => {
    const query = [1, 0, 0]
    const result = rankBySimilarity(candidates, query, { topK: 2, threshold: 0.5 })
    // index 0 is identical to the query (closest); index 2 is next; index 1
    // (0.988) is edged out by the topK=2 cap. Survivors re-ordered oldest-first.
    expect(result.map((c) => c.index)).toEqual([0, 2])
  })

  it('drops everything below threshold', () => {
    // [1,1,0] sits ~0.7–0.78 from every candidate and orthogonal to index 3.
    const result = rankBySimilarity(candidates, [1, 1, 0], { topK: 4, threshold: 0.9 })
    expect(result).toEqual([])
  })

  it('keeps insertion order for equal scores', () => {
    const tie = [
      { index: 0, vector: [1, 1] },
      { index: 1, vector: [2, 2] },
      { index: 2, vector: [1, 1] },
    ]
    const result = rankBySimilarity(tie, [1, 1], { topK: 3, threshold: 0 })
    expect(result.map((c) => c.index)).toEqual([0, 1, 2])
  })
})