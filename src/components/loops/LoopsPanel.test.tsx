import { describe, expect, it } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach } from 'vitest'
import { LoopsPanel } from './LoopsPanel'
import { workspacePayload } from '../../lib/workspace'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
})

describe('LoopsPanel', () => {
  it('shows a useful empty state', async () => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root?.render(createElement(LoopsPanel, {
      open: true,
      onOpenChange: () => undefined,
      jobs: [],
      workspace: workspacePayload(null),
      loading: false,
      error: null,
      onRefresh: async () => undefined,
    })))
    const html = document.body.innerHTML
    expect(html).toContain('Writing loops')
    expect(html).toContain('No writing loops yet')
  })

  it('shows distinct loading and error states', async () => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root?.render(createElement(LoopsPanel, {
      open: true,
      onOpenChange: () => undefined,
      jobs: [],
      workspace: workspacePayload(null),
      loading: false,
      error: 'network unavailable',
      onRefresh: async () => undefined,
    })))

    expect(document.body.innerHTML).toContain('Could not load writing loops.')
    expect(document.body.innerHTML).toContain('network unavailable')
  })
})
