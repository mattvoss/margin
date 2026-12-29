// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  assembleAssistMessages,
  assembleContext,
  buildChatHistoryMessages,
  buildGeneratorPrompts,
  buildHarnessChatPrompt,
  buildHarnessEditPrompt,
  buildStaticSystem,
  cacheOptsForSession,
  composeChatMessages,
  composeScenePlannerMessages,
  CONTEXT_FILL_DIRECTIVE,
  normalizeSimpleAssistRequest,
  prefixHash,
  runPlannerPrompt,
  sortUniquePaths,
  type AssistSettings,
  type ChatMessage,
  type ContextPiece,
  type SimpleAssistLogEntry,
} from './assist.server'
import { LLMClient } from './llm.server'

const settings: AssistSettings = {
  history_turns: 5,
  ignored_ref_files: [],
  pinned_ref_files: [],
}

function log(overrides: Partial<SimpleAssistLogEntry> & { instruction: string; output: string }): SimpleAssistLogEntry {
  const { instruction, output, ...rest } = overrides
  return {
    id: 'x',
    timestamp: new Date().toISOString(),
    mode: 'chat',
    session_id: 's1',
    system_prompt: '',
    user_prompt: '',
    instruction,
    output,
    success: true,
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    ...rest,
  }
}

describe('prefix-cache helpers', () => {
  it('sorts and dedupes paths deterministically', () => {
    expect(sortUniquePaths(['b.md', 'a.md', 'b.md', ''])).toEqual(['a.md', 'b.md'])
  })

  it('keeps the static system head stable; preamble flip is the only mover', () => {
    const a = buildStaticSystem('base prompt', settings)
    const b = buildStaticSystem('base prompt', settings)
    expect(a).toBe(b)
    const withPreamble = buildStaticSystem('base prompt', { ...settings, prepend_thinking_preamble: true })
    expect(withPreamble).not.toBe(a)
    expect(prefixHash(a)).toBe(prefixHash(b))
  })

  it('cacheOpts default to cachePrompt:true with estimated nKeep and no slot pin', () => {
    const opts = cacheOptsForSession(settings, 's1', 'static system text here')
    expect(opts.cachePrompt).toBe(true)
    expect(opts.nKeep).toBeGreaterThan(0)
    expect(opts.slotId).toBeUndefined()
  })

  it('pins a stable slot only when explicitly enabled', () => {
    const pinned = { ...settings, llama_pin_slots: true, llama_slot_count: 4 }
    const a = cacheOptsForSession(pinned, 's1', 'sys')
    const b = cacheOptsForSession(pinned, 's1', 'sys')
    expect(a.slotId).toBe(b.slotId)
    expect(a.slotId).toBeGreaterThanOrEqual(0)
    expect(a.slotId).toBeLessThan(4)
  })
})

describe('planner prompt order (stable first)', () => {
  it('orders manifests → history → tagged → outline/anchor → instruction', () => {
    const { system, user } = runPlannerPrompt({
      content: 'para one\n\npara two',
      message: 'do the thing',
      cursorParagraphText: 'para one',
      sessionId: 's1',
      taggedFiles: ['z.md', 'a.md'],
      settings: { ...settings, planner_include_outline: true },
      logs: [],
      manifests: [{ folder: 'chars', path: 'chars/C.md', content: 'hero' }],
      plannerPrompt: 'planner base',
    })
    expect(system).toBe('planner base')
    const iCtx = user.indexOf('AVAILABLE_CONTEXT')
    const iTag = user.indexOf('TAGGED_FILES')
    const iOutline = user.indexOf('DOCUMENT_OUTLINE')
    const iAnchor = user.indexOf('ANCHOR_PARAGRAPH_TEXT')
    const iInstr = user.indexOf('USER_INSTRUCTION')
    expect(iCtx).toBeGreaterThanOrEqual(0)
    expect(iCtx).toBeLessThan(iTag)
    expect(iTag).toBeLessThan(iOutline)
    expect(iOutline).toBeLessThan(iAnchor)
    expect(iAnchor).toBeLessThan(iInstr)
    // tagged sorted regardless of input order
    expect(user.indexOf('a.md')).toBeLessThan(user.indexOf('z.md'))
  })
})

