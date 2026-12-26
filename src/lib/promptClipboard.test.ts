import { describe, expect, it } from 'vitest'
import {
  createPromptClipboardPayload,
  decodePromptClipboardPayload,
  encodePromptClipboardPayload,
} from './promptClipboard'

describe('prompt clipboard payload', () => {
  it('round-trips prompt references and selection metadata', () => {
    const payload = createPromptClipboardPayload({
      text: '@selection(10 ch) revise @notes.md',
      refFiles: [{ name: 'notes.md', path: 'drafts/notes.md' }],
      selections: [{ text: 'A sentence', from: 3, to: 13 }],
    })
    expect(decodePromptClipboardPayload(encodePromptClipboardPayload(payload))).toEqual(payload)
  })

  it('round-trips multiple cues in prompt order', () => {
    const payload = createPromptClipboardPayload({
      text: '@selection(13 ch) compare @selection(14 ch)',
      refFiles: [],
      selections: [
        { text: 'First passage', from: 1, to: 5 },
        { text: 'Second passage', from: 20, to: 40 },
      ],
    })
    expect(decodePromptClipboardPayload(encodePromptClipboardPayload(payload))).toEqual(payload)
  })

  it('reads a legacy single-selection payload as one cue', () => {
    const legacy = JSON.stringify({
      version: 1,
      text: '@selection(10 ch) revise this',
      refFiles: [],
      selection: { text: 'A sentence', from: 3, to: 13 },
    })
    expect(decodePromptClipboardPayload(legacy)).toEqual({
      version: 1,
      text: '@selection(10 ch) revise this',
      refFiles: [],
      selections: [{ text: 'A sentence', from: 3, to: 13 }],
    })
  })

  it('rejects malformed or incompatible clipboard data', () => {
    expect(decodePromptClipboardPayload('not json')).toBeNull()
    expect(decodePromptClipboardPayload(JSON.stringify({ version: 2, text: 'prompt' }))).toBeNull()
  })
})