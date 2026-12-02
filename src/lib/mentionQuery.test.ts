import { describe, expect, it } from 'vitest'
import { parseMentionQuery } from './mentionQuery'

describe('parseMentionQuery', () => {
  it('recognizes a mention immediately after a non-editable chip spacer', () => {
    expect(parseMentionQuery('\u200B@characters')).toEqual({ query: 'characters', atIndex: 1 })
  })
})