describe('writer prompt layout', () => {
  const files: Record<string, string> = {
    'chars/b.md': 'Bravo',
    'chars/a.md': 'Alpha',
  }
  const readFile = async (p: string) => files[p] ?? null

  it('keeps system frozen and files in their own message', async () => {
    const gen = await buildGeneratorPrompts({
      paragraphBefore: 'before',
      targetParagraph: 'target',
      paragraphAfter: 'after',
      query: 'rewrite it',
      contextNeeded: ['chars/b.md', 'chars/a.md'],
      availableFiles: [
        { path: 'chars/a.md', name: 'a.md' },
        { path: 'chars/b.md', name: 'b.md' },
      ],
      settings,
      writerPrompt: 'writer base',
      readFile,
    })
    expect(gen.system).toBe('writer base')
    expect(gen.user).not.toContain('writer base')
    // files message states each filename with its content, sorted, separated
    expect(gen.files).toContain('--- FILE: chars/a.md ---\nAlpha')
    expect(gen.files).toContain('--- FILE: chars/b.md ---\nBravo')
    expect(gen.files!.indexOf('chars/a.md')).toBeLessThan(gen.files!.indexOf('chars/b.md'))
    // user carries no file content — just anchor + instruction, instruction last
    expect(gen.user).not.toContain('Alpha')
    const iBefore = gen.user.indexOf('PARAGRAPH_BEFORE')
    const iInstr = gen.user.indexOf('INSTRUCTION')
    expect(iBefore).toBeGreaterThanOrEqual(0)
    expect(iBefore).toBeLessThan(iInstr)
    expect(gen.user.endsWith('rewrite it'))
  })

  it('is order-independent under shuffled planner output', async () => {
    const mk = (order: string[]) =>
      buildGeneratorPrompts({
        paragraphBefore: 'before',
        targetParagraph: '',
        paragraphAfter: 'after',
        query: 'q',
        contextNeeded: order,
        availableFiles: [
          { path: 'chars/a.md', name: 'a.md' },
          { path: 'chars/b.md', name: 'b.md' },
        ],
        settings,
        writerPrompt: 'writer base',
        readFile,
      })
    const [x, y] = await Promise.all([mk(['chars/b.md', 'chars/a.md']), mk(['chars/a.md', 'chars/b.md'])])
    expect(x.files).toBe(y.files)
    expect(x.user).toBe(y.user)
    expect(x.system).toBe(y.system)
  })

  it('omits the files message when there is no context', async () => {
    const gen = await buildGeneratorPrompts({
      paragraphBefore: 'before',
      targetParagraph: '',
      paragraphAfter: 'after',
      query: 'q',
      contextNeeded: [],
      availableFiles: [],
      settings,
      writerPrompt: 'writer base',
      readFile,
    })
    expect(gen.files).toBeNull()
  })
})

