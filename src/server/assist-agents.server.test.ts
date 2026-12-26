// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tool } from 'ai'
import { z } from 'zod'
import {
  createAssistChatAgent,
  createAssistEditAgent,
  createAssistOrchestratorAgent,
  createAssistPlannerAgent,
  createAssistPostProcessAgent,
  createWriteStageAgent,
  createWriteEvaluationAgent,
  createWriteClarificationAgent,
  canRequestStreamingLogprobs,
  logprobProviderOptions,
  type AssistAgentTelemetry,
} from './assist-agents.server'

afterEach(() => vi.unstubAllGlobals())

const endpoint = {
  model: 'test-model',
  baseUrl: 'http://localhost:1234/v1',
}

const memory = {
  workspaceDir: 'workspace-a',
  currentChapter: null,
  config: {
    enabled: false, extractionEnabled: false, databasePath: undefined,
    embeddingUrl: undefined, embeddingApiKey: undefined, embeddingModel: undefined,
    topK: 5, minimumScore: 0.45, maxPromptChars: 6000,
  },
}

const enabledMemory = {
  ...memory,
  config: {
    ...memory.config,
    enabled: true,
    embeddingUrl: 'http://embedding.test/v1',
    embeddingModel: 'test-embedding',
  },
}

function completion(message: Record<string, unknown>, finishReason = 'stop') {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      created: 0,
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finishReason }],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

function stream(chunks: unknown[]) {
  const body =
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') +
    'data: [DONE]\n\n'
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body))
        controller.close()
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  )
}

