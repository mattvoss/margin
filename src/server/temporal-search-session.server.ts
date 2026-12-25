import { randomUUID } from 'node:crypto'
import type { ClarificationQuestion } from '../lib/clarification'
import type { RagRetrievalProfile } from './rag-index.server'
import type { TemporalSearchMode } from './temporal-search.server'

const TEMPORAL_SEARCH_SESSION_TTL_MS = 15 * 60 * 1000
const MAX_TEMPORAL_SEARCH_SESSIONS = 256

export interface PendingTemporalSearch {
  id: string
  workspaceDir: string
  query: string
  profile: RagRetrievalProfile
  currentChapterPath: string | null
  temporalMode: TemporalSearchMode
  anchorChapter: number | null
  answers: Record<string, string>
  questions: ClarificationQuestion[]
  expiresAt: number
}

const pendingTemporalSearches = new Map<string, PendingTemporalSearch>()

function pruneExpiredTemporalSearches(now = Date.now()): void {
  for (const [id, pending] of pendingTemporalSearches) {
    if (pending.expiresAt <= now) pendingTemporalSearches.delete(id)
  }
}

export function createPendingTemporalSearch(
  input: Omit<PendingTemporalSearch, 'id' | 'expiresAt'>,
  now = Date.now(),
): PendingTemporalSearch {
  pruneExpiredTemporalSearches(now)

  while (pendingTemporalSearches.size >= MAX_TEMPORAL_SEARCH_SESSIONS) {
    const oldestId = pendingTemporalSearches.keys().next().value
    if (!oldestId) break
    pendingTemporalSearches.delete(oldestId)
  }

  const pending = {
    ...input,
    id: randomUUID(),
    expiresAt: now + TEMPORAL_SEARCH_SESSION_TTL_MS,
  }
  pendingTemporalSearches.set(pending.id, pending)

  return pending
}

export function takePendingTemporalSearch(
  id: string,
  input: { workspaceDir: string; query: string; profile: RagRetrievalProfile; currentChapterPath: string | null },
  now = Date.now(),
): PendingTemporalSearch | null {
  pruneExpiredTemporalSearches(now)
  const pending = pendingTemporalSearches.get(id)
  if (!pending) return null

  if (
    pending.workspaceDir !== input.workspaceDir
    || pending.query !== input.query
    || pending.profile !== input.profile
    || pending.currentChapterPath !== input.currentChapterPath
  ) return null

  pendingTemporalSearches.delete(id)

  return pending
}

export function updatePendingTemporalSearchAnswers(
  id: string,
  input: { workspaceDir: string; query: string; profile: RagRetrievalProfile; currentChapterPath: string | null },
  answers: Record<string, string>,
  questions: PendingTemporalSearch['questions'],
): PendingTemporalSearch | null {
  const pending = getPendingTemporalSearch(id, input)
  if (!pending) return null

  const updated = {
    ...pending,
    answers: { ...pending.answers, ...answers },
    questions,
    expiresAt: Date.now() + TEMPORAL_SEARCH_SESSION_TTL_MS,
  }
  pendingTemporalSearches.set(id, updated)

  return updated
}

export function getPendingTemporalSearch(
  id: string,
  input: { workspaceDir: string; query: string; profile: RagRetrievalProfile; currentChapterPath: string | null },
  now = Date.now(),
): PendingTemporalSearch | null {
  pruneExpiredTemporalSearches(now)
  const pending = pendingTemporalSearches.get(id)
  if (!pending) return null

  return pending.workspaceDir === input.workspaceDir
    && pending.query === input.query
    && pending.profile === input.profile
    && pending.currentChapterPath === input.currentChapterPath
    ? pending
    : null
}