describe('chat prompt layout', () => {
  it('freezes system; files/history ship as separate messages; volatile goes last', async () => {
    const logs = [
      log({ instruction: 'first q', output: 'first a', timestamp: '2026-01-01T00:00:00.000Z' }),
      log({ instruction: 'second q', output: 'second a', timestamp: '2026-01-02T00:00:00.000Z' }),
    ]
    const built = await composeChatMessages(
      {
        content: 'before para\n\ntarget para\n\nanother para that is not adjacent',
        message: 'summarize',
        mode: 'chat',
        session_id: 's1',
        history: [],
        selected_text: null,
        cursor_paragraph_text: 'target para',
        ref_files: [{ path: 'chars/b.md' }, { path: 'chars/a.md' }],
        available_files: [],
        active_filename: 'ch1.md',
        skip_planner: true,
        harness: 'api',
        endpoint_id: null,
      },
      {
        settings,
        chatPrompt: 'chat base',
        readFile: async (p: string) => `content-of-${p}`,
        message: 'summarize',
        logs,
      },
    )
    expect(built.system).toBe('chat base')
    // full document must NOT leak into system; anchor window goes to user
    expect(built.system).not.toContain('another para')
    expect(built.user).toContain('PARAGRAPH_AFTER')
    expect(built.user).toContain('another para that is not adjacent')
    // history as real pairs, not squashed text
    expect(built.history).toEqual([
      { role: 'user', content: 'first q' },
      { role: 'assistant', content: 'first a' },
      { role: 'user', content: 'second q' },
      { role: 'assistant', content: 'second a' },
    ])
    // files message: filenames stated, sorted, separated from the query
    expect(built.files).toContain('--- FILE: chars/a.md ---\ncontent-of-chars/a.md')
    expect(built.files).toContain('--- FILE: chars/b.md ---\ncontent-of-chars/b.md')
    expect(built.files!.indexOf('chars/a.md')).toBeLessThan(built.files!.indexOf('chars/b.md'))
    expect(built.user).not.toContain('content-of-chars/a.md')
    expect(built.user.endsWith('summarize'))
  })

  it('follows @mentions inside referenced documents', async () => {
    const contents: Record<string, string> = {
      'chapters/c1.md': 'Elara appears here: @elara.md.',
      'characters/elara.md': 'She lives near @locations/river.md.',
      'locations/river.md': 'A river.',
    }
    const built = await composeChatMessages(
      {
        content: '',
        message: 'summarize @chapters/c1.md',
        mode: 'chat',
        session_id: null,
        history: [],
        selected_text: null,
        cursor_paragraph_text: null,
        ref_files: null,
        available_files: [
          { path: 'chapters/c1.md', name: 'c1.md' },
          { path: 'characters/elara.md', name: 'elara.md' },
          { path: 'locations/river.md', name: 'river.md' },
        ],
        active_filename: null,
        skip_planner: true,
        harness: 'api',
        endpoint_id: null,
      },
      {
        settings,
        chatPrompt: 'chat base',
        readFile: async (p: string) => contents[p] ?? null,
        message: 'summarize @chapters/c1.md',
        includeHistory: false,
      },
    )

    expect(built.files).toContain('--- FILE: chapters/c1.md ---')
    expect(built.files).toContain('--- FILE: characters/elara.md ---')
    expect(built.files).toContain('--- FILE: locations/river.md ---')
  })

  it('puts pinned files in the files message with PINNED markers', async () => {
    const built = await composeChatMessages(
      {
        content: '',
        message: 'hi',
        mode: 'chat',
        session_id: null,
        history: [],
        selected_text: null,
        cursor_paragraph_text: null,
        ref_files: null,
        available_files: [{ path: 'styles/c.md', name: 'c.md' }],
        active_filename: null,
        skip_planner: true,
        harness: 'api',
        endpoint_id: null,
      },
      {
        settings: { ...settings, pinned_ref_files: ['styles/c.md'] },
        chatPrompt: 'chat base',
        readFile: async () => 'pinned-content',
        message: 'hi',
        includeHistory: false,
      },
    )
    expect(built.files).toContain('--- FILE (PINNED): styles/c.md ---\npinned-content')
    expect(built.user).toBe('hi')
  })
})

