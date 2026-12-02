import { describe, expect, it } from 'vitest'
import {
  captureContentEditableSelection,
  restoreContentEditableSelection,
} from './contentEditableSelection'

describe('contenteditable selection helpers', () => {
  it('restores the caret after the composer rerenders', () => {
    const root = document.createElement('div')
    root.contentEditable = 'true'
    const text = document.createTextNode('write @char here')
    root.append(text)
    document.body.append(root)
    const range = document.createRange()
    range.setStart(text, 11)
    range.collapse(true)
    window.getSelection()?.addRange(range)

    const saved = captureContentEditableSelection(root)
    restoreContentEditableSelection(root, saved)

    expect(window.getSelection()?.anchorNode).toBe(text)
    expect(window.getSelection()?.anchorOffset).toBe(11)
    root.remove()
  })

  it('does not restore a selection whose nodes were removed', () => {
    const root = document.createElement('div')
    const text = document.createTextNode('@old')
    root.append(text)
    const saved = captureContentEditableSelection(root)
    root.replaceChildren(document.createTextNode('@new'))
    expect(() => restoreContentEditableSelection(root, saved)).not.toThrow()
  })
})
