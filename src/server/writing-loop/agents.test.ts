import { describe, it, expect, vi } from 'vitest'
import { createRoleExecutor, type LlmFn } from './agents.server'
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
  it('engine + real executor run a full taste_only cycle with a fake LLM', async () => {
    const llm: LlmFn = async () => ({ text: criticReport })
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
    const executor = createRoleExecutor({
      llm: async (input) => {
        executorInput.tools = input.tools
        executorInput.messages = input.messages
        return { text: JSON.stringify({ role: 'reader-sim', blind: true, findings: [] }) }
      },
      rolePrompt: async () => 'blind role',
      toolsForRole: () => ({ read_workspace_file: { description: 'must not leak to blind role' } }),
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
})