describe('chat history pairs', () => {
  it('skips empty turns and caps by history_turns', () => {
    const logs = [
      log({ instruction: '', output: 'stray', timestamp: '2026-01-01T00:00:00.000Z' }),
      log({ instruction: 'q', output: '', timestamp: '2026-01-02T00:00:00.000Z' }),
    ]
    const msgs = buildChatHistoryMessages('s1', { ...settings, history_turns: 1 }, logs)
    expect(msgs).toEqual([{ role: 'user', content: 'q' }])
  })

  it('can filter to planner-mode turns only', () => {
    const logs = [
      log({ instruction: 'chat q', output: 'chat a', mode: 'chat' }),
      log({ instruction: 'plan q', output: 'plan a', mode: 'planner' }),
    ]
    expect(buildChatHistoryMessages('s1', settings, logs, 'planner')).toEqual([
      { role: 'user', content: 'plan q' },
      { role: 'assistant', content: 'plan a' },
    ])
    expect(buildChatHistoryMessages('s1', settings, logs, 'chat')).toEqual([
      { role: 'user', content: 'chat q' },
      { role: 'assistant', content: 'chat a' },
    ])
    const draftLog = log({
      instruction: 'Draft this scene',
      output: 'The scene begins…',
      mode: 'planner_draft',
    })
    expect(
      buildChatHistoryMessages('s1', settings, [...logs, draftLog], ['planner', 'planner_draft']),
    ).toEqual([
      { role: 'user', content: 'plan q' },
      { role: 'assistant', content: 'plan a' },
      { role: 'user', content: 'Draft this scene' },
      { role: 'assistant', content: 'The scene begins…' },
    ])
  })
})

describe('composeChatMessages ranked history wiring', () => {
  const dragon = [0.95, 0.05]
  const wedding = [0.05, 0.95]

  function embed(map: Record<string, number[]>): (text: string) => Promise<number[]> {
    return async (text: string) => {
      const v = map[text]
      if (!v) throw new Error(`no embedding for ${JSON.stringify(text)}`)
      return v
    }
  }

  const req = {
    content: '',
    message: 'dragon',
    mode: 'chat',
    session_id: 's1',
    history: [],
    selected_text: null,
    cursor_paragraph_text: null,
    ref_files: null,
    available_files: [],
    active_filename: null,
    skip_planner: true,
    harness: 'api',
    endpoint_id: null,
  }

  it('ranks history by relevance when an embedder + threshold are supplied', async () => {
    const logs = [
      log({ instruction: 'plan the wedding', output: 'the cake', timestamp: '2026-01-01T00:00:00.000Z' }),
      log({ instruction: 'fight the dragon', output: 'fire', timestamp: '2026-01-02T00:00:00.000Z' }),
      log({ instruction: 'slay the dragon', output: 'falls', timestamp: '2026-01-03T00:00:00.000Z' }),
    ]
    const built = await composeChatMessages(req, {
      settings,
      chatPrompt: 'chat base',
      readFile: async () => '',
      message: 'dragon',
      logs,
      historyEmbed: embed({
        dragon,
        'plan the wedding\nthe cake': wedding,
        'fight the dragon\nfire': dragon,
        'slay the dragon\nfalls': dragon,
      }),
      historyRankOptions: { threshold: 0.5, enabled: true },
    })
    // Wedding turn is dropped; the two dragon turns survive, oldest-first.
    expect(built.history).toEqual([
      { role: 'user', content: 'fight the dragon' },
      { role: 'assistant', content: 'fire' },
      { role: 'user', content: 'slay the dragon' },
      { role: 'assistant', content: 'falls' },
    ])
  })

  it('uses the plain recency window when no embedder is supplied', async () => {
    const logs = [
      log({ instruction: 'plan the wedding', output: 'cake', timestamp: '2026-01-01T00:00:00.000Z' }),
      log({ instruction: 'fight the dragon', output: 'fire', timestamp: '2026-01-02T00:00:00.000Z' }),
    ]
    const built = await composeChatMessages(req, {
      settings,
      chatPrompt: 'chat base',
      readFile: async () => '',
      message: 'dragon',
      logs,
    })
    expect(built.history).toEqual([
      { role: 'user', content: 'plan the wedding' },
      { role: 'assistant', content: 'cake' },
      { role: 'user', content: 'fight the dragon' },
      { role: 'assistant', content: 'fire' },
    ])
  })
})

