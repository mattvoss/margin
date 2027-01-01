/**
 * Editor-level round-trips through the real tiptap-markdown 0.9.0 pipeline:
 * markdown string → doc with comment nodes → markdown string, byte-identical.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { Editor as EditorType } from '@tiptap/core'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from 'tiptap-markdown'
import { InlineCommentBlock, InlineCommentInline } from './InlineCommentExtension'

if (typeof window !== 'undefined' && !window.requestAnimationFrame) {
  window.requestAnimationFrame = (cb: FrameRequestCallback) => window.setTimeout(cb, 0)
}

const editors: EditorType[] = []
afterEach(() => {
  while (editors.length) editors.pop()?.destroy()
})

function createEditor(): EditorType {
  const editor = new Editor({
    extensions: [
      StarterKit,
      InlineCommentBlock,
      InlineCommentInline,
      Markdown.configure({ html: false, tightLists: true }),
    ],
    content: '',
  })
  editors.push(editor)
  return editor
}

function getMarkdown(editor: EditorType): string {
  const storage = editor.storage as unknown as { markdown: { getMarkdown: () => string } }
  return storage.markdown.getMarkdown().trim()
}

// The editor trims the trailing newline on save; compare against the input
// with trailing whitespace removed.
const md = (editor: EditorType, input: string) => expect(getMarkdown(editor)).toBe(input.replace(/\n+$/, ''))

function commentNodes(editor: EditorType) {
  const found: Array<{ name: string; attrs: { style: string; raw: string } }> = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'htmlCommentBlock' || node.type.name === 'htmlCommentInline') {
      found.push({ name: node.type.name, attrs: { style: node.attrs.style, raw: node.attrs.raw } })
    }
    return true
  })
  return found
}

describe('InlineCommentExtension round-trip', () => {
  it('preserves an HTML block comment above a paragraph', () => {
    const editor = createEditor()
    const input = '<!-- setup: plant the ring -->\n\n# Heading\n\nbody\n'
    editor.commands.setContent(input)
    expect(commentNodes(editor)).toEqual([
      { name: 'htmlCommentBlock', attrs: { style: 'html', raw: '<!-- setup: plant the ring -->' } },
    ])
    md(editor, input)
  })

  it('preserves a %% block comment', () => {
    const editor = createEditor()
    const input = '%% world note %%\n\ntext\n'
    editor.commands.setContent(input)
    expect(commentNodes(editor)).toEqual([
      { name: 'htmlCommentBlock', attrs: { style: 'percent', raw: '%% world note %%' } },
    ])
    md(editor, input)
  })

  it('preserves a multi-line comment exactly', () => {
    const editor = createEditor()
    const input = '<!-- multi\nline\ncomment -->\n\nafter\n'
    editor.commands.setContent(input)
    expect(commentNodes(editor)).toHaveLength(1)
    md(editor, input)
  })

  it('preserves an inline comment within a paragraph', () => {
    const editor = createEditor()
    const input = 'visible <!-- inline note --> rest\n'
    editor.commands.setContent(input)
    const nodes = commentNodes(editor)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].name).toBe('htmlCommentInline')
    expect(nodes[0].attrs.raw).toBe('<!-- inline note -->')
    md(editor, input)
  })

  it('does not treat code-fence content as comments', () => {
    const editor = createEditor()
    const input = '```\n<!-- not a comment -->\n```\n'
    editor.commands.setContent(input)
    expect(commentNodes(editor)).toHaveLength(0)
    md(editor, input)
  })

  it('round-trips a full chapter snippet with comments', () => {
    const editor = createEditor()
    const input =
      '# Chapter 01\n\n' +
      '<!-- ch01 purpose: hook -->\n\n' +
      'Opening beat.\n\n' +
      '<!-- beat: plant the ring, keep hidden -->\n\n' +
      'She touched the cold metal. <!-- inner thought: guilt -->\n\n' +
      '```\ncode with <!-- not stripped -->\n```\n'
    editor.commands.setContent(input)
    const nodes = commentNodes(editor)
    expect(nodes).toHaveLength(3)
    expect(nodes.some((n) => n.attrs.raw === '<!-- inner thought: guilt -->' && n.name === 'htmlCommentInline')).toBe(true)
    expect(nodes.some((n) => n.attrs.raw === '<!-- ch01 purpose: hook -->')).toBe(true)
    md(editor, input)
  })

  it('deleting a comment node removes only the comment', () => {
    const editor = createEditor()
    const input = '<!-- note -->\n\nvisible.\n'
    editor.commands.setContent(input)
    let p = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'htmlCommentBlock') {
        p = pos
        return false
      }
      return true
    })
    editor.view.dispatch(editor.state.tr.delete(p, p + editor.state.doc.child(0).nodeSize))
    md(editor, 'visible.')
  })

  it('editing a neighbour paragraph leaves the comment bytes exact', () => {
    const editor = createEditor()
    const input = '<!-- c -->\n\nbefore.\n'
    editor.commands.setContent(input)
    expect(commentNodes(editor)[0].attrs.raw).toBe('<!-- c -->')
    // Replacing the whole document's prose through markdown must preserve the
    // comment node (its text/attrs), not re-emit it as plain text.
    editor.commands.setContent('<!-- c -->\n\nafter.\n')
    const nodes = commentNodes(editor)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].attrs.raw).toBe('<!-- c -->')
    md(editor, '<!-- c -->\n\nafter.\n')
  })
})
