export interface SuggestionPosition {
  top: number
  left: number
  placement: 'above' | 'below'
  maxHeight: number
}

export function suggestionPosition(
  rect: Pick<DOMRect, 'top' | 'bottom' | 'left'>,
  viewport: { width: number; height: number },
  gap = 8,
  preferredHeight = 360,
  popupWidth = 360,
  viewportMargin = 8,
): SuggestionPosition {
  const below = Math.max(0, viewport.height - rect.bottom - gap)
  const above = Math.max(0, rect.top - gap)
  const placement = below >= above ? 'below' : 'above'
  const available = placement === 'below' ? below : above
  // Never make the popup taller than the side of the viewport it occupies.
  // Very short viewports may leave less than a normal row height; preserving
  // that constraint is preferable to letting the menu escape the viewport.
  const maxHeight = Math.max(1, Math.min(preferredHeight, available))
  const availableWidth = Math.max(1, viewport.width - viewportMargin * 2)
  const width = Math.min(popupWidth, availableWidth)
  return {
    left: Math.max(viewportMargin, Math.min(rect.left, viewport.width - viewportMargin - width)),
    top: placement === 'below' ? rect.bottom + gap : Math.max(8, rect.top - gap),
    placement,
    maxHeight,
  }
}