describe('scene planner prompt layout', () => {
  const request = (overrides: Record<string, unknown> = {}) => ({
    content: 'Start of the draft.\n\nThe current paragraph.',
    message: 'What happens next?',
    mode: 'planner',
    session_id: 'p1',
    history: [],
    selected_text: null,
    cursor_paragraph_text: 'The current paragraph.',
    ref_files: null,
    draft_plan: null,
    available_files: [],
    active_filename: 'c1.md',
    active_file_path: 'chapters/c1.md',
    skip_planner: true,
    harness: 'none',
    endpoint_id: 'local',
    ...overrides,
  })

  it('freezes system and ships draft, cursor, files, and planner history', async () => {
    const logs = [
      log({
        instruction: 'plan q1',
        output: 'plan a1',
        mode: 'planner',
        session_id: 'p1',
        timestamp: '2026-01-01T00:00:00.000Z',
      }),
      log({
        instruction: 'plan q2',
        output: 'plan a2',
        mode: 'planner',
        session_id: 'p1',
        timestamp: '2026-01-02T00:00:00.000Z',
      }),
      log({
        instruction: 'chat q',
        output: 'chat a',
        mode: 'chat',
        session_id: 'p1',
        timestamp: '2026-01-03T00:00:00.000Z',
      }),
    ]
    const built = await composeScenePlannerMessages(request({
      ref_files: [{ path: 'characters/elara.md' }],
      selected_text: 'The selected scene passage.',
    }), {
      settings,
      plannerPrompt: 'planner base',
      readFile: async (p: string) => `content-of-${p}`,
      logs,
    })

    expect(built.system).toBe('planner base')
    expect(built.system).not.toContain('current paragraph')
    expect(built.user).toContain('ACTIVE_FILE: chapters/c1.md')
    expect(built.user).toContain('SELECTED_TEXT:\nThe selected scene passage.')
    expect(built.user).toContain('CURRENT_DRAFT:\nStart of the draft.')
    expect(built.user).toContain('CURSOR_PARAGRAPH:\nThe current paragraph.')
    expect(built.user.endsWith('USER_MESSAGE:\nWhat happens next?')).toBe(true)
    expect(built.files).toContain(
      '--- ACTIVE FILE: chapters/c1.md ---\nStart of the draft.\n\nThe current paragraph.',
    )
    expect(built.files).toContain('--- FILE: characters/elara.md ---\ncontent-of-characters/elara.md')
    expect(built.history).toEqual([
      { role: 'user', content: 'plan q1' },
      { role: 'assistant', content: 'plan a1' },
      { role: 'user', content: 'plan q2' },
      { role: 'assistant', content: 'plan a2' },
    ])
  })

  it('keeps only the draft tail when the document exceeds the window', async () => {
    const content = `STARTMARK${'a'.repeat(2000)}ENDMARK`
    const built = await composeScenePlannerMessages(request({ content }), {
      settings,
      plannerPrompt: 'planner base',
      readFile: async () => null,
      includeHistory: false,
      draftTailChars: 1000,
    })

    expect(built.user).toContain('CURRENT_DRAFT (tail)')
    expect(built.user).toContain('ENDMARK')
    expect(built.user).not.toContain('STARTMARK')
  })

  it('passes an explicitly approved scene plan as a separate prompt section', async () => {
    const built = await composeScenePlannerMessages(
      request({
        mode: 'planner_draft',
        message: 'Draft this scene from my approved plan.',
        draft_plan: 'SCENE GOAL:\nExpose the hidden letter.\n\nBEATS:\n1. She finds it.',
      }),
      {
        settings,
        plannerPrompt: 'drafting instructions',
        readFile: async () => null,
        includeHistory: false,
      },
    )

    expect(built.system).toBe('drafting instructions')
    expect(built.user).toContain(
      'APPROVED_SCENE_PLAN:\nSCENE GOAL:\nExpose the hidden letter.\n\nBEATS:\n1. She finds it.',
    )
    expect(built.user.endsWith('USER_MESSAGE:\nDraft this scene from my approved plan.')).toBe(true)
  })

  it('includes explicitly referenced local research once alongside the approved plan', async () => {
    const built = await composeScenePlannerMessages(
      request({
        ref_files: [{ path: 'research/railway.md' }],
        draft_plan: 'SCENE GOAL:\nUse the signal failure as the turning point.',
        message: 'Revise the plan using the local railway research.',
        available_files: [
          { name: 'railway.md', path: 'research/railway.md' },
        ],
      }),
      {
        settings,
        plannerPrompt: 'planner instructions',
        readFile: async (path: string) => `research-content:${path}`,
        includeHistory: false,
      },
    )

    expect(built.files).toContain('--- ACTIVE FILE: chapters/c1.md ---\nStart of the draft.\n\nThe current paragraph.')
    expect(built.files).toContain('--- FILE: research/railway.md ---\nresearch-content:research/railway.md')
    expect(built.user).toContain('APPROVED_SCENE_PLAN:\nSCENE GOAL:\nUse the signal failure as the turning point.')
    expect(built.files?.match(/research-content:research\/railway\.md/g)).toHaveLength(1)
  })
})

