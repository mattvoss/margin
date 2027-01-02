/** Request-aware construction of Writing Loop services and the AI SDK model. */
import { generateText, isStepCount } from 'ai'
import type { ModelMessage, ToolSet } from 'ai'
import { resolveSimpleAssistClientConfig } from '../assist.server'
import { createAssistAgentModel } from '../assist-agents.server'
import type { AssistAgentEndpoint } from '../assist-agents.server'
import { ragConfig } from '../rag-config.server'
import type { RagQueryPlannerEndpoint } from '../rag-search-agent.server'
import { requestSettings, requestWorkspaceDir } from '../storage.server'
import type { LlmFn } from './agents.server'
import { argsSummary } from './agents.server'
import { LoopService } from './service.server'

const services = new Map<string, LoopService>()

/**
 * Resolve a writing-loop endpoint for a role's model ref.
 *
 * Mirrors the resolution done by `createEndpointLlm`: an `endpoint:<id>` ref
 * selects that endpoint; otherwise a bare model name overrides the model on the
 * active endpoint; otherwise the active endpoint is used as-is. Returns
 * `null` when no endpoint can be resolved, so callers can treat the loop as
 * having no planner endpoint.
 */
export function resolveLoopEndpoint(
  settings: Awaited<ReturnType<typeof requestSettings>>,
  modelRef: string | undefined,
): AssistAgentEndpoint | null {
  const base = resolveSimpleAssistClientConfig(settings)
  const endpointId = settings.active_endpoint ?? 'active'
  const endpoint = (settings.endpoints ?? {})[endpointId]

  const overrideEndpointId = modelRef?.startsWith('endpoint:') ? modelRef.slice('endpoint:'.length) : null
  const overrideEndpoint = overrideEndpointId ? (settings.endpoints ?? {})[overrideEndpointId] : undefined
  if (overrideEndpointId && !overrideEndpoint) throw new Error(`Writing loop endpoint "${overrideEndpointId}" is not configured.`)
  if (modelRef?.startsWith('harness:')) throw new Error('Writing loops require an AI SDK model endpoint; CLI harnesses are not supported.')
  if (!overrideEndpoint && (!base.model || !base.baseUrl)) return null

  const selectedEndpoint = overrideEndpoint ?? endpoint
  let selectedModel = base.model!
  if (overrideEndpoint) {
    selectedModel = overrideEndpoint.model || base.model!
  } else if (modelRef && modelRef !== 'default' && !modelRef.startsWith('harness:')) {
    selectedModel = modelRef
  }

  return {
    model: selectedModel,
    baseUrl: selectedEndpoint?.url ?? selectedEndpoint?.base_url ?? base.baseUrl!,
    apiKey: selectedEndpoint?.api_key ?? base.apiKey ?? undefined,
    providerName: selectedEndpoint?.provider_name ?? base.providerName,
  }
}

export async function createEndpointLlm(settings: Awaited<ReturnType<typeof requestSettings>>): Promise<LlmFn> {
  return async ({ system, messages, tools, signal, model, onEvent }) => {
    const endpoint = resolveLoopEndpoint(settings, model)
    if (!endpoint) throw new Error('Configure an active endpoint before starting a writing loop.')
    const configured = createAssistAgentModel(endpoint)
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
  const modelRef = (role: string): string | undefined => {
    const roleId = `loop-${role}`
    const agents = settings.agents && typeof settings.agents === 'object'
      ? settings.agents as Record<string, Record<string, { model_ref?: string; model?: string }>>
      : {}
    const config = agents.loop?.[roleId]
    const configuredRef = config?.model_ref || config?.model
    const legacyRefs = loopAgentRefs && typeof loopAgentRefs === 'object' ? loopAgentRefs as Record<string, string> : {}
    const ref = configuredRef || legacyRefs[role]
    if (!ref || ref === 'default') return undefined
    return ref
  }
  const { cacheKeySuffix, ragConfigResult, plannerEndpoint } = resolveLoopRagSettings(
    settings,
    runtimeEndpoints,
    modelRef('writer'),
  )
  const cacheKey = `${workspaceDir}:${cacheKeySuffix}`
  const cached = services.get(cacheKey)
  if (cached) return cached

  const llm = await createEndpointLlm({ ...settings, endpoints: runtimeEndpoints })

  const service = new LoopService({
    workspaceDir,
    workspaceId: workspaceDir,
    llm,
    promptDir: undefined,
    modelRef,
    rag: { config: ragConfigResult, plannerEndpoint },
  })
  services.set(cacheKey, service)
  return service
}

/** Inputs the cache key depends on, for testability without request plumbing. */
export interface LoopCacheInputs {
  activeEndpoint: string | null | undefined
  runtimeEndpoints: Record<string, unknown>
  loopAgentRefs: Record<string, unknown>
  writerModelRef: string | undefined
  ragEnabled: boolean
  plannerEndpoint: RagQueryPlannerEndpoint | undefined
}

/** Compute the service cache key and RAG settings for a request. Pure so it can
 * be tested without the request/workspace plumbing. */
export function resolveLoopCacheKey(input: LoopCacheInputs): string {
  return `${JSON.stringify({
    activeEndpoint: input.activeEndpoint,
    endpoints: input.runtimeEndpoints,
    agents: input.loopAgentRefs,
    rag: { enabled: input.ragEnabled, writerModelRef: input.writerModelRef, plannerEndpoint: input.plannerEndpoint },
  })}`
}

/** Build the cache key suffix and RAG settings from request-derived inputs. */
function resolveLoopRagSettings(
  settings: Awaited<ReturnType<typeof requestSettings>>,
  runtimeEndpoints: Record<string, unknown>,
  writerModelRef: string | undefined,
): { cacheKey: string; ragConfigResult: ReturnType<typeof ragConfig>; plannerEndpoint: RagQueryPlannerEndpoint | undefined } {
  const ragConfigResult = ragConfig(process.env, settings)
  const plannerEndpoint: RagQueryPlannerEndpoint | undefined = (() => {
    if (!ragConfigResult.enabled) return undefined
    const endpoint = resolveLoopEndpoint({ ...settings, endpoints: runtimeEndpoints }, writerModelRef)
    if (!endpoint?.model || !endpoint?.baseUrl) return undefined
    return { model: endpoint.model, baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey }
  })()
  const cacheKeySuffix = resolveLoopCacheKey({
    activeEndpoint: settings.active_endpoint,
    runtimeEndpoints,
    loopAgentRefs: settings.agents && typeof settings.agents === 'object'
      ? (settings.agents as Record<string, unknown>).loop ?? {}
      : {},
    writerModelRef,
    ragEnabled: ragConfigResult.enabled,
    plannerEndpoint,
  })
  return { cacheKeySuffix, ragConfigResult, plannerEndpoint }
}

export async function initializeLoopServices(): Promise<void> {
  // The per-browser workspace is selected from each request. Durable jobs are
  // rehydrated lazily on the first route visit to that workspace.
}
