// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/api', () => ({
  API_BASE: '',
  apiFetch: vi.fn(),
}))

import { apiFetch } from '../lib/api'
import { DEFAULT_SETTINGS } from '../lib/settingsScope'
import { useEditorStore } from './editorStore'
import { useSettingsStore } from './settingsStore'

const apiFetchMock = apiFetch as unknown as ReturnType<typeof vi.fn>

function okResponse(): Response {
  return { ok: true, statusText: 'OK', json: async () => ({}) } as unknown as Response
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  useSettingsStore.setState({ settings: DEFAULT_SETTINGS })
  useEditorStore.setState({
    content: '',
    currentFilePath: null,
    openedFiles: [],
    lastEditedPaths: {},
    aiPendingEdit: null,
    autoSaveTimer: null,
    isSaving: false,
    isStreaming: false,
    editor: null,
  })
})

afterEach(() => {
  const timer = useEditorStore.getState().autoSaveTimer
  if (timer) clearTimeout(timer)
  vi.useRealTimers()
})

describe('acceptAiEdit', () => {
  it('persists the accepted AI content and clears the review', async () => {
    apiFetchMock.mockResolvedValue(okResponse())
    useEditorStore.setState({
      currentFilePath: 'chapters/chapter-1.md',
      content: '# Chapter 1\n\nAI rewritten text',
      openedFiles: [
        {
          name: 'chapter-1.md',
          path: 'chapters/chapter-1.md',
          content: '# Chapter 1\n\nAI rewritten text',
          originalContent: '# Chapter 1\n\noriginal text',
        },
      ],
      aiPendingEdit: { previousContent: '# Chapter 1\n\noriginal text' },
    })

    await useEditorStore.getState().acceptAiEdit()

    // Saving a categorized Markdown file also performs the non-blocking
    // manuscript-memory refresh.
    expect(apiFetchMock).toHaveBeenCalledTimes(2)
    const [url, init] = apiFetchMock.mock.calls[0] as [string, RequestInit]
    expect(String(url)).toBe('/api/workspace/files')
    expect(init.method).toBe('PUT')
    const body = JSON.parse(String(init.body)) as { filename: string; content: string }
    expect(body.filename).toBe('chapters/chapter-1.md')
    expect(body.content).toBe('# Chapter 1\n\nAI rewritten text')
    expect(String(apiFetchMock.mock.calls[1]?.[0])).toBe('/api/memory/file')

    const s = useEditorStore.getState()
    expect(s.aiPendingEdit).toBeNull()
    expect(s.openedFiles[0].originalContent).toBe('# Chapter 1\n\nAI rewritten text')
  })

  it('does not save when the accepted content is unchanged', async () => {
    apiFetchMock.mockResolvedValue(okResponse())
    useEditorStore.setState({
      currentFilePath: 'a.md',
      content: 'same',
      openedFiles: [
        { name: 'a.md', path: 'a.md', content: 'same', originalContent: 'same' },
      ],
      aiPendingEdit: { previousContent: 'same' },
    })

    await useEditorStore.getState().acceptAiEdit()

    expect(apiFetchMock).not.toHaveBeenCalled()
    expect(useEditorStore.getState().aiPendingEdit).toBeNull()
  })

  it('does not save untitled documents', async () => {
    apiFetchMock.mockResolvedValue(okResponse())
    useEditorStore.setState({
      currentFilePath: null,
      content: 'AI text',
      openedFiles: [],
      aiPendingEdit: { previousContent: '' },
    })

    await useEditorStore.getState().acceptAiEdit()

    expect(apiFetchMock).not.toHaveBeenCalled()
    expect(useEditorStore.getState().aiPendingEdit).toBeNull()
  })
})

describe('autosave while a review is pending', () => {
  it('writes the pre-edit content, never the unreviewed AI text', async () => {
    vi.useFakeTimers()
    apiFetchMock.mockResolvedValue(okResponse())
    useEditorStore.setState({
      currentFilePath: 'a.md',
      content: 'AI text',
      openedFiles: [
        { name: 'a.md', path: 'a.md', content: 'AI text', originalContent: 'original' },
      ],
      // User had edited before the AI edit — previousContent must win.
      aiPendingEdit: { previousContent: 'user edit' },
    })

    useEditorStore.getState().setContent('AI text')
    await vi.advanceTimersByTimeAsync(1000)

    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    const [, init] = apiFetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(String(init.body)) as { content: string }
    expect(body.content).toBe('user edit')
  })
})

