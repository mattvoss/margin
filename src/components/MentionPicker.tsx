import { type Ref, useEffect, useRef } from 'react'
import type { MentionPickerOption } from '../lib/mentionPicker'

export type { MentionPickerOption } from '../lib/mentionPicker'

export function MentionPicker<T>({
  options,
  highlightedIndex,
  onHighlight,
  onSelect,
  emptyMessage,
  testId = 'mention-picker',
  containerRef,
}: {
  options: MentionPickerOption<T>[]
  highlightedIndex: number
  onHighlight: (index: number) => void
  onSelect: (value: T) => void
  emptyMessage: string
  testId?: string
  containerRef?: Ref<HTMLDivElement>
}) {
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const optionKeys = options.map((option) => option.key).join('\u0000')

  useEffect(() => {
    optionRefs.current[highlightedIndex]?.scrollIntoView?.({ block: 'nearest' })
  }, [highlightedIndex, optionKeys])

  return (
    <div
      data-testid={testId}
      ref={containerRef}
      role="listbox"
      aria-label="Mention suggestions"
      className="absolute inset-x-0 bottom-[calc(100%+0.5rem)] z-50 max-h-[min(360px,60vh)] overflow-y-auto overscroll-contain rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 shadow-lg"
    >
      {options.length > 0 ? options.map((option, index) => (
        <button
          key={option.key}
          ref={(element) => { optionRefs.current[index] = element }}
          type="button"
          role="option"
          aria-selected={index === highlightedIndex}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(option.value)}
          onMouseEnter={() => onHighlight(index)}
          className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left ${index === highlightedIndex ? 'bg-[var(--bg-hover)]' : ''}`}
        >
          <span className="truncate text-[11px] font-medium text-[var(--text)]">{option.primary}</span>
          {option.secondary && (
            <span className="truncate text-[10px] text-[var(--text-muted)]">{option.secondary}</span>
          )}
        </button>
      )) : (
        <div role="status" className="px-2 py-2 text-[11px] text-[var(--text-muted)]">
          {emptyMessage}
        </div>
      )}
    </div>
  )
}
