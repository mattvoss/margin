export interface SavedContentEditableSelection {
  range: Range
}

/** Keep the caret in editable text after inserting a non-editable chip. */
export function moveCaretToEndOfTextNode(node: Text): void {
  const selection = window.getSelection()
  if (!selection || !node.isConnected) return
  const range = document.createRange()
  range.setStart(node, node.length)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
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
