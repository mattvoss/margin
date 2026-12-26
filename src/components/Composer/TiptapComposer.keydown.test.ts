import { describe, expect, it, vi } from 'vitest'
import { adjacentMentionDeletion } from './mentionDeletion'

/**
 * Regression test for the ProseMirror selection bug fixed in df92b3a.
 * 
 * Previously TiptapComposer destructured nodeBefore/nodeAfter from
 * _view.state.selection, which does not expose those properties.
 * The correct source is $from.nodeBefore / $to.nodeAfter from the
 * ResolvedPos objects.
 */
describe('TiptapComposer Backspace/Delete mention handling', () => {
  const mention = { type: { name: 'mention' }, nodeSize: 2 }

  it('deletes adjacent mention on Backspace when nodeBefore comes from $from', () => {
    const from = 4
    const to = 4
    // Simulate $from.nodeBefore
    const nodeBefore = mention
    const deletion = adjacentMentionDeletion({
      key: 'Backspace',
      from,
      to,
      nodeBefore,
      nodeAfter: undefined,
    })
    expect(deletion).toEqual({ from: 2, to: 4 })
  })

  it('deletes adjacent mention on Delete when nodeAfter comes from $to', () => {
    const from = 4
    const to = 4
    // Simulate $to.nodeAfter
    const nodeAfter = mention
    const deletion = adjacentMentionDeletion({
      key: 'Delete',
      from,
      to,
      nodeBefore: undefined,
      nodeAfter,
    })
    expect(deletion).toEqual({ from: 4, to: 6 })
  })

  it('does not delete non-mention nodes', () => {
    const textNode = { type: { name: 'text' }, nodeSize: 1 }
    const deletion = adjacentMentionDeletion({
      key: 'Backspace',
      from: 4,
      to: 4,
      nodeBefore: textNode,
      nodeAfter: undefined,
    })
    expect(deletion).toBeNull()
  })
})
