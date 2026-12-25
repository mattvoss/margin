import { describe, expect, it } from 'vitest'
import { createPendingTemporalSearch, takePendingTemporalSearch, updatePendingTemporalSearchAnswers } from './temporal-search-session.server'

describe('pending temporal search sessions', () => {
  it('takes a clarification once only for the matching workspace and search context', () => {
    const pending = createPendingTemporalSearch({
      workspaceDir: '/workspace/book',
      query: 'What is Matt wearing currently?',
      profile: 'continuity',
      currentChapterPath: null,
      temporalMode: 'current_state',
      anchorChapter: null,
      answers: {},
      questions: [{ id: 'anchor', question: 'Which chapter?', options: ['Chapter 12', 'Other'] }],
    })
    const context = {
      workspaceDir: '/workspace/book',
      query: pending.query,
      profile: pending.profile,
      currentChapterPath: pending.currentChapterPath,
    }

    expect(takePendingTemporalSearch(pending.id, { ...context, workspaceDir: '/workspace/other' })).toBeNull()
    expect(takePendingTemporalSearch(pending.id, context)).toMatchObject({ id: pending.id })
    expect(takePendingTemporalSearch(pending.id, context)).toBeNull()
  })

  it('expires pending clarification records', () => {
    const now = 1_000
    const pending = createPendingTemporalSearch({
      workspaceDir: '/workspace/book',
      query: 'Current location of Matt?',
      profile: 'general',
      currentChapterPath: null,
      temporalMode: 'current_state',
      anchorChapter: null,
      answers: {},
      questions: [{ id: 'anchor', question: 'Which chapter?', options: ['Chapter 12', 'Other'] }],
    }, now)
    const context = {
      workspaceDir: '/workspace/book',
      query: pending.query,
      profile: pending.profile,
      currentChapterPath: pending.currentChapterPath,
    }

    expect(takePendingTemporalSearch(pending.id, context, pending.expiresAt)).toBeNull()
  })

  it('stores follow-up rounds and accumulated answers under the same pending ID', () => {
    const pending = createPendingTemporalSearch({
      workspaceDir: '/workspace/book',
      query: 'What is Matt wearing currently?',
      profile: 'continuity',
      currentChapterPath: null,
      temporalMode: 'current_state',
      anchorChapter: null,
      answers: { 'temporal-anchor': 'Chapter 16' },
      questions: [{ id: 'who-is-matt', question: 'Which Matt?', options: ['Matt Green', 'Matt Black'] }],
    })

    const updated = updatePendingTemporalSearchAnswers(pending.id, {
      workspaceDir: pending.workspaceDir,
      query: pending.query,
      profile: pending.profile,
      currentChapterPath: pending.currentChapterPath,
    }, { 'who-is-matt': 'Matt Green' }, [
      { id: 'which-scene', question: 'Which scene?', options: ['Arrival', 'Departure'] },
    ])

    expect(updated).toMatchObject({
      id: pending.id,
      answers: { 'temporal-anchor': 'Chapter 16', 'who-is-matt': 'Matt Green' },
      questions: [{ id: 'which-scene' }],
    })
  })
})
