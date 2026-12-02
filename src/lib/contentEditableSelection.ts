export interface SavedContentEditableSelection {
  range: Range
}

export function captureContentEditableSelection(
  root: HTMLElement,
): SavedContentEditableSelection | null {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  return { range: range.cloneRange() }
}

export function restoreContentEditableSelection(
  root: HTMLElement,
  saved: SavedContentEditableSelection | null,
): void {
  if (!saved) return
  const { startContainer, endContainer } = saved.range
  if (!root.contains(startContainer) || !root.contains(endContainer)) return
  const selection = window.getSelection()
  if (!selection) return
  selection.removeAllRanges()
  selection.addRange(saved.range)
}
