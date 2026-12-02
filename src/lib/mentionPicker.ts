import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

export interface MentionPickerOption<T> {
  key: string
  primary: string
  secondary?: string
  value: T
}

export function handleMentionPickerKeyDown<T>(
  event: Pick<ReactKeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>,
  open: boolean,
  options: MentionPickerOption<T>[],
  highlightedIndex: number,
  onHighlight: (index: number) => void,
  onSelect: (value: T) => void,
): boolean {
  if (!open || options.length === 0) return false
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    onHighlight(Math.min(highlightedIndex + 1, options.length - 1))
    return true
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    onHighlight(Math.max(highlightedIndex - 1, 0))
    return true
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    const option = options[highlightedIndex]
    if (option) onSelect(option.value)
    return true
  }
  return false
}
