import { describe, expect, it } from 'vitest'
import { serializeComposerContent, promptSegmentsToTiptapContent } from './serialization'
import { restorePromptMentions } from '../../lib/promptMentions'
import {
  createPromptClipboardPayload,
  encodePromptClipboardPayload,
  decodePromptClipboardPayload,
} from '../../lib/promptClipboard'

/**
 * Regression test for multiple editor-selection cues in one message.
 * Previously serializeComposerContent stored a single `selection`, so a
 * second "@selection" chip silently overwrote the first cue's text/range.
 */
describe('multi-selection serialization', () => {
  it('keeps ALL selection tags (multiple cues)', () => {
    const content = {
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Compare ' },
          { type: 'selectionTag', attrs: { text: 'First passage', from: 1, to: 5 } },
          { type: 'text', text: ' with ' },
          { type: 'selectionTag', attrs: { text: 'Second passage', from: 20, to: 40 } },
        ],
      }],
    }
    const out = serializeComposerContent(content)
    // Both cue markers survive in the visible text...
    expect(out.text).toBe('Compare @selection(13 ch) with @selection(14 ch)')
    // ...and both cues keep their own text/range instead of collapsing to one.
    expect(out.selections).toEqual([
      { text: 'First passage', from: 1, to: 5 },
      { text: 'Second passage', from: 20, to: 40 },
    ])
  })

  it('serializes a single cue as a one-element array', () => {
    const content = {
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [{ type: 'selectionTag', attrs: { text: 'A sentence', from: 3, to: 13 } }],
      }],
    }
    expect(serializeComposerContent(content).selections).toEqual([
      { text: 'A sentence', from: 3, to: 13 },
    ])
  })

  it('has no cues when there are no selection tags', () => {
    const content = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'just text' }] }],
    }
    expect(serializeComposerContent(content).selections).toEqual([])
  })

  it('round-trips multiple cues through copy → clipboard → paste → input', () => {
    const first = { text: 'First passage', from: 1, to: 5 }
    const second = { text: 'Second passage', from: 20, to: 40 }
    const content = {
      type: 'doc',
      content: [{
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Compare ' },
          { type: 'selectionTag', attrs: first },
          { type: 'text', text: ' with ' },
          { type: 'selectionTag', attrs: second },
        ],
      }],
    }
    const serialized = serializeComposerContent(content)
    // Copy: text + both cues go onto the clipboard.
    const payload = createPromptClipboardPayload({ text: serialized.text, selections: serialized.selections })
    const decoded = decodePromptClipboardPayload(encodePromptClipboardPayload(payload))
    if (!decoded) throw new Error('decoded a payload that should round-trip, but got null')
    expect(decoded.selections).toEqual([first, second])
    // Paste: markers in the text rebuild each cue in order.
    const segments = restorePromptMentions(decoded.text, [], [], decoded.selections)
    const reparsed = serializeComposerContent(promptSegmentsToTiptapContent(segments))
    expect(reparsed.selections).toEqual([first, second])
  })
})