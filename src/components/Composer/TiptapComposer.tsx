import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import type { JSONContent } from '@tiptap/core'
import { createMentionExtension } from './mentionExtension'
import { SelectionTag } from './selectionTag'
import type { ComposerMention, ComposerOutput } from './types'
import { serializeComposerContent } from './serialization'
import { adjacentMentionDeletion } from './mentionDeletion'
import {
  decodePromptClipboardPayload,
  PROMPT_CLIPBOARD_MIME,
  type PromptClipboardPayload,
} from '../../lib/promptClipboard'

export interface TiptapComposerHandle {
  clear: () => void
  focus: () => void
  setContent: (content: JSONContent) => void
  insertSelection: (selection: { text: string; from: number; to: number }) => void
}

interface TiptapComposerProps {
  value?: string
  initialContent?: JSONContent
  onChange: (output: ComposerOutput) => void
  onSubmit: () => void
  onEscape?: () => void
  getMentionItems: (query: string) => ComposerMention[]
  onMentionSelected?: (item: ComposerMention) => boolean | void
  emptyMentionMessage: string
  placeholder: string
  ariaLabel: string
  className?: string
  autoFocus?: boolean
  onFocus?: () => void
  onPromptPaste?: (payload: PromptClipboardPayload) => boolean | void
}

export const TiptapComposer = forwardRef<TiptapComposerHandle, TiptapComposerProps>(({ 
  value,
  initialContent,
  onChange,
  onSubmit,
  onEscape,
  getMentionItems,
  onMentionSelected,
  emptyMentionMessage,
  placeholder,
  ariaLabel,
  className = '',
  autoFocus = false,
  onFocus,
  onPromptPaste,
}, ref) => {
  const lastExternalValue = useRef(value)
  const suggestionOpen = useRef(false)
  const callbacks = useRef({ getMentionItems, onMentionSelected, onFocus, onPromptPaste })
  callbacks.current = { getMentionItems, onMentionSelected, onFocus, onPromptPaste }
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: false, blockquote: false, codeBlock: false, horizontalRule: false, bulletList: false, orderedList: false, listItem: false }),
      createMentionExtension({
        getItems: (query) => callbacks.current.getMentionItems(query),
        emptyMessage: emptyMentionMessage,
        onSelect: (item) => callbacks.current.onMentionSelected?.(item),
        onSuggestionOpenChange: (open) => { suggestionOpen.current = open },
      }),
      SelectionTag,
    ],
    content: initialContent ?? undefined,
    autofocus: autoFocus,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': ariaLabel,
        'data-placeholder': placeholder,
        class: `block min-h-[52px] max-h-[180px] w-full flex-1 self-stretch overflow-y-auto whitespace-pre-wrap break-words bg-transparent px-3 py-2 text-left text-[12px] leading-relaxed text-[var(--text)] outline-none empty:before:pointer-events-none empty:before:text-[var(--text-muted)] empty:before:content-[attr(data-placeholder)] ${className}`,
      },
      handleKeyDown: (_view, event) => {
        if (event.key === 'Escape') {
          onEscape?.()
          return false
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          // Let the suggestion plugin consume Enter and insert the highlighted
          // mention. Submitting here would send the pre-selection text.
          if (suggestionOpen.current) return false
          onSubmit()
          return true
        }
        if (!suggestionOpen.current && (event.key === 'Backspace' || event.key === 'Delete')) {
          const { from, to, $from, $to } = _view.state.selection
          const deletion = adjacentMentionDeletion({ key: event.key, from, to, nodeBefore: $from.nodeBefore, nodeAfter: $to.nodeAfter })
          if (deletion) {
            event.preventDefault()
            _view.dispatch(_view.state.tr.delete(deletion.from, deletion.to))
            return true
          }
        }
        return false
      },
      handlePaste: (view, event) => {
        const encoded = event.clipboardData?.getData(PROMPT_CLIPBOARD_MIME)
        if (encoded) {
          const payload = decodePromptClipboardPayload(encoded)
          if (payload && callbacks.current.onPromptPaste) {
            if (callbacks.current.onPromptPaste(payload) !== false) return true
          }
        }
        const text = event.clipboardData?.getData('text/plain')
        if (text == null) return false
        view.dispatch(view.state.tr.insertText(text))
        return true
      },
      handleDOMEvents: {
        focus: () => {
          callbacks.current.onFocus?.()
          return false
        },
      },
    },
    onUpdate: ({ editor: currentEditor }) => onChange(serializeComposerContent(currentEditor.getJSON())),
  })

  useEffect(() => {
    if (!editor || value === undefined || value === lastExternalValue.current) return
    lastExternalValue.current = value
    if (value === '') editor.commands.clearContent()
  }, [editor, value])

  useImperativeHandle(ref, () => ({
    clear: () => editor?.commands.clearContent(),
    focus: () => editor?.commands.focus('end'),
    setContent: (content) => editor?.commands.setContent(content),
   insertSelection: (selection) => editor?.commands.insertContent([
     { type: 'selectionTag', attrs: selection },
     { type: 'text', text: ' ' },
   ]),
  }), [editor])

  return <EditorContent editor={editor} className="min-w-0 w-full flex-1 self-stretch" />
})

TiptapComposer.displayName = 'TiptapComposer'
