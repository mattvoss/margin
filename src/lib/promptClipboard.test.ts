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
      selection: { text: 'A sentence', from: 3, to: 13 },
    })
    expect(decodePromptClipboardPayload(encodePromptClipboardPayload(payload))).toEqual(payload)
  })

  it('rejects malformed or incompatible clipboard data', () => {
    expect(decodePromptClipboardPayload('not json')).toBeNull()
    expect(decodePromptClipboardPayload(JSON.stringify({ version: 2, text: 'prompt' }))).toBeNull()
  })
})