describe('simple assist request normalization', () => {
  it('defaults endpoint_id to null', () => {
    const req = normalizeSimpleAssistRequest({ content: '', message: 'hi' })
    expect(req.endpoint_id).toBeNull()
    expect(req.active_file_path).toBeNull()
    expect(req.mode).toBe('chat')
    expect(req.harness).toBe('api')
  })

  it('keeps a per-request endpoint override and planner mode', () => {
    const req = normalizeSimpleAssistRequest({ message: 'hi', mode: 'planner', endpoint_id: 'local' })
    expect(req.mode).toBe('planner')
    expect(req.endpoint_id).toBe('local')
  })
})

describe('harness edit prompt', () => {
  it('sorts tagged files and joins system + user with a fixed delimiter', () => {
    const built = buildHarnessEditPrompt({
      activePath: 'chapters/c1.md',
      taggedFiles: ['z.md', 'a.md'],
      instruction: 'fix it',
      indexLine: 'idx',
      systemPrompt: 'harness base',
    })
    expect(built.system).toBe('harness base')
    expect(built.user.indexOf('a.md')).toBeLessThan(built.user.indexOf('z.md'))
    expect(built.harnessPrompt).toBe(`${built.system}\n\n${built.user}`)
    expect(built.user.endsWith('idx'))
  })

  it('places the character block before the instruction', () => {
    const built = buildHarnessEditPrompt({
      instruction: 'write the next scene',
      characterMessage: '```CHARACTERS:```\n{"characters":[]}',
      systemPrompt: 'harness base',
    })
    expect(built.user.indexOf('```CHARACTERS:```')).toBeLessThan(
      built.user.indexOf('INSTRUCTION:'),
    )
    expect(built.harnessPrompt).toContain('```CHARACTERS:```')
  })
})

describe('harness prompt frozen head (ADR-002 Slice 5)', () => {
  const characters = '```CHARACTERS:```\n{"characters":["Mara"]}'
  const count = (haystack: string, needle: string) => haystack.split(needle).length - 1

  it('keeps the harness edit head frozen and the character piece exactly once', () => {
    const built = buildHarnessEditPrompt({
      activePath: 'chapters/c1.md',
      taggedFiles: ['z.md', 'a.md'],
      instruction: 'make it tense',
      characterMessage: characters,
      systemPrompt: 'harness base',
    })
    // Frozen head: the harness prompt file, independent of any volatile content.
    expect(built.system).toBe('harness base')
    expect(built.harnessPrompt.startsWith('harness base\n\n')).toBe(true)
    // No duplication of the character piece (Defect 1).
    expect(count(built.harnessPrompt, characters)).toBe(1)
    // Fixed user order: sorted tagged files, characters before instruction.
    expect(built.harnessPrompt.indexOf('a.md')).toBeLessThan(built.harnessPrompt.indexOf('z.md'))
    expect(built.harnessPrompt.indexOf('```CHARACTERS:```')).toBeLessThan(built.harnessPrompt.indexOf('INSTRUCTION:'))
  })

  it('keeps the harness chat head frozen and the character piece exactly once', () => {
    const built = buildHarnessChatPrompt({
      system: 'chat system',
      userMessage: 'referenced files\n\nhello',
      characterMessage: characters,
      indexLine: 'idx',
    })
    expect(built.system).toBe('chat system')
    expect(built.harnessPrompt.startsWith('chat system\n\n')).toBe(true)
    expect(count(built.harnessPrompt, characters)).toBe(1)
    // Character block stays separate from, and before, the user message block.
    expect(built.harnessPrompt.indexOf('```CHARACTERS:```')).toBeLessThan(built.harnessPrompt.indexOf('--- USER MESSAGE ---'))
  })
})

