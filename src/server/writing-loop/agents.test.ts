import { describe, it, expect, vi } from 'vitest'
import { createRoleExecutor, type LlmFn, argsSummary } from './agents.server'
import { WritingLoopEngine } from './engine.server'
import type { EngineDeps } from './engine.server'
import type { LoopJob } from './loop-store.server'

const job = (): LoopJob => ({
  id: 'loop-1',
  workspaceId: 'ws',
  artifactPath: 'chapters/ch01.md',
  artifactType: 'chapter',
  status: 'queued',
  brief: 'Polish.',
  fixed: '',
  open: '',
  targetReader: '',
  roundCap: 1,
  scheduleKind: 'now',
  cronExpr: null,
  timezone: 'UTC',
  nextRunAt: null,
  sourceHash: 'h',
  draftRoot: '.work/drafts/loop-1',
  configJson: null,
  modelRefs: {},
  stopReason: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  startedAt: null,
  finishedAt: null,
  attemptCount: 0,
})

const criticReport = JSON.stringify({ role: 'critic', findings: [], stopCondition: 'taste_only' })

describe('agents.server integration', () => {
  const writerProse = 'This is the improved draft of the chapter.\n'
  it('engine + real executor run a full taste_only cycle with a fake LLM', async () => {
    // The LLM does not receive the role, so distinguish via the system prompt.
    const llm: LlmFn = async (input) => ({
      text: input.system.includes('loop-writer.md') ? writerProse : criticReport,
    })
    const executor = createRoleExecutor({
      llm,
      rolePrompt: async (f) => `# ${f}`,
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    })

    const deps: EngineDeps = {
      store: {
        getJob: async () => job(),
        transitionJob: vi.fn(async () => true),
        appendEvent: vi.fn(async () => 1),
        recordSpawn: vi.fn(async () => undefined),
        recordFinding: vi.fn(async () => undefined),
        recordAttempt: vi.fn(async () => undefined),
      },
      fs: {
        ensureWorkDirs: vi.fn(async () => undefined),
        draftPathFor: () => '.work/drafts/loop-1/chapters/ch01.md',
        readDraft: async () => 'Revised draft body.\n',
        writeDraft: vi.fn(async () => undefined),
        snapshotDraft: vi.fn(async () => ({ path: '/snap', hash: 'h1', text: 'base' })),
        readSource: async () => 'original\n',
        sourceHash: vi.fn(async () => 'src-hash'),
      },
      executor,
      brief: { fixed: 'f', open: 'o', targetReader: 't' },
      roundCap: 1,
      artifactType: 'chapter',
      sourceRelPath: 'chapters/ch01.md',
      nowIso: () => '2026-01-01T00:00:00Z',
      onHandback: vi.fn(async () => undefined),
      recordVersion: vi.fn(async () => undefined),
    }
    const engine = new WritingLoopEngine(deps)
    const outcome = await engine.run('loop-1')
    expect(outcome.stoppingReason).toBe('taste_only')
    expect(deps.onHandback).toHaveBeenCalled()
    expect(deps.store.recordFinding).not.toHaveBeenCalled() // no findings
  })

  it('does not expose workspace tools to a blind reader and strips comments from its draft payload', async () => {
    const executorInput: { tools?: Record<string, unknown>; messages?: Array<{ content: string }> } = {}
    const tools = {
      read_workspace_file: { description: 'must not leak to blind role' },
      rg_search: { description: 'must not leak' },
      find_workspace_files: { description: 'must not leak' },
    }
    const executor = createRoleExecutor({
      llm: async (input) => {
        executorInput.tools = input.tools
        executorInput.messages = input.messages
        return { text: JSON.stringify({ role: 'reader-sim', blind: true, findings: [] }) }
      },
      rolePrompt: async () => 'blind role',
      toolsForRole: () => tools,
      modelRef: () => undefined,
    })
    await executor.run({
      role: 'reader-sim',
      artifactType: 'chapter',
      brief: { fixed: '', open: '', targetReader: '' },
      snapshot: { path: '.work/snap.md', hash: 'h', text: '<!-- hidden -->\nA scene with [the gate](../kb/gate.md).' },
      blind: true,
    })
    expect(executorInput.tools).toEqual({})
    const userContent = executorInput.messages?.at(-1)?.content ?? ''
    expect(userContent).not.toContain('hidden')
    expect(userContent).not.toContain('../kb/gate.md')
    expect(userContent).toContain('the gate')
  })

  it('exposes continuity tools to the critic and writer', async () => {
    const executorInput: { tools?: Record<string, unknown> } = {}
    const tools = {
      read_workspace_file: { description: 'allowed' },
      rg_search: { description: 'allowed' },
      find_workspace_files: { description: 'allowed' },
    }
    const executor = createRoleExecutor({
      llm: async (input) => {
        executorInput.tools = input.tools
        return { text: 'ok' }
      },
      rolePrompt: async () => 'role',
      toolsForRole: () => tools,
      modelRef: () => undefined,
    })

    await executor.run({ role: 'critic', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'd', blind: false })
    expect(executorInput.tools).toEqual(tools)

    await executor.run({ role: 'writer', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'd', blind: false })
    expect(executorInput.tools).toEqual(tools)
  })

  it('gives the temporal search tool to the writer but not the critic', async () => {
    let writerTools: Record<string, unknown> | undefined
    let criticTools: Record<string, unknown> | undefined
    const baseTools = {
      read_workspace_file: { description: 'allowed' },
      rg_search: { description: 'allowed' },
      search_workspace_memory: { description: 'memory tool' },
      set_needs_input: { description: 'pause' },
    }
    const writerOnlyTools = { ...baseTools }
    const criticToolsSet = { read_workspace_file: baseTools.read_workspace_file, rg_search: baseTools.rg_search, set_needs_input: baseTools.set_needs_input }
    const executor = createRoleExecutor({
      llm: async (input) => {
        if (input.system.includes('loop-writer.md')) writerTools = input.tools
        else criticTools = input.tools
        return { text: 'ok' }
      },
      rolePrompt: async (file) => `# ${file}`,
      toolsForRole: (role) => (role === 'writer' ? writerOnlyTools : criticToolsSet),
      modelRef: () => undefined,
    })

    await executor.run({ role: 'writer', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'd', blind: false })
    expect(writerTools?.search_workspace_memory).toBeDefined()

    await executor.run({ role: 'critic', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'd', blind: false })
    expect(criticTools?.search_workspace_memory).toBeUndefined()
  })

  it('returns a persisted needs-input pause when an agent emits a decision payload', async () => {
    let promptMessages: Array<{ content: string }> = []
    let shouldPause = true
    const executor = createRoleExecutor({
      llm: async ({ messages }) => {
        promptMessages = messages
        return shouldPause
          ? { text: JSON.stringify({ status: 'needs_input', question: 'Keep the ending ambiguous?', options: ['Yes', 'No'], blocking: true }) }
          : { text: 'Revised draft.' }
      },
      rolePrompt: async () => 'writer role',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    })
    const result = await executor.run({ role: 'writer', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'draft', blind: false })
    expect(result.needsInput).toEqual({ question: 'Keep the ending ambiguous?', options: ['Yes', 'No'], blocking: true })
    shouldPause = false
    await executor.run({
      role: 'writer',
      artifactType: 'chapter',
      brief: { fixed: '', open: '', targetReader: '', resumeAnswer: 'Keep it ambiguous.' },
      draftText: 'draft',
      blind: false,
    })
    expect(promptMessages.at(-1)?.content).toContain('Keep it ambiguous.')
  })

  it('sends the loop goal (brief) to the model so an empty fixed/open/reader brief is not reported as empty', async () => {
    let userContent = ''
    const executor = createRoleExecutor({
      llm: async ({ messages }) => {
        userContent = messages.find((message) => message.role === 'user')?.content ?? ''
        return { text: JSON.stringify({ role: 'preflight', blind: false, status: 'ok', outline: '-', findings: [] }) }
      },
      rolePrompt: async () => 'preflight',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    })
    await executor.run({ role: 'preflight', artifactType: 'chapter', brief: { goal: 'Edit Chapter 1 for pacing and tone.', fixed: '', open: '', targetReader: '' }, draftText: 'Draft source.', blind: false })
    expect(userContent).toContain('Edit Chapter 1 for pacing and tone.')
    expect(userContent).not.toContain('currently empty')
  })

  it('strips an invalid writer report JSON from the draft so it never leaks into the diff', async () => {
    const report = JSON.stringify({ role: 'writer', blind: false, summary: 'Tightened prose.', findings: ['Replaced a cliché.', 'Clarified the reveal.'], stopCondition: 'proceed' })
    const prose = '# Chapter 1\n\nThe revised opening line stands here.'
    // findings-as-strings fails ReviewReportSchema, which previously made the
    // executor fall back to returning the whole raw output (JSON + prose).
    const jsonFirst = await createRoleExecutor({
      llm: async () => ({ text: `${report}\n${prose}` }),
      rolePrompt: async () => 'writer',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    }).run({ role: 'writer', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'original', blind: false })
    expect(jsonFirst.draft).toContain('The revised opening line stands here.')
    expect(jsonFirst.draft).not.toContain('stopCondition')
    expect(jsonFirst.draft).not.toContain('"role"')

    const proseFirst = await createRoleExecutor({
      llm: async () => ({ text: `${prose}\n\n${report}` }),
      rolePrompt: async () => 'writer',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    }).run({ role: 'writer', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'original', blind: false })
    expect(proseFirst.draft).toContain('The revised opening line stands here.')
    expect(proseFirst.draft).not.toContain('stopCondition')
  })

  it('turns an unstructured blocking preflight question into a needs-input result', async () => {
    const executor = createRoleExecutor({
      llm: async () => ({ text: 'I need to know whether the scene ends with the betrayal before I can draft it.' }),
      rolePrompt: async () => 'preflight',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    })
    const result = await executor.run({ role: 'preflight', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'Draft source.', blind: false })

    expect(result.needsInput?.question).toContain('betrayal')
  })

  it('honors a set_needs_input tool call even when the model emits no final JSON', async () => {
    const executor = createRoleExecutor({
      llm: async () => ({ text: '', toolCalls: [{ toolName: 'set_needs_input', input: { question: 'Pick a genre.', options: ['Horror', 'Comedy'], blocking: true } }] }),
      rolePrompt: async () => 'preflight',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    })
    const result = await executor.run({ role: 'preflight', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'Draft source.', blind: false })

    expect(result.needsInput).toEqual({ question: 'Pick a genre.', options: ['Horror', 'Comedy'], blocking: true })
  })

  it('returns an empty draft when a writer response consists only of a fenced report', async () => {
    const report = JSON.stringify({ role: 'writer', blind: false, summary: 'Empty draft test.', findings: [], stopCondition: 'proceed' })
    const text = `\`\`\`json\n${report}\n\`\`\``
    const result = await createRoleExecutor({
      llm: async () => ({ text }),
      rolePrompt: async () => 'writer',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    }).run({ role: 'writer', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'original', blind: false })

    expect(result.draft).toBe('')
  })

  it('returns only the prose when a writer response has prose followed by a fenced report', async () => {
    const report = JSON.stringify({ role: 'writer', blind: false, summary: 'Prose test.', findings: [], stopCondition: 'proceed' })
    const prose = 'The revised prose starts here.'
    const text = `${prose}\n\n\`\`\`json\n${report}\n\`\`\``
    const result = await createRoleExecutor({
      llm: async () => ({ text }),
      rolePrompt: async () => 'writer',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    }).run({ role: 'writer', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'original', blind: false })

    expect(result.draft).toBe(prose + '\n')
    expect(result.draft).not.toContain('```')
  })

  it('preserves fenced code samples that are part of the actual prose', async () => {
    const report = JSON.stringify({ role: 'writer', blind: false, summary: 'Code test.', findings: [], stopCondition: 'proceed' })
    const prose = 'Here is some code:\n```javascript\nconsole.log("hello");\n```\nAnd some more text.'
    const text = `${prose}\n\n` + '```json\n' + report + '\n```'
    const result = await createRoleExecutor({
      llm: async () => ({ text }),
      rolePrompt: async () => 'writer',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    }).run({ role: 'writer', artifactType: 'chapter', brief: { fixed: '', open: '', targetReader: '' }, draftText: 'original', blind: false })

    expect(result.draft).toContain('```javascript')
    expect(result.draft).toContain('console.log("hello");')
    expect(result.draft).not.toContain('"role"')
    expect(result.draft).not.toContain('"stopCondition"')
  })

  it('emits tool_started then tool_finished with a stable callId via onEvent', async () => {
    const events: { status: string; callId: string; toolName: string; error?: string }[] = []
    const executor = createRoleExecutor({
      llm: async (input) => {
        input.onEvent?.({ callId: 'call-1', toolName: 'rg_search', status: 'running', argsSummary: argsSummary('rg_search', { query: 'test', pattern: 'x' }) })
        input.onEvent?.({ callId: 'call-1', toolName: 'rg_search', status: 'done', argsSummary: argsSummary('rg_search', { query: 'test', pattern: 'x' }) })
        return { text: 'done' }
      },
      rolePrompt: async () => 'writer role',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    })
    await executor.run({
      role: 'writer',
      artifactType: 'chapter',
      brief: { fixed: '', open: '', targetReader: '' },
      draftText: 'draft',
      blind: false,
      onToolEvent: (event) => {
        events.push({ status: event.status, callId: event.callId, toolName: event.toolName, error: event.error })
      },
    })
    expect(events.map((e) => `${e.status}:${e.callId}:${e.toolName}`))
      .toEqual(['running:call-1:rg_search', 'done:call-1:rg_search'])
  })

  it('emits tool_finished with status error when the tool fails', async () => {
    const events: { status: string; error?: string }[] = []
    const executor = createRoleExecutor({
      llm: async (input) => {
        input.onEvent?.({ callId: 'call-2', toolName: 'read_workspace_file', status: 'running', argsSummary: argsSummary('read_workspace_file', { path: 'chapters/x.md' }) })
        input.onEvent?.({ callId: 'call-2', toolName: 'read_workspace_file', status: 'error', error: 'not found', argsSummary: argsSummary('read_workspace_file', { path: 'chapters/x.md' }) })
        return { text: '' }
      },
      rolePrompt: async () => 'writer role',
      toolsForRole: () => ({}),
      modelRef: () => undefined,
    })
    await executor.run({
      role: 'writer',
      artifactType: 'chapter',
      brief: { fixed: '', open: '', targetReader: '' },
      draftText: 'draft',
      blind: false,
      onToolEvent: (event) => { events.push({ status: event.status, error: event.error }) },
    })
    expect(events).toEqual([{ status: 'running' }, { status: 'error', error: 'not found' }])
  })
})

describe('argsSummary', () => {
  it('includes values for known keys and truncates long values', () => {
    expect(argsSummary('rg_search', { query: 'a very long search string that exceeds the limit easily okay', pattern: 'p' }))
      .toContain('query: a very long search string that exceeds the ')
  })

  it('omits values for unknown keys, keeping only the key name', () => {
    const summary = argsSummary('write_file', { path: 'out.md', content: 'this is large document text that should not appear' })
    expect(summary).toContain('path: out.md')
    expect(summary).not.toContain('this is large document')
    expect(summary).toContain('content')
    expect(summary).not.toContain('content: this is large')
  })

  it('caps the total summary at 160 characters', () => {
    const summary = argsSummary('tool', { a: 'x'.repeat(200), b: 'y'.repeat(200), c: 'z'.repeat(200), d: 'w'.repeat(200), e: 'v'.repeat(200) })
    expect(summary.length).toBeLessThanOrEqual(161) // 160 + ellipsis
  })

  it('returns just the tool name when input is undefined', () => {
    expect(argsSummary('rg_search', undefined)).toBe('rg_search()')
  })
})
