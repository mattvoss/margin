import { describe, expect, it } from 'vitest'
import { suggestionPosition } from './suggestionPosition'

describe('suggestionPosition', () => {
  it('opens above when the caret is near the bottom of the viewport', () => {
    expect(suggestionPosition({ top: 720, bottom: 744, left: 100 }, { width: 1024, height: 768 })).toEqual({
      top: 712,
      left: 100,
      placement: 'above',
      maxHeight: 360,
    })
  })

  it('opens below when there is more room below the caret', () => {
    expect(suggestionPosition({ top: 100, bottom: 124, left: 100 }, { width: 1024, height: 768 })).toEqual({
      top: 132,
      left: 100,
      placement: 'below',
      maxHeight: 360,
    })
  })

  it('limits the list to the available side of a short viewport', () => {
    expect(suggestionPosition({ top: 0, bottom: 10, left: 100 }, { width: 500, height: 100 })).toEqual({
      top: 18,
      left: 100,
      placement: 'below',
      maxHeight: 82,
    })
  })
})