describe('assist message assembly', () => {
  it('sends character context as a separate user role after files and before the instruction', () => {
    const built = assembleAssistMessages(
      'system',
      [{ role: 'user', content: 'prior turn' }, { role: 'assistant', content: 'reply' }],
      'referenced files',
      'write a scene',
      '```CHARACTERS:```\n{"characters":[]}',
    )

    expect(built.messages).toEqual([
      { role: 'system', content: 'system' },
      { role: 'user', content: 'prior turn' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: 'referenced files' },
      { role: 'user', content: '```CHARACTERS:```\n{"characters":[]}' },
      { role: 'user', content: 'write a scene' },
    ])
    expect(built.fullUser).toBe(
      'referenced files\n\n```CHARACTERS:```\n{"characters":[]}\n\nwrite a scene',
    )
  })

  it('keeps the character block separate in the harness chat prompt', () => {
    const built = buildHarnessChatPrompt({
      system: 'chat system',
      userMessage: 'hello',
      characterMessage: '```CHARACTERS:```\n{"characters":[]}',
    })
    expect(built.user).toBe('```CHARACTERS:```\n{"characters":[]}\n\nhello')
    expect(built.harnessPrompt).toContain('```CHARACTERS:```')
    expect(built.harnessPrompt.indexOf('```CHARACTERS:```')).toBeLessThan(
      built.harnessPrompt.indexOf('--- USER MESSAGE ---'),
    )
  })
})

describe('llm payload cache passthrough', () => {
  it('sends cache_prompt/n_keep/id_slot only when set', () => {
    const client = new LLMClient({ model: 'm', baseUrl: 'http://localhost:8080' })
    const plain = client.buildPayload('s', 'u', {})
    expect(plain).not.toHaveProperty('cache_prompt')
    expect(plain).not.toHaveProperty('n_keep')
    expect(plain).not.toHaveProperty('id_slot')
    const cached = client.buildPayload('s', 'u', { cachePrompt: true, nKeep: 42, slotId: 2 })
    expect(cached.cache_prompt).toBe(true)
    expect(cached.n_keep).toBe(42)
    expect(cached.id_slot).toBe(2)
  })
})

