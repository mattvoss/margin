import { describe, expect, it } from 'vitest'
import { restorePromptMentions } from '../../lib/promptMentions'
import { promptSegmentsToTiptapContent, serializeComposerContent } from './serialization'

describe('composer serialization', () => {
  it('serializes file and subagent mentions into the existing prompt contract', () => {
    const content = {
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Review ' },
          { type: 'mention', attrs: { id: 'notes.md', label: 'notes.md', kind: 'file', path: 'notes.md' } },
          { type: 'text', text: ' with ' },
          { type: 'mention', attrs: { id: 'planner', label: 'planner', kind: 'subagent' } },
        ],
      }],
    }
    expect(serializeComposerContent(content)).toEqual({
      text: 'Review @notes.md with @planner',
      refPaths: ['notes.md'],
      subagent: 'planner',
      selections: [],
    })
  })

  it('serializes selection tags with range metadata', () => {
    const content = {
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [{ type: 'selectionTag', attrs: { text: 'A sentence', from: 3, to: 13 } }],
      }],
    }
    expect(serializeComposerContent(content)).toEqual({
      text: '@selection(10 ch)',
      refPaths: [],
      subagent: null,
      selections: [{ text: 'A sentence', from: 3, to: 13 }],
    })
  })

  it('restores prompt segments as mention nodes', () => {
    const target = { name: 'notes.md', path: 'drafts/notes.md' }
    const content = promptSegmentsToTiptapContent(restorePromptMentions('Read @notes.md', [target]))
    expect(content.content?.[0]?.content).toEqual([
      { type: 'text', text: 'Read ' },
      { type: 'mention', attrs: { id: 'drafts/notes.md', label: 'notes.md', kind: 'file', name: 'notes.md', path: 'drafts/notes.md' } },
    ])
  })

  it('restores selection segments as selection-tag nodes', () => {
    const selection = { text: 'A sentence', from: 3, to: 13 }
    const content = promptSegmentsToTiptapContent([
      { type: 'selection', selection },
      { type: 'text', value: ' revise this' },
    ])
    expect(content.content?.[0]?.content).toEqual([
      { type: 'selectionTag', attrs: selection },
      { type: 'text', text: ' revise this' },
    ])
  })
})
