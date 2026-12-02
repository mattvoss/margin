import { Node, mergeAttributes } from '@tiptap/core'

export const SelectionTag = Node.create({
  name: 'selectionTag',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      text: { default: '' },
      from: { default: 0 },
      to: { default: 0 },
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-selection-tag]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, {
      'data-selection-tag': 'true',
      'aria-label': 'Selected editor text',
      class: 'composer-selection-tag',
    }), '@selection']
  },
})