describe('openFile', () => {
  it('is a no-op when the path is already current', async () => {
    apiFetchMock.mockResolvedValue(okResponse())
    useEditorStore.setState({
      currentFilePath: 'a.md',
      content: 'edited',
      openedFiles: [
        { name: 'a.md', path: 'a.md', content: 'edited', originalContent: 'original' },
      ],
    })

    await useEditorStore.getState().openFile('a.md')

    expect(apiFetchMock).not.toHaveBeenCalled()
  })

  it('saves the current document before switching', async () => {
    apiFetchMock.mockResolvedValue(okResponse())
    useEditorStore.setState({
      currentFilePath: 'a.md',
      content: 'edited',
      openedFiles: [
        { name: 'a.md', path: 'a.md', content: 'edited', originalContent: 'original' },
        { name: 'b.md', path: 'b.md', content: 'B', originalContent: 'B' },
      ],
    })

    await useEditorStore.getState().openFile('b.md')

    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = apiFetchMock.mock.calls[0] as [string, RequestInit]
    expect(String(url)).toBe('/api/workspace/files')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(String(init.body))).toMatchObject({
      filename: 'a.md',
      content: 'edited',
    })
    expect(useEditorStore.getState().currentFilePath).toBe('b.md')
    expect(useEditorStore.getState().content).toBe('B')
  })

  it('fetches lazily listed content on first open', async () => {
    apiFetchMock.mockResolvedValue({
      ok: true,
      statusText: 'OK',
      json: async () => ({ content: 'remote body' }),
    } as unknown as Response)
    useEditorStore.setState({
      currentFilePath: 'a.md',
      content: 'A',
      openedFiles: [
        { name: 'a.md', path: 'a.md', content: 'A', originalContent: 'A' },
        { name: 'c.md', path: 'c.md', content: '', originalContent: '' },
      ],
    })

    await useEditorStore.getState().openFile('c.md')

    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = apiFetchMock.mock.calls[0] as [string, RequestInit]
    expect(String(url)).toBe('/api/workspace/files/c.md')
    expect(init.method).toBe('POST')
    expect(useEditorStore.getState().currentFilePath).toBe('c.md')
    expect(useEditorStore.getState().content).toBe('remote body')
    expect(
      useEditorStore.getState().openedFiles.find((f) => f.path === 'c.md')?.content,
    ).toBe('remote body')
  })

  it('remembers the selected file even when it has not been edited', async () => {
    apiFetchMock.mockResolvedValue(okResponse())
    useEditorStore.setState({
      openedFiles: [
        { name: 'a.md', path: 'a.md', content: 'A', originalContent: 'A' },
      ],
    })

    await useEditorStore.getState().openFile('a.md')

    expect(useEditorStore.getState().lastEditedPaths).toEqual({ sample: 'a.md' })
  })
})

describe('selected assist mode', () => {
  it('persists the last selected mode in the editor store', () => {
    useEditorStore.getState().setMode('write')

    expect(useEditorStore.getState().mode).toBe('write')
    expect(JSON.parse(localStorage.getItem('margin:editor-workspace') ?? '{}')).toMatchObject({
      state: { mode: 'write' },
    })
  })
})

describe('autosave while streaming', () => {
  function seedStreaming() {
    useEditorStore.setState({
      isStreaming: true,
      currentFilePath: 'a.md',
      content: 'partial',
      openedFiles: [
        { name: 'a.md', path: 'a.md', content: 'partial', originalContent: 'orig' },
      ],
      aiPendingEdit: null,
    })
  }

  it('does not persist partial streamed content', async () => {
    vi.useFakeTimers()
    apiFetchMock.mockResolvedValue(okResponse())
    seedStreaming()

    useEditorStore.getState().setContent('partial more')
    await vi.advanceTimersByTimeAsync(1000)

    expect(apiFetchMock).not.toHaveBeenCalled()
    expect(useEditorStore.getState().autoSaveTimer).toBeNull()
  })

  it('flushSave is a no-op while streaming', async () => {
    apiFetchMock.mockResolvedValue(okResponse())
    seedStreaming()

    await useEditorStore.getState().flushSave()

    expect(apiFetchMock).not.toHaveBeenCalled()
  })

  it('resumes autosave once streaming ends', async () => {
    vi.useFakeTimers()
    apiFetchMock.mockResolvedValue(okResponse())
    seedStreaming()

    useEditorStore.getState().setContent('partial more')
    await vi.advanceTimersByTimeAsync(1000)
    expect(apiFetchMock).not.toHaveBeenCalled()

    useEditorStore.getState().setIsStreaming(false)
    useEditorStore.getState().setContent('final content')
    await vi.advanceTimersByTimeAsync(1000)

    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    const [, init] = apiFetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(String(init.body)) as { content: string }
    expect(body.content).toBe('final content')
  })
})

describe('last edited file memory', () => {
  const file = {
    name: 'chapter-1.md',
    path: 'chapters/chapter-1.md',
    content: 'original',
    originalContent: 'original',
  }

  it('records only real edits, keyed by workspace', () => {
    useEditorStore.setState({
      currentFilePath: file.path,
      openedFiles: [file],
      lastEditedPaths: {},
    })

    useEditorStore.getState().setContent('original')
    expect(useEditorStore.getState().lastEditedPaths).toEqual({})

    useEditorStore.getState().setContent('changed')
    expect(useEditorStore.getState().lastEditedPaths).toEqual({
      sample: 'chapters/chapter-1.md',
    })

    useSettingsStore.setState({
      settings: { ...DEFAULT_SETTINGS, linked_workspace_dir: '/ws' },
    })
    useEditorStore.getState().setContent('changed again')
    expect(useEditorStore.getState().lastEditedPaths).toEqual({
      sample: 'chapters/chapter-1.md',
      '/ws': 'chapters/chapter-1.md',
    })
  })
})
