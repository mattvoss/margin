import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { SelectionTag } from './selectionTag'
import { serializeComposerContent } from './serialization'

/**
 * End-to-end check for the "multiple cues" behaviour at the editor level:
 * each Cue hands an editor selection to the input via insertContent, which
 * must APPEND (never clear) and leave every cue serializable.
 */
describe('composer cue insertion', () => {
  const buildEditor = () => new Editor({
    extensions: [StarterKit, SelectionTag],
    content: '<p></p>',
    injectCSS: false,
  })

  // Mirrors TiptapComposer's insertSelection imperative handle.
  const insertCue = (editor: Editor, selection: { text: string; from: number; to: number }) =>
    editor.commands.insertContent([
      { type: 'selectionTag', attrs: selection },
      { type: 'text', text: ' ' },
    ])

  it('appends a second cue without removing existing content', () => {
    const editor = buildEditor()
    editor.commands.insertContent([{ type: 'text', text: 'Compare' }])
    insertCue(editor, { text: 'First passage', from: 1, to: 5 })
    editor.commands.insertContent([{ type: 'text', text: 'with' }])
    insertCue(editor, { text: 'Second passage', from: 20, to: 40 })

    const out = serializeComposerContent(editor.getJSON())
    // Existing text is still there, both cues are present.
    expect(out.text).toContain('Compare')
    expect(out.text).toContain('with')
    expect(out.text).toContain('@selection(13 ch)')
    expect(out.text).toContain('@selection(14 ch)')
    // Both cues keep their own text — neither is dropped.
    expect(out.selections.map((s) => s.text)).toEqual(['First passage', 'Second passage'])
    editor.destroy()
  })

  it('serializes to a single joined selected_text payload', () => {
    const editor = buildEditor()
    insertCue(editor, { text: 'Alpha', from: 0, to: 5 })
    insertCue(editor, { text: 'Beta', from: 10, to: 20 })
    const out = serializeComposerContent(editor.getJSON())
    expect(out.selections.map((s) => s.text).join('\n\n')).toBe('Alpha\n\nBeta')
    editor.destroy()
  })
})