import { createRoot, type Root } from 'react-dom/client'
import Mention from '@tiptap/extension-mention'
import { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion'
import { MentionList } from './MentionList'
import type { ComposerMention } from './types'
import { suggestionPosition } from './suggestionPosition'
import { rankMentionCandidates } from '../../lib/fileMentions'

export function createMentionExtension({
  getItems,
  emptyMessage,
  onSelect,
  onSuggestionOpenChange,
}: {
  getItems: (query: string) => ComposerMention[]
  emptyMessage: string
  onSelect?: (item: ComposerMention) => boolean | void
  onSuggestionOpenChange?: (open: boolean) => void
}) {
  return Mention.extend({
    addAttributes() {
      return {
        id: { default: null },
        label: { default: null },
        kind: { default: null },
        name: { default: null },
        path: { default: null },
        description: { default: null },
      }
    },
  }).configure({
    HTMLAttributes: { class: 'composer-mention' },
    deleteTriggerWithBackspace: true,
    renderText: ({ node }) => `@${node.attrs.label ?? node.attrs.id}`,
    renderHTML: ({ node }) => [
      'span',
      { class: 'composer-mention', 'data-mention-kind': node.attrs.kind, 'data-mention-id': node.attrs.id },
      `@${node.attrs.label ?? node.attrs.id}`,
    ],
    suggestion: {
      char: '@',
       items: ({ query }) => rankMentionCandidates(
         getItems(query),
         query,
         (item) => [item.label, item.id, item.kind === 'file' ? `${item.name} ${item.path}` : item.description ?? ''],
       ),
      command: ({ editor, range, props }) => {
        editor.chain().focus().insertContentAt(range, [
          { type: 'mention', attrs: props },
          { type: 'text', text: ' ' },
        ]).run()
      },
      render: () => {
        let root: Root | null = null
        let popup: HTMLDivElement | null = null
        let selectedIndex = 0
        let currentProps: SuggestionProps<ComposerMention> | null = null

        const render = (props: SuggestionProps<ComposerMention>) => {
          currentProps = props
          if (!popup) return
          const rect = props.clientRect?.()
          if (rect) {
            const popupWidth = popup.offsetWidth || 360
            const position = suggestionPosition(
              rect,
              { width: window.innerWidth, height: window.innerHeight },
              8,
              360,
              popupWidth,
            )
            popup.style.left = `${position.left}px`
            popup.style.top = `${position.placement === 'above' ? position.top - position.maxHeight : position.top}px`
            popup.style.maxHeight = `${position.maxHeight}px`
            popup.style.overflowY = 'auto'
            popup.style.maxWidth = `calc(100vw - 16px)`
            popup.dataset.placement = position.placement
          }
          const items = props.items
          selectedIndex = Math.min(selectedIndex, Math.max(items.length - 1, 0))
          root?.render(
            <MentionList
              items={items}
              selectedIndex={selectedIndex}
              onHover={(index) => {
                selectedIndex = index
                if (currentProps) render(currentProps)
              }}
          onSelect={(item) => { if (onSelect?.(item) !== true) props.command(item) }}
              emptyMessage={emptyMessage}
            />,
          )
        }

        return {
          onStart: (props: SuggestionProps<ComposerMention>) => {
            onSuggestionOpenChange?.(true)
            popup = document.createElement('div')
            popup.className = 'fixed z-[100]'
            document.body.appendChild(popup)
            root = createRoot(popup)
            selectedIndex = 0
            render(props)
          },
          onUpdate: render,
          onKeyDown: (props: SuggestionKeyDownProps) => {
            if (props.event.key === 'ArrowDown') {
              props.event.preventDefault()
              selectedIndex = Math.min(selectedIndex + 1, Math.max((currentProps?.items.length ?? 1) - 1, 0))
              if (currentProps) render(currentProps)
              return true
            }
            if (props.event.key === 'ArrowUp') {
              props.event.preventDefault()
              selectedIndex = Math.max(selectedIndex - 1, 0)
              if (currentProps) render(currentProps)
              return true
            }
            if (props.event.key === 'Enter' && !props.event.shiftKey) {
              props.event.preventDefault()
              const item = currentProps?.items[selectedIndex]
              if (item && currentProps) {
                if (onSelect?.(item) !== true) currentProps.command(item)
              }
              return true
            }
            return false
          },
          onExit: () => {
            onSuggestionOpenChange?.(false)
            root?.unmount()
            popup?.remove()
            root = null
            popup = null
            currentProps = null
          },
        }
      },
    },
  }).extend({
    name: 'mention',
  })
}
