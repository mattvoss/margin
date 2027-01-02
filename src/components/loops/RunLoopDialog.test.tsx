import { describe, expect, it, vi, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { RunLoopDialog } from './RunLoopDialog'
import { workspacePayload } from '../../lib/workspace'

const { mockEditorContent, mockLoopAgents } = vi.hoisted(() => ({
  mockEditorContent: { value: '# Draft chapter' },
  mockLoopAgents: {} as Record<string, { model_ref?: string; model?: string }>,
}))
vi.mock('../../stores/editorStore', () => ({
  useEditorStore: Object.assign(
    (selector: (state: { content: string; openedFiles: Array<{ path: string; content: string; originalContent: string }>; currentFilePath: string }) => unknown) => selector({ content: mockEditorContent.value, currentFilePath: 'chapters/01.md', openedFiles: [{ path: 'chapters/01.md', content: mockEditorContent.value, originalContent: '# Draft chapter' }] }),
    { getState: () => ({ content: mockEditorContent.value, currentFilePath: 'chapters/01.md', openedFiles: [{ path: 'chapters/01.md', content: mockEditorContent.value, originalContent: '# Draft chapter' }], saveFile: vi.fn(async () => undefined), setIsSaving: vi.fn() }) },
  ),
}))
vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: (selector: (state: { settings: { agents: { loop: typeof mockLoopAgents } } }) => unknown) => selector({ settings: { agents: { loop: mockLoopAgents } } }),
}))
vi.mock('../../stores/toastStore', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  container?.remove()
  root = null
  container = null
  mockEditorContent.value = '# Draft chapter'
  for (const id of Object.keys(mockLoopAgents)) delete mockLoopAgents[id]
})

async function renderDialog(artifactPath: string | null) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root?.render(createElement(RunLoopDialog, {
    artifactPath,
    workspace: workspacePayload(null),
    open: true,
    onOpenChange: () => undefined,
  })))
  return document.body.innerHTML
}

describe('RunLoopDialog', () => {
  it('shows document, schedule, privacy, and round settings', async () => {
    const html = await renderDialog('chapters/01.md')
    expect(html).toContain('Run writing loop')
    expect(html).toContain('chapters/01.md')
    expect(html).toContain('Maximum review rounds')
    expect(html).toContain('Start now')
    expect(html).toContain('Schedule')
    expect(html).toContain('Role models')
    expect(html).toContain('The original is updated only after you accept')
  })

  it('shows role model overrides from loop agent settings', async () => {
    mockLoopAgents['loop-critic'] = { model_ref: 'endpoint:reviewer' }
    const html = await renderDialog('chapters/01.md')

    expect(html).toContain('critic: endpoint:reviewer')
    delete mockLoopAgents['loop-critic']
  })

  it('requires an open Markdown artifact', async () => {
    const html = await renderDialog(null)
    expect(html).toContain('Open a Markdown document')
  })

  it('blocks the submit action while the editor has unsaved changes', async () => {
    mockEditorContent.value = '# Unsaved editor content'
    const html = await renderDialog('chapters/01.md')
    expect(html).toContain('Wait for the current document to save')
    expect(html).toContain('disabled')
  })

})
