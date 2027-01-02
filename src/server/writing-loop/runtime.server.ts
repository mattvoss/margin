/** Request-aware construction of Writing Loop services and the AI SDK model. */
import { generateText, isStepCount } from 'ai'
import type { ModelMessage, ToolSet } from 'ai'
import { resolveSimpleAssistClientConfig } from '../assist.server'
import { createAssistAgentModel } from '../assist-agents.server'
import { requestSettings, requestWorkspaceDir } from '../storage.server'
import type { LlmFn } from './agents.server'
import { argsSummary } from './agents.server'
import { LoopService } from './service.server'

const services = new Map<string, LoopService>()

export async function createEndpointLlm(settings: Awaited<ReturnType<typeof requestSettings>>): Promise<LlmFn> {
  const base = resolveSimpleAssistClientConfig(settings)
  const endpointId = settings.active_endpoint ?? 'active'
  const endpoint = (settings.endpoints ?? {})[endpointId]
  return async ({ system, messages, tools, signal, model, onEvent }) => {
    const overrideEndpointId = model?.startsWith('endpoint:') ? model.slice('endpoint:'.length) : null
    const overrideEndpoint = overrideEndpointId ? (settings.endpoints ?? {})[overrideEndpointId] : undefined
    if (overrideEndpointId && !overrideEndpoint) throw new Error(`Writing loop endpoint "${overrideEndpointId}" is not configured.`)
    if (model?.startsWith('harness:')) throw new Error('Writing loops require an AI SDK model endpoint; CLI harnesses are not supported.')
    if (!overrideEndpoint && (!base.model || !base.baseUrl)) throw new Error('Configure an active endpoint before starting a writing loop.')
    const selectedEndpoint = overrideEndpoint ?? endpoint
    let selectedModel = base.model!
    if (overrideEndpoint) {
      selectedModel = overrideEndpoint.model || base.model!
    } else if (model && model !== 'default' && !model.startsWith('harness:')) {
      selectedModel = model
    }
    const configured = createAssistAgentModel({
      model: selectedModel,
      baseUrl: selectedEndpoint?.url ?? selectedEndpoint?.base_url ?? base.baseUrl!,
      apiKey: selectedEndpoint?.api_key ?? base.apiKey ?? undefined,
      providerName: selectedEndpoint?.provider_name ?? base.providerName,
    })
    const result = await generateText({
      model: configured,
      system,
      messages: messages.filter((message) => message.role !== 'system') as ModelMessage[],
      tools: tools as ToolSet,
      stopWhen: [isStepCount(8)],
      abortSignal: signal,
      temperature: 0.4,
      onToolExecutionStart(event) {
        const callId = event.callId
        const toolName = event.toolCall.toolName
        const args = event.toolCall.input as Record<string, unknown> | undefined
        onEvent?.({ callId, toolName, status: 'running', argsSummary: argsSummary(toolName, args ?? {}) })
      },
      onToolExecutionEnd(event) {
        const callId = event.callId
        const toolName = event.toolCall.toolName
        const args = event.toolCall.input as Record<string, unknown> | undefined
        const toolOutput = event.toolOutput as { type: string; error?: unknown; input?: unknown }
        if (toolOutput.type === 'tool-error') {
          onEvent?.({ callId, toolName, status: 'error', error: toolOutput.error ? String(toolOutput.error) : 'tool error', argsSummary: argsSummary(toolName, args ?? {}) })
        } else {
          onEvent?.({ callId, toolName, status: 'done', argsSummary: argsSummary(toolName, args ?? {}) })
        }
      },
    })
    return { text: result.text, toolCalls: result.toolCalls.map((call) => ({ toolName: call.toolName, input: call.input as Record<string, unknown> })) }
  }
}

export async function loopServiceForRequest(request: Request, body?: Record<string, unknown>): Promise<LoopService> {
  const settings = await requestSettings(request, body)
  const workspaceDir = await requestWorkspaceDir(request, body)
  const runtimeEndpoints = settings.endpoints && typeof settings.endpoints === 'object'
    ? Object.fromEntries(Object.entries(settings.endpoints).map(([key, value]) => [key, value && typeof value === 'object' ? { ...value } : value]))
    : {}
  const loopAgentRefs = settings.agents && typeof settings.agents === 'object'
    ? (settings.agents as Record<string, unknown>).loop ?? {}
    : {}
  const cacheKey = `${workspaceDir}:${JSON.stringify({ activeEndpoint: settings.active_endpoint, endpoints: runtimeEndpoints, agents: loopAgentRefs })}`
  const cached = services.get(cacheKey)
  if (cached) return cached

  const llm = await createEndpointLlm({ ...settings, endpoints: runtimeEndpoints })

  const service = new LoopService({
    workspaceDir,
    workspaceId: workspaceDir,
    llm,
    promptDir: undefined,
    modelRef: (role) => {
      const roleId = `loop-${role}`
      const agents = settings.agents && typeof settings.agents === 'object'
        ? settings.agents as Record<string, Record<string, { model_ref?: string; model?: string }>>
        : {}
      const config = agents.loop?.[roleId]
      const configuredRef = config?.model_ref || config?.model
      const legacyRefs = loopAgentRefs && typeof loopAgentRefs === 'object' ? loopAgentRefs as Record<string, string> : {}
      const modelRef = configuredRef || legacyRefs[role]
      if (!modelRef || modelRef === 'default') return undefined
      return modelRef
    },
  })
  services.set(cacheKey, service)
  return service
}

export async function initializeLoopServices(): Promise<void> {
  // The per-browser workspace is selected from each request. Durable jobs are
  // rehydrated lazily on the first route visit to that workspace.
}
