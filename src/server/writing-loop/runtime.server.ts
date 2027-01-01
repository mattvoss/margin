/** Request-aware construction of Writing Loop services and the AI SDK model. */
import { generateText, isStepCount } from 'ai'
import type { ModelMessage, ToolSet } from 'ai'
import { resolveSimpleAssistClientConfig } from '../assist.server'
import { createAssistAgentModel } from '../assist-agents.server'
import { requestSettings, requestWorkspaceDir } from '../storage.server'
import type { LlmFn } from './agents.server'
import { LoopService } from './service.server'

const services = new Map<string, LoopService>()

export async function createEndpointLlm(settings: Awaited<ReturnType<typeof requestSettings>>): Promise<LlmFn> {
  const base = resolveSimpleAssistClientConfig(settings)
  if (!base.model || !base.baseUrl) throw new Error('Configure an active endpoint before starting a writing loop.')
  const endpointId = settings.active_endpoint ?? 'active'
  const endpoint = (settings.endpoints ?? {})[endpointId]
  return async ({ system, messages, tools, signal, model }) => {
    const configured = createAssistAgentModel({
      model: model?.trim() || base.model!,
      baseUrl: base.baseUrl!,
      apiKey: base.apiKey ?? endpoint?.api_key,
      providerName: base.providerName ?? endpoint?.provider_name,
    })
    const result = await generateText({
      model: configured,
      system,
      messages: messages.filter((message) => message.role !== 'system') as ModelMessage[],
      tools: tools as ToolSet,
      stopWhen: [isStepCount(8)],
      abortSignal: signal,
      temperature: 0.4,
    })
    return { text: result.text }
  }
}

export async function loopServiceForRequest(request: Request, body?: Record<string, unknown>): Promise<LoopService> {
  const settings = await requestSettings(request, body)
  const workspaceDir = await requestWorkspaceDir(request, body)
  const cacheKey = `${workspaceDir}:${settings.active_endpoint ?? ''}`
  const cached = services.get(cacheKey)
  if (cached) return cached

  const llm = await createEndpointLlm(settings)

  const service = new LoopService({
    workspaceDir,
    workspaceId: workspaceDir,
    llm,
    promptDir: undefined,
    modelRef: (role) => {
      const refs = ((settings as Record<string, unknown>).writing_loop_models ?? {}) as Record<string, string>
      return refs[role] || undefined
    },
  })
  services.set(cacheKey, service)
  return service
}

export async function initializeLoopServices(): Promise<void> {
  // The per-browser workspace is selected from each request. Durable jobs are
  // rehydrated lazily on the first route visit to that workspace.
}
