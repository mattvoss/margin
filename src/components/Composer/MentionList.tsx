import { useEffect, useRef } from 'react'
import type { ComposerMention } from './types'

export function MentionList({
  items,
  selectedIndex,
  onSelect,
  onHover,
  emptyMessage,
}: {
  items: ComposerMention[]
  selectedIndex: number
  onSelect: (item: ComposerMention) => void
  onHover: (index: number) => void
  emptyMessage: string
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    refs.current[selectedIndex]?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedIndex, items])

  return (
    <div
      role="listbox"
      aria-label="Mention suggestions"
      className="max-h-[min(360px,60vh)] overflow-y-auto overscroll-contain rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 shadow-lg"
    >
      {items.length === 0 ? (
        <div role="status" className="px-2 py-2 text-[11px] text-[var(--text-muted)]">{emptyMessage}</div>
      ) : items.map((item, index) => (
        <button
          key={`${item.kind}:${item.id}`}
          ref={(element) => { refs.current[index] = element }}
          type="button"
          role="option"
          aria-selected={index === selectedIndex}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => onHover(index)}
          onClick={() => onSelect(item)}
          className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left ${index === selectedIndex ? 'bg-[var(--bg-hover)]' : ''}`}
        >
          <span className="truncate text-[11px] font-medium text-[var(--text)]">{item.kind === 'file' ? item.name : `@${item.id}`}</span>
          <span className="truncate text-[10px] text-[var(--text-muted)]">{item.kind === 'file' ? item.path : (item.description ?? item.label)}</span>
        </button>
      ))}
    </div>
  )
}
