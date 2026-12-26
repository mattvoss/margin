import { describe, expect, it } from 'vitest'
import { rankMentionCandidates } from '../../lib/fileMentions'
import type { ComposerMention } from './types'

describe('composer mention ranking', () => {
  const items: ComposerMention[] = [
    { kind: 'file', id: 'notes/character.md', label: 'character.md', name: 'character.md', path: 'notes/character.md' },
    { kind: 'file', id: 'chapters/chapter-one.md', label: 'chapter-one.md', name: 'chapter-one.md', path: 'chapters/chapter-one.md' },
  ]

  it('puts the closest label match first', () => {
    expect(rankMentionCandidates(items, 'chapter', (item) => [item.label, item.id, item.kind === 'file' ? item.path : item.id])[0].id).toBe('chapters/chapter-one.md')
  })
})