describe('assembleContext (unified ordered context, ADR-002)', () => {
  const pieces: ContextPiece[] = [
    { tag: 'prompt', role: 'system', content: 'PROMPT FILE' },
    { tag: 'files', role: 'user', content: 'REFERENCED_FILES:\n\na.md' },
    { tag: 'characters', role: 'user', content: '```CHARACTERS:```\n{"characters":[]}' },
    { tag: 'rag', role: 'user', content: 'RECALLED EVIDENCE' },
    { tag: 'document', role: 'user', content: 'ANCHOR WINDOW + USER_MESSAGE' },
    { tag: 'instruction', role: 'user', content: CONTEXT_FILL_DIRECTIVE },
  ]
  const history: ChatMessage[] = [
    { role: 'user', content: 'prior q' },
    { role: 'assistant', content: 'prior a' },
  ]

  it('emits the prompt piece as the frozen system head, history as the prefix, then each volatile piece once in canonical order', () => {
    const built = assembleContext(pieces, history)
    expect(built.messages).toEqual([
      { role: 'system', content: 'PROMPT FILE' },
      { role: 'user', content: 'prior q' },
      { role: 'assistant', content: 'prior a' },
      { role: 'user', content: 'REFERENCED_FILES:\n\na.md' },
      { role: 'user', content: '```CHARACTERS:```\n{"characters":[]}' },
      { role: 'user', content: 'ANCHOR WINDOW + USER_MESSAGE' },
      { role: 'user', content: 'RECALLED EVIDENCE' },
      { role: 'user', content: CONTEXT_FILL_DIRECTIVE },
    ])
  })

  it('exposes the frozen head via `system` and joins only the user pieces in `fullUser`', () => {
    const built = assembleContext(pieces, history)
    expect(built.system).toBe('PROMPT FILE')
    expect(built.fullUser).toBe(
      [
        'REFERENCED_FILES:\n\na.md',
        '```CHARACTERS:```\n{"characters":[]}',
        'ANCHOR WINDOW + USER_MESSAGE',
        'RECALLED EVIDENCE',
        CONTEXT_FILL_DIRECTIVE,
      ].join('\n\n'),
    )
  })

  it('orders pieces canonically even when passed out of order', () => {
    const shuffled: ContextPiece[] = [
      { tag: 'document', role: 'user', content: 'DOC' },
      { tag: 'prompt', role: 'system', content: 'PROMPT' },
      { tag: 'instruction', role: 'user', content: 'INSTR' },
      { tag: 'files', role: 'user', content: 'FILES' },
    ]
    const built = assembleContext(shuffled)
    expect(built.messages.map((m) => m.content)).toEqual(['PROMPT', 'FILES', 'DOC', 'INSTR'])
  })

  it('drops empty/whitespace pieces so nothing blank ships', () => {
    const withEmpty: ContextPiece[] = [
      { tag: 'prompt', role: 'system', content: 'PROMPT' },
      { tag: 'files', role: 'user', content: '' },
      { tag: 'rag', role: 'user', content: '   ' },
      { tag: 'characters', role: 'user', content: 'CAST' },
    ]
    const built = assembleContext(withEmpty)
    expect(built.messages.map((m) => m.content)).toEqual(['PROMPT', 'CAST'])
  })

  it('later piece of the same tag wins (each tag appears exactly once)', () => {
    const dup: ContextPiece[] = [
      { tag: 'prompt', role: 'system', content: 'PROMPT' },
      { tag: 'rag', role: 'user', content: 'FIRST RAG' },
      { tag: 'rag', role: 'user', content: 'SECOND RAG' },
    ]
    const built = assembleContext(dup)
    const ragMessages = built.messages.filter((m) => m.content.includes('RAG'))
    expect(ragMessages).toEqual([{ role: 'user', content: 'SECOND RAG' }])
  })

  it('matches the edit-planner ordering (system, cast, document) the old assembleAssistMessages produced', () => {
    // assembleAssistMessages(system, [], null, planner.user, characterMessage)
    // yielded: system, characterMessage, planner.user.
    const built = assembleContext([
      { tag: 'prompt', role: 'system', content: 'PLANNER_SYS' },
      { tag: 'characters', role: 'user', content: 'CAST' },
      { tag: 'document', role: 'user', content: 'PLANNER_USER' },
    ])
    expect(built.messages.map((m) => m.content)).toEqual(['PLANNER_SYS', 'CAST', 'PLANNER_USER'])
    expect(built.system).toBe('PLANNER_SYS')
    expect(built.fullUser).toBe('CAST\n\nPLANNER_USER')
  })

  it('matches the edit-writer ordering (system, files, cast, document)', () => {
    // assembleAssistMessages(system, [], gen.files, gen.user, characterMessage)
    // yielded: system, files, characterMessage, gen.user.
    const built = assembleContext([
      { tag: 'prompt', role: 'system', content: 'WRITER_SYS' },
      { tag: 'files', role: 'user', content: 'FILES' },
      { tag: 'characters', role: 'user', content: 'CAST' },
      { tag: 'document', role: 'user', content: 'WRITER_USER' },
    ])
    expect(built.messages.map((m) => m.content)).toEqual(['WRITER_SYS', 'FILES', 'CAST', 'WRITER_USER'])
    expect(built.fullUser).toBe('FILES\n\nCAST\n\nWRITER_USER')
  })
})
