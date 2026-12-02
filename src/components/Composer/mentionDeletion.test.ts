import { describe, expect, it } from 'vitest'
import { adjacentMentionDeletion } from './mentionDeletion'

const mention = { type: { name: 'mention' }, nodeSize: 1 }

describe('adjacentMentionDeletion', () => {
  it('deletes the whole mention with Backspace', () => {
    expect(adjacentMentionDeletion({ key: 'Backspace', from: 4, to: 4, nodeBefore: mention })).toEqual({ from: 3, to: 4 })
  })

  it('deletes the whole mention with Delete', () => {
    expect(adjacentMentionDeletion({ key: 'Delete', from: 4, to: 4, nodeAfter: mention })).toEqual({ from: 4, to: 5 })
  })

  it('does not replace normal text deletion', () => {
    expect(adjacentMentionDeletion({ key: 'Backspace', from: 4, to: 4, nodeBefore: { type: { name: 'text' }, nodeSize: 1 } })).toBeNull()
  })
})
