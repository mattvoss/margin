import type { JSONContent } from '@tiptap/core'
import type { MentionTarget, PromptSegment } from '../../lib/promptMentions'
import type { ComposerMentionAttributes, ComposerOutput, ComposerSelection } from './types'

function mentionText(attrs: Partial<ComposerMentionAttributes>): string {
  return `@${attrs.label || attrs.id}`
}

function appendNode(node: JSONContent, output: { text: string; refPaths: string[]; subagent: string | null; selections: ComposerSelection[] }) {
  if (node.type === 'text') {
    output.text += node.text ?? ''
    return
  }
  if (node.type === 'mention') {
    const attrs = (node.attrs ?? {}) as Partial<ComposerMentionAttributes>
    output.text += mentionText(attrs)
    if (attrs.kind === 'file' && attrs.path && !output.refPaths.includes(attrs.path)) output.refPaths.push(attrs.path)
    if (attrs.kind === 'subagent' && !output.subagent) output.subagent = attrs.id ?? attrs.label ?? null
    return
  }
  if (node.type === 'selectionTag') {
    const attrs = node.attrs as Partial<ComposerSelection> | undefined
    // Each cue keeps its own range/text so several editor selections can ride
    // along in one message instead of the last one overwriting the rest.
    if (attrs?.text != null) {
      output.selections.push({ text: attrs.text, from: Number(attrs.from ?? 0), to: Number(attrs.to ?? 0) })
      output.text += `@selection(${attrs.text.length.toLocaleString()} ch)`
    }
    return
  }
  for (const child of node.content ?? []) appendNode(child, output)
  if (node.type === 'paragraph' && output.text && !output.text.endsWith('\n')) output.text += '\n'
}

export function serializeComposerContent(content: JSONContent | null | undefined): ComposerOutput {
  const output = { text: '', refPaths: [], subagent: null, selections: [] } satisfies ComposerOutput
  for (const node of content?.content ?? []) appendNode(node, output)
  return { ...output, text: output.text.replace(/\n+$/g, '').trim() }
}

export function promptSegmentsToTiptapContent(segments: PromptSegment[]): JSONContent {
  return {
    type: 'doc',
    content: [{
      type: 'paragraph',
      content: segments.flatMap((segment): JSONContent[] => {
        if (segment.type === 'text') return segment.value ? [{ type: 'text', text: segment.value }] : []
        if (segment.type === 'selection') return [{ type: 'selectionTag', attrs: segment.selection }]
        return [{
          type: 'mention',
          attrs: {
            id: segment.target.path,
            label: segment.target.name,
            kind: 'file',
            name: segment.target.name,
            path: segment.target.path,
          },
        }]
      }),
    }],
  }
}

export function mentionTargetToAttributes(target: MentionTarget): ComposerMentionAttributes {
  return { id: target.path, label: target.name, kind: 'file', name: target.name, path: target.path }
}
