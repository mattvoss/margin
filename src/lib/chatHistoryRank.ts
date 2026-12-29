/**
 * Pure cosine-similarity ranking for chat-history relevance.
 *
 * Kept dependency-free so it can be unit-tested without an embedder. The
 * caller embeds each turn (and the current request) and passes the vectors
 * here; survivors are re-ordered oldest-first so the endpoint prefix cache
 * keeps a stable head across turns.
 */

/** Cosine similarity in [-1, 1]; 0 when either vector is empty or degenerate. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let magA = 0
  let magB = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    magA += a[i] * a[i]
    magB += b[i] * b[i]
  }
  if (magA === 0 || magB === 0) return 0
  return dot / (Math.sqrt(magA) * Math.sqrt(magB))
}

export interface RankedCandidate {
  /** Original position; survivors are re-sorted oldest-first by this. */
  index: number
  vector: number[]
}

/**
 * Keep candidates whose similarity to `queryVector` is at or above `threshold`,
 * cap at `topK`, then re-order the survivors oldest-first (by index). Pure and
 * deterministic so relevance ranking never fights the prefix cache.
 */
export function rankBySimilarity<T extends RankedCandidate>(
  candidates: T[],
  queryVector: number[],
  options: { topK: number; threshold: number },
): T[] {
  return candidates
    .map((item) => ({ item, score: cosineSimilarity(item.vector, queryVector) }))
    .filter(({ score }) => score >= options.threshold)
    .sort((a, b) => b.score - a.score || a.item.index - b.item.index)
    .slice(0, Math.max(0, options.topK))
    .sort((a, b) => a.item.index - b.item.index)
    .map(({ item }) => item)
}