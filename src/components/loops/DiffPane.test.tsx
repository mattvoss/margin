import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DiffPane } from './DiffPane'
import { buildParagraphDiff } from '../../lib/paragraphDiff'

describe('DiffPane', () => {
  it('shows additions and removals using the shared paragraph diff', () => {
    const parts = buildParagraphDiff('Same.\n\nOld paragraph.', 'Same.\n\nNew paragraph.')
    expect(parts).toContainEqual({ kind: 'removed', value: 'Old paragraph.' })
    expect(parts).toContainEqual({ kind: 'added', value: 'New paragraph.' })
    const html = renderToStaticMarkup(<DiffPane original="Same.\n\nOld paragraph." proposed="Same.\n\nNew paragraph." />)
    expect(html).toContain('Old paragraph.')
    expect(html).toContain('New paragraph.')
    expect(html).toContain('live file unchanged')
  })

  it('disables accept when unresolved conflicts exist and requires explicit stale confirmation', () => {
    const conflictHtml = renderToStaticMarkup(<DiffPane original="base" proposed="draft" conflicts={2} onAccept={() => undefined} />)
    expect(conflictHtml).toContain('disabled')
    expect(conflictHtml).toContain('Resolve overlapping edits')
    const staleHtml = renderToStaticMarkup(<DiffPane original="base" proposed="merge" stale onConfirmStale={() => undefined} />)
    expect(staleHtml).toContain('Confirm merge')
    expect(staleHtml).toContain('live document changed')
    expect(staleHtml).not.toContain('Accept draft')
  })
})
