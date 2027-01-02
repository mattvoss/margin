import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { LoopToolbar } from './LoopToolbar'

const { mockJobsState } = vi.hoisted(() => ({ mockJobsState: { jobs: [] as unknown[], loading: false, error: null as string | null } }))
vi.mock('./useLoops', () => ({ useLoops: () => ({ ...mockJobsState, refresh: vi.fn() }) }))
const { mockSettingsStore } = vi.hoisted(() => ({ mockSettingsStore: Object.assign(
  (selector: (state: { settings: { linked_workspace_dir: null } }) => unknown) => selector({ settings: { linked_workspace_dir: null } }),
  { persist: { hasHydrated: () => true } },
) }))
vi.mock('../../stores/settingsStore', () => ({ useSettingsStore: mockSettingsStore }))
vi.mock('../../stores/editorStore', () => ({ useEditorStore: Object.assign(
  (selector: (state: { content: string; openedFiles: Array<{ path: string; content: string; originalContent: string }>; currentFilePath: string }) => unknown) => selector({ content: '', currentFilePath: 'chapters/01.md', openedFiles: [{ path: 'chapters/01.md', content: '', originalContent: '' }] }),
  { getState: () => ({ content: '', currentFilePath: 'chapters/01.md', openedFiles: [{ path: 'chapters/01.md', content: '', originalContent: '' }], saveFile: vi.fn(async () => undefined), setIsSaving: vi.fn() }) },
) }))
vi.mock('../../stores/toastStore', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('LoopToolbar', () => {
  afterEach(() => {
    mockJobsState.jobs = []
    mockJobsState.loading = false
    mockJobsState.error = null
  })

  it('renders a shadcn toolbar and run-loop/editor indicators', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root: Root = createRoot(container)
    await act(async () => root.render(createElement(LoopToolbar, { artifactPath: 'chapters/01.md' })))
    const html = document.body.innerHTML
    expect(html).toContain('role="toolbar"')
    expect(html).toContain('Run writing loop')
    expect(html).toContain('Open writing loops')
    expect(html).toContain('chapters/01.md')
    await act(async () => root.unmount())
    container.remove()
  })

  it('opens the loop panel for ready drafts instead of offering a second run', async () => {
    mockJobsState.jobs = [{ id: 'loop-1', artifactPath: 'chapters/01.md', status: 'ready', brief: 'Review', updatedAt: '2027-01-01T00:00:00.000Z' }]
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => root.render(createElement(LoopToolbar, { artifactPath: 'chapters/01.md' })))

    expect(document.body.textContent).toContain('Ready for review')
    expect(document.body.querySelector('button[aria-label="Open writing loop status: ready"]')).not.toBeNull()
    await act(async () => root.unmount())
    container.remove()
  })
})
