import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MentionPicker } from './MentionPicker'
import { handleMentionPickerKeyDown, type MentionPickerOption } from '../lib/mentionPicker'

const roots: Array<{ root: Root; container: HTMLDivElement }> = []
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  for (const { root, container } of roots.splice(0)) {
    act(() => root.unmount())
    container.remove()
  }
})

describe('MentionPicker', () => {
  it('renders the supplied options and selects the chosen value', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push({ root, container })
    const onSelect = vi.fn()
    const options: MentionPickerOption<string>[] = [
      { key: 'file:chapter.md', primary: 'chapter.md', secondary: 'chapter.md', value: 'chapter.md' },
      { key: 'subagent:plot', primary: '@plot', secondary: 'Plot Continuity', value: 'plot' },
    ]

    act(() => root.render(createElement(MentionPicker, {
      options,
      highlightedIndex: 0,
      onHighlight: vi.fn(),
      onSelect,
      emptyMessage: 'No matches',
    })))

    const buttons = container.querySelectorAll('button')
    expect(buttons).toHaveLength(2)
    expect(buttons[0]?.textContent).toContain('chapter.md')
    expect(buttons[1]?.textContent).toContain('@plot')
    act(() => buttons[1]?.click())
    expect(onSelect).toHaveBeenCalledWith('plot')
  })

  it('shows a useful empty state when no options match', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push({ root, container })
    act(() => root.render(createElement(MentionPicker, {
      options: [],
      highlightedIndex: 0,
      onHighlight: vi.fn(),
      onSelect: vi.fn(),
      emptyMessage: 'No workspace matches',
    })))
    expect(container.textContent).toContain('No workspace matches')
  })

  it('shares arrow and enter navigation behavior across picker consumers', () => {
    const options: MentionPickerOption<string>[] = [
      { key: 'one', primary: 'One', value: 'one' },
      { key: 'two', primary: 'Two', value: 'two' },
    ]
    const onHighlight = vi.fn()
    const onSelect = vi.fn()
    const down = { key: 'ArrowDown', shiftKey: false, preventDefault: vi.fn() }
    expect(handleMentionPickerKeyDown(down, true, options, 0, onHighlight, onSelect)).toBe(true)
    expect(onHighlight).toHaveBeenCalledWith(1)

    const enter = { key: 'Enter', shiftKey: false, preventDefault: vi.fn() }
    expect(handleMentionPickerKeyDown(enter, true, options, 1, onHighlight, onSelect)).toBe(true)
    expect(onSelect).toHaveBeenCalledWith('two')
  })
})
