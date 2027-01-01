/**
 * Editor extension preserving inline comments byte-for-byte.
 *
 * Upstream Meridian Flow stores author/agent notes as inline Markdown/HTML
 * comments (`<!-- … -->` and Obsidian-style `%% … %%`) beside beats and
 * paragraphs (`haowjy/creative-writing-skills`, `iceberg-theory`). The default
 * `tiptap-markdown` + `Markdown.configure({ html: false })` pipeline strips or
 * mangles these comments, which silently destroys workflow metadata. This
 * extension parses comment tokens into atom ProseMirror nodes and serializes
 * them verbatim, so load → edit → save is byte-identical.
 *
 * The grammar lives in `../../lib/skills/markdownComments.ts`; this extension
 * uses the same delimiter constants so preservation and stripping (cleanRead)
 * never disagree.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- markdown-it's public API
   is untyped here; rule state is accessed via `any` to avoid a heavy
   markdown-it type dependency for a few call sites. */
import { Node } from '@tiptap/react'

const OPEN_HTML = '<!--'
const CLOSE_HTML = '-->'
const OPEN_PERCENT = '%%'

/** Line starts a block comment after up to 3 spaces, like markdown-it HTML blocks. */
const BLOCK_OPEN_RE = /^[ \t]{0,3}(<!--|%%)/u
/** Inline comment open at the current position. */
const INLINE_OPEN_RE = /^(<!--|%%)/u

function styleFor(open: string): 'html' | 'percent' {
  return open === OPEN_HTML ? 'html' : 'percent'
}
function closeFor(open: string): string {
  return open === OPEN_HTML ? CLOSE_HTML : OPEN_PERCENT
}

/** Install the markdown-it block + inline rules and renderer rules. Idempotent. */
function installRules(md: {
  block: { ruler: { before: (b: string, n: string, fn: (s: unknown, sl: number, el: number, silent: boolean) => boolean) => void } }
  inline: { ruler: { before: (b: string, n: string, fn: (s: unknown, silent: boolean) => boolean) => void } }
  renderer: { rules: Record<string, (...args: unknown[]) => string> }
  utils: { escapeHtml: (s: string) => string }
  _marginInlineComments?: boolean
}) {
  if (md._marginInlineComments) return
  md._marginInlineComments = true

  const s = md as any

  s.block.ruler.before('html_block', 'html_comment_block', (state: any, startLine: number, _endLine: number, silent: boolean) => {
    const startOffset = state.bMarks[startLine] + state.tShift[startLine]
    const rest = state.src.slice(startOffset)
    const m = BLOCK_OPEN_RE.exec(rest)
    if (!m) return false
    const open = m[1]
    const close = closeFor(open)
    const afterOpen = startOffset + m[0].length
    const closeIdx = state.src.indexOf(close, afterOpen)
    if (closeIdx < 0) return false
    const endPos = closeIdx + close.length
    const newlines = (state.src.slice(startOffset, endPos).match(/\n/g) || []).length
    state.line = startLine + newlines + 1
    if (!silent) {
      const raw = state.src.slice(startOffset, endPos)
      const token = state.push('html_comment_block', 'div', 0)
      token.block = true
      token.attrs = [['data-margin-comment', JSON.stringify({ style: styleFor(open), raw })]]
    }
    return true
  })

  s.inline.ruler.before('text', 'html_comment_inline', (state: any, silent: boolean) => {
    const start = state.pos
    const rest = state.src.slice(state.pos)
    const m = INLINE_OPEN_RE.exec(rest)
    if (!m) return false
    const open = m[1]
    const close = closeFor(open)
    const afterOpen = start + m[0].length
    const closeIdx = state.src.indexOf(close, afterOpen)
    if (closeIdx < 0) return false
    const endPos = closeIdx + close.length
    if (!silent) {
      const raw = state.src.slice(start, endPos)
      const token = state.push('html_comment_inline', 'span', 0)
      token.inline = true
      token.attrs = [['data-margin-comment', JSON.stringify({ style: styleFor(open), raw })]]
    }
    state.pos = endPos
    return true
  })

  s.renderer.rules.html_comment_block = (tokens: any[], idx: number) => {
    return `<div data-margin-comment="${md.utils.escapeHtml(tokens[idx].attrGet('data-margin-comment'))}"></div>`
  }
  s.renderer.rules.html_comment_inline = (tokens: any[], idx: number) => {
    return `<span data-margin-comment="${md.utils.escapeHtml(tokens[idx].attrGet('data-margin-comment'))}"></span>`
  }
}

function decodeAttrs(el: HTMLElement) {
  const raw = el.getAttribute('data-margin-comment')
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    return { style: parsed.style ?? 'html', raw: parsed.raw ?? '' }
  } catch {
    return null
  }
}

function encode(state: { attrs: { style: unknown; raw: unknown } }) {
  const json = JSON.stringify({ style: state.attrs.style, raw: state.attrs.raw })
  return json
}

export const InlineCommentBlock = Node.create({
  name: 'htmlCommentBlock',
  group: 'block',
  atom: true,
  draggable: false,
  selectable: true,
  addAttributes() {
    return {
      style: { default: 'html' },
      raw: { default: '' },
    }
  },
  parseHTML() {
    return [
      { tag: 'div[data-margin-comment]', getAttrs: (el: HTMLElement) => decodeAttrs(el) as Record<string, unknown> | null },
    ]
  },
  renderHTML({ HTMLAttributes, node }) {
    return [
      'div',
      { ...HTMLAttributes, 'data-margin-comment': encode({ attrs: node.attrs as { style: unknown; raw: unknown } }) },
    ]
  },
  addStorage() {
    return {
      markdown: {
        serialize: (state: { write: (text: string) => void; closeBlock: (node: unknown) => void }, node: { attrs: { raw: unknown } }) => {
          // Write the raw comment, then close the block so prosemirror-markdown
          // inserts the standard blank-line separation before the next block
          // (matching how every other block node serializes and how corpus
          // files place a blank line after an inline comment).
          state.write(typeof node.attrs.raw === 'string' ? node.attrs.raw : '')
          state.closeBlock(node)
        },
        parse: { setup: (md: unknown) => installRules(md as Parameters<typeof installRules>[0]) },
      },
    }
  },
})

export const InlineCommentInline = Node.create({
  name: 'htmlCommentInline',
  group: 'inline',
  inline: true,
  atom: true,
  draggable: false,
  selectable: true,
  addAttributes() {
    return {
      style: { default: 'html' },
      raw: { default: '' },
    }
  },
  parseHTML() {
    return [
      { tag: 'span[data-margin-comment]', getAttrs: (el: HTMLElement) => decodeAttrs(el) as Record<string, unknown> | null },
    ]
  },
  renderHTML({ HTMLAttributes, node }) {
    return [
      'span',
      { ...HTMLAttributes, 'data-margin-comment': encode({ attrs: node.attrs as { style: unknown; raw: unknown } }) },
    ]
  },
  addStorage() {
    return {
      markdown: {
        serialize: (state: { write: (text: string) => void }, node: { attrs: { raw: unknown } }) => {
          state.write(typeof node.attrs.raw === 'string' ? node.attrs.raw : '')
        },
      },
    }
  },
})