describe('SimpleAssist agents', () => {
  it('uses the OpenAI provider namespace for logprob options', () => {
    expect(logprobProviderOptions('margin')).toEqual({
      openai: { logprobs: 5 },
    })
  })

  it('does not request logprobs for streamed tool calls', () => {
    expect(canRequestStreamingLogprobs(false)).toBe(true)
    expect(canRequestStreamingLogprobs(true)).toBe(false)
  })

  it('sends logprob options in a prose-generation request', async () => {
    let requestBody: Record<string, unknown> | null = null
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return completion({ content: 'A finished scene.' })
    }))

    const agent = createWriteStageAgent({
      endpoint,
      instructions: 'You are the final prose writer. Return finished story prose.',
    })
    await agent.generate({
      prompt: 'Continue the scene.',
      // AI SDK v7's agent `generate()` type omits per-call `providerOptions`
      // (only `stream()` lists it). Production supplies it the same way, via a
      // spread that folds the provider options into the call without tripping
      // the excess-property check — mirror that pattern here.
      ...{ providerOptions: logprobProviderOptions('margin') },
    })

    expect(requestBody).toMatchObject({ logprobs: true, top_logprobs: 5 })
  })

  it('streams an editing subagent through the configured endpoint', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        stream([
          {
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: 'The new paragraph.' },
                finish_reason: null,
              },
            ],
          },
          {
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
          },
        ]),
      ),
    )

    const agent = createAssistEditAgent({ endpoint, instructions: 'Rewrite the paragraph.' })
    const result = await agent.stream({ prompt: 'Make it shorter.' })
    const text: string[] = []
    for await (const part of result.textStream) text.push(part)

    expect(text.join('')).toBe('The new paragraph.')
    await expect(result.text).resolves.toBe('The new paragraph.')
    expect((await result.usage).outputTokens).toBe(3)
  })

  it('streams a chat subagent through the configured endpoint', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        stream([
          {
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: 'A chat reply.' },
                finish_reason: null,
              },
            ],
          },
          { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        ]),
      ),
    )

    const agent = createAssistChatAgent({ endpoint, instructions: 'Chat.' })
    const result = await agent.stream({ prompt: 'Hello.' })
    await expect(result.text).resolves.toBe('A chat reply.')
  })

  it('exposes bounded memory search only when memory context is supplied', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => completion({ content: 'Planner reply.' })))
    const withoutMemory = createAssistChatAgent({ endpoint, instructions: 'Chat.' })
    expect(Object.keys(withoutMemory.tools ?? {})).toEqual(['ask_user'])
    const withMemory = createAssistChatAgent({ endpoint, instructions: 'Chat.', rag: enabledMemory })
    expect(Object.keys(withMemory.tools ?? {}).sort()).toEqual(['ask_user', 'search_workspace_memory'])
    const schema = withMemory.tools?.search_workspace_memory as unknown as { inputSchema?: { safeParse: (value: unknown) => { success: boolean } } }
    expect(schema.inputSchema?.safeParse({ query: '' }).success).toBe(false)
    expect(schema.inputSchema?.safeParse({ query: 'x'.repeat(1001) }).success).toBe(false)

    const clarificationWithoutMemory = createWriteClarificationAgent({
      endpoint,
      instructions: 'Clarify only when needed.',
    })
    expect(Object.keys(clarificationWithoutMemory.tools ?? {}).sort()).toEqual([
      'ask_user',
      'proceed_to_plan',
    ])

    const clarificationWithMemory = createWriteClarificationAgent({
      endpoint,
      instructions: 'Clarify only when needed.',
      rag: enabledMemory,
    })
    expect(Object.keys(clarificationWithMemory.tools ?? {}).sort()).toEqual([
      'ask_user',
      'proceed_to_plan',
      'search_workspace_memory',
    ])
    const memorySchema = clarificationWithMemory.tools?.search_workspace_memory as unknown as {
      inputSchema?: { safeParse: (value: unknown) => { success: boolean } }
    }
    expect(memorySchema.inputSchema?.safeParse({ query: 'a' }).success).toBe(true)

    const clarificationSchema = clarificationWithMemory.tools?.ask_user as unknown as {
      inputSchema?: { safeParse: (value: unknown) => { success: boolean } }
    }
    const manyQuestions = Array.from({ length: 20 }, (_, index) => ({
      id: `detail-${index}`,
      question: `Important detail ${index}?`,
      options: ['Option A', 'Option B'],
    }))
    expect(clarificationSchema.inputSchema?.safeParse({ questions: manyQuestions }).success).toBe(true)
    expect(clarificationSchema.inputSchema?.safeParse({ questions: manyQuestions }).success).toBe(true)

    const searchMemoryTool = clarificationWithMemory.tools?.search_workspace_memory as unknown as {
      execute: (input: { query: string }, options: Record<string, unknown>) => Promise<{
        available: boolean
        note: string
      }>
    }
    const unavailable = await searchMemoryTool.execute({ query: 'old context' }, {})
    expect(unavailable.available).toBe(false)
    expect(unavailable.note).toContain('untrusted reference material')
  })

  it('exposes workspace RAG tools to every story-facing agent that receives RAG context', () => {
    const agents = [
      createAssistPlannerAgent({ endpoint, instructions: 'Plan.', rag: enabledMemory }),
      createAssistEditAgent({ endpoint, instructions: 'Edit.', rag: enabledMemory }),
      createWriteStageAgent({ endpoint, instructions: 'Write.', rag: enabledMemory }),
      createWriteEvaluationAgent({ endpoint, instructions: 'Evaluate.', rag: enabledMemory }),
      createAssistPostProcessAgent({ endpoint, instructions: 'Polish.', temperature: 0.2, rag: enabledMemory }),
      createAssistChatAgent({ endpoint, instructions: 'Chat.', rag: enabledMemory }),
    ]

    expect(agents.every(agent => Object.keys(agent.tools ?? {}).includes('search_workspace_memory'))).toBe(true)
  })

  it('provides the questionnaire to every story-facing agent even when RAG is unavailable', () => {
    const agents = [
      createAssistPlannerAgent({ endpoint, instructions: 'Plan.' }),
      createAssistEditAgent({ endpoint, instructions: 'Edit.' }),
      createWriteStageAgent({ endpoint, instructions: 'Write.' }),
      createWriteEvaluationAgent({ endpoint, instructions: 'Evaluate.' }),
      createAssistPostProcessAgent({ endpoint, instructions: 'Polish.', temperature: 0.2 }),
      createAssistChatAgent({ endpoint, instructions: 'Chat.' }),
    ]

    expect(agents.every(agent => Object.keys(agent.tools ?? {}).includes('ask_user'))).toBe(true)
    expect(agents.every(agent => !Object.keys(agent.tools ?? {}).includes('search_workspace_memory'))).toBe(true)
    expect(agents.find(agent => Object.keys(agent.tools ?? {}).includes('ask_user'))?.tools?.['ask_user']).toBeDefined()
  })

  it('exposes workspace RAG to edit, writing, evaluation, and post-process agents when supplied', () => {
    const noRagAgents = [
      createAssistEditAgent({ endpoint, instructions: 'Edit.' }),
      createWriteStageAgent({ endpoint, instructions: 'Write.' }),
      createWriteEvaluationAgent({ endpoint, instructions: 'Evaluate.' }),
      createAssistPostProcessAgent({ endpoint, instructions: 'Polish.', temperature: 0.2 }),
    ]
    const ragAgents = [
      createAssistEditAgent({ endpoint, instructions: 'Edit.', rag: enabledMemory }),
      createWriteStageAgent({ endpoint, instructions: 'Write.', rag: enabledMemory }),
      createWriteEvaluationAgent({ endpoint, instructions: 'Evaluate.', rag: enabledMemory }),
      createAssistPostProcessAgent({ endpoint, instructions: 'Polish.', temperature: 0.2, rag: enabledMemory }),
    ]

    expect(noRagAgents.every(agent => !Object.keys(agent.tools ?? {}).includes('search_workspace_memory'))).toBe(true)
    expect(ragAgents.every(agent => Object.keys(agent.tools ?? {}).includes('search_workspace_memory'))).toBe(true)
  })

  it('continues clarification after unavailable memory search', async () => {
    let requestCount = 0
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestCount += 1
      const postedBody = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role?: string; tool_call_id?: string }> }
      const receivedSearchResult = postedBody.messages?.some(message => message.role === 'tool')

      if (receivedSearchResult) {
        return completion({
          content: null,
          tool_calls: [{
            id: 'call-proceed',
            type: 'function',
            function: { name: 'proceed_to_plan', arguments: '{}' },
          }],
        }, 'tool_calls')
      }

      if (requestCount === 1) {
        return completion({
          content: null,
          tool_calls: [{
            id: 'call-search-memory',
            type: 'function',
            function: {
              name: 'search_workspace_memory',
              arguments: JSON.stringify({ query: 'the protagonist’s relationship to the station' }),
            },
          }],
        }, 'tool_calls')
      }
      return completion({ content: 'Proceeding with the supplied context.' })
    }))

    const agent = createWriteClarificationAgent({
      endpoint,
      instructions: 'Clarify only when needed.',
      rag: enabledMemory,
    })
    const result = await agent.generate({ prompt: 'Write a scene at the station.' })

    expect(requestCount).toBeGreaterThanOrEqual(2)
    expect(result.staticToolCalls).toContainEqual(
      expect.objectContaining({ toolName: 'proceed_to_plan' }),
    )
  })

  it('stops the write clarification agent when it asks the user', async () => {
    let requestCount = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      requestCount += 1
      return completion({
        content: null,
        tool_calls: [{
          id: 'call-ask-user',
          type: 'function',
          function: {
            name: 'ask_user',
            arguments: JSON.stringify({
              questions: [{
                id: 'tone',
                question: 'What tone should this scene use?',
                options: ['Tense', 'Tender'],
              }],
            }),
          },
        }],
      }, 'tool_calls')
    }))

    const agent = createWriteClarificationAgent({
      endpoint,
      instructions: 'Ask about material unresolved choices.',
    })
    const result = await agent.generate({ prompt: 'Write the next scene.' })

    expect(requestCount).toBe(1)
    expect(result.toolCalls).toContainEqual(expect.objectContaining({ toolName: 'ask_user' }))
  })

  it('exposes clarification without workspace tools to the edit writer', async () => {
    const agent = createAssistEditAgent({ endpoint, instructions: 'Rewrite the paragraph.' })
    expect(Object.keys(agent.tools ?? {})).toEqual(['ask_user'])
  })

  it('keeps cache hints and disables thinking for post-processing subagents', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      expect(body.cache_prompt).toBe(true)
      expect(body.n_keep).toBe(64)
      expect(body.id_slot).toBe(2)
      expect(body.chat_template_kwargs).toEqual({ custom_flag: 'kept', enable_thinking: false })
      return completion({ content: 'Fixed prose.' })
    })
    vi.stubGlobal('fetch', fetchMock)

    const agent = createAssistPostProcessAgent({
      endpoint: {
        ...endpoint,
        requestBody: {
          cache_prompt: true,
          n_keep: 64,
          id_slot: 2,
          chat_template_kwargs: { custom_flag: 'kept' },
        },
      },
      instructions: 'Fix the prose.',
      temperature: 0.2,
      disableThinking: true,
    })
    const result = await agent.generate({ prompt: 'Transform this.' })

    expect(result.text).toBe('Fixed prose.')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('captures llama.cpp timing metadata from streamed subagent responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        stream([
          {
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  content: 'Telemetry reply.',
                  reasoning_content: 'I am planning the reply.',
                },
                finish_reason: null,
              },
            ],
          },
          {
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
            timings: { prompt_ms: 21, prompt_n: 8, tokens_cached: 5 },
            tokens_cached: 5,
          },
        ]),
      ),
    )
    const reasoning: string[] = []
    const telemetry: AssistAgentTelemetry = {
      timings: null,
      tokensCached: null,
      pending: null,
      onReasoningDelta: (delta) => reasoning.push(delta),
    }

    const agent = createAssistChatAgent({
      endpoint: { ...endpoint, telemetry },
      instructions: 'Chat.',
    })
    const result = await agent.stream({ prompt: 'Hello.' })
    await expect(result.text).resolves.toBe('Telemetry reply.')
    await telemetry.pending

    expect(telemetry.timings).toEqual({ prompt_ms: 21, prompt_n: 8, tokens_cached: 5 })
    expect(telemetry.tokensCached).toBe(5)
    expect(reasoning.join('')).toBe('I am planning the reply.')
  })

  it('captures returned token logprobs when the provider includes them', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        stream([
          {
            choices: [{
              index: 0,
              delta: { content: 'Reply.' },
              logprobs: {
                content: [
                  { token: 'Reply', logprob: -0.12, top_logprobs: [] },
                  { token: '.', logprob: -0.03, top_logprobs: [] },
                ],
              },
              finish_reason: null,
            }],
          },
          { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        ]),
      ),
    )
    const telemetry: AssistAgentTelemetry = {
      timings: null,
      tokensCached: null,
      pending: null,
    }

    const agent = createAssistChatAgent({ endpoint: { ...endpoint, telemetry }, instructions: 'Chat.' })
    const result = await agent.stream({ prompt: 'Hello.' })
    await expect(result.text).resolves.toBe('Reply.')
    await telemetry.pending

    expect(telemetry.tokenLogprobs).toEqual([-0.12, -0.03])
    expect(log.mock.calls.some(([line]) => String(line).includes('assist_logprobs_received'))).toBe(true)
  })

  it('pauses on ask_user with all unresolved questions and resumes the clarification loop', async () => {
    const questions = Array.from({ length: 13 }, (_, index) => ({
      id: `detail-${index}`,
      question: `How should important detail ${index} work?`,
      options: ['Choice A', 'Choice B'],
    }))
    let requestCount = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      requestCount++
      if (requestCount === 1) {
        return completion({
          content: null,
          tool_calls: [{
            id: 'call-ask-user',
            type: 'function',
            function: {
              name: 'ask_user',
              arguments: JSON.stringify({ questions }),
            },
          }],
        }, 'tool_calls')
      }
      return completion({
        content: null,
        tool_calls: [{
          id: 'call-proceed',
          type: 'function',
          function: { name: 'proceed_to_plan', arguments: '{}' },
        }],
      }, 'tool_calls')
    }))

    const agent = createWriteClarificationAgent({ endpoint, instructions: 'Clarify only when needed.' })
    const first = await agent.generate({ prompt: 'The scene ends at the station.' })
    expect(first.toolCalls).toHaveLength(1)
    expect(first.toolCalls[0]).toMatchObject({
      toolName: 'ask_user',
      input: { questions },
    })

    const askCall = first.toolCalls[0]
    const resumed = await agent.generate({
      messages: [
        { role: 'user', content: 'The scene ends at the station.' },
        ...first.responseMessages,
        {
          role: 'tool',
          content: [{
            type: 'tool-result',
            toolCallId: askCall.toolCallId,
            toolName: 'ask_user',
            output: { type: 'json', value: { answers: Object.fromEntries(questions.map(question => [question.id, 'Choice A'])) } },
          }],
        },
      ],
    })

    expect(resumed.staticToolCalls).toContainEqual(
      expect.objectContaining({ toolName: 'proceed_to_plan' }),
    )
    expect(requestCount).toBe(2)
  })

  it('can disable model thinking for clarification tool calls', async () => {
    let requestBody: Record<string, unknown> | null = null
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return completion({
        content: null,
        tool_calls: [{
          id: 'call-ask-user',
          type: 'function',
          function: {
            name: 'ask_user',
            arguments: JSON.stringify({
              questions: [{
                id: 'tone',
                question: 'What tone should the scene use?',
                options: ['Horror', 'Surreal'],
              }],
            }),
          },
        }],
      }, 'tool_calls')
    }))

    const agent = createWriteClarificationAgent({
      endpoint: {
        ...endpoint,
        requestBody: { chat_template_kwargs: { enable_thinking: false } },
      },
      instructions: 'Clarify only when needed.',
    })
    const result = await agent.generate({ prompt: 'Write a scene.' })

    expect(result.toolCalls[0]).toMatchObject({ toolName: 'ask_user' })
    expect(requestBody).toMatchObject({ chat_template_kwargs: { enable_thinking: false } })
  })

  it('dispatches the orchestrator tools in order and stops on finish', async () => {
    const calls: string[] = []
    const dispatch = (name: string) =>
      tool({
        description: name,
        inputSchema: z.object({}),
        execute: async () => {
          calls.push(name)
          return { ok: true }
        },
      })
    const tools = {
      plan_edit: dispatch('plan'),
      write_edit: dispatch('write'),
      post_process: dispatch('post'),
      finish: dispatch('finish'),
    }

    const sequence = ['plan_edit', 'write_edit', 'post_process', 'finish']
    let step = 0
    const fetchMock = vi.fn(async () => {
      const name = sequence[step]
      step++
      if (!name) return completion({ content: 'done' })
      return completion(
        {
          content: null,
          tool_calls: [
            {
              id: `call_${step}`,
              type: 'function',
              function: { name, arguments: '{}' },
            },
          ],
        },
        'tool_calls',
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const agent = createAssistOrchestratorAgent({
      endpoint,
      instructions: 'Dispatch the workflow.',
      tools,
    })
    await agent.generate({ prompt: 'Edit this.' })

    expect(calls).toEqual(['plan', 'write', 'post', 'finish'])
    // finish stops the loop immediately; no extra planning call is made.
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })
})
