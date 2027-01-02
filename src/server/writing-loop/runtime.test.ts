// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { resolveLoopEndpoint, resolveLoopCacheKey, type LoopCacheInputs } from './runtime.server'

describe('resolveLoopEndpoint', () => {
  it("defaults to the active endpoint when no model ref is given", () => {
    const ep = resolveLoopEndpoint({
      active_endpoint: 'primary',
      endpoints: { primary: { url: 'https://openai', model: 'gpt-4o', api_key: 'secret' } },
    }, undefined)
    expect(ep).toEqual({
      model: 'gpt-4o',
      baseUrl: 'https://openai',
      apiKey: 'secret',
      providerName: 'margin',
    })
  })

  it("uses an endpoint:<id> override", () => {
    const ep = resolveLoopEndpoint({
      active_endpoint: 'primary',
      endpoints: {
        primary: { url: 'https://openai', model: 'gpt-4o' },
        secondary: { url: 'https://ollama', model: 'qwen' },
      },
    }, 'endpoint:secondary')
    expect(ep).toMatchObject({ model: 'qwen', baseUrl: 'https://ollama' })
  })

  it("throws on a missing endpoint override", () => {
    expect(() =>
      resolveLoopEndpoint({ active_endpoint: 'primary', endpoints: { primary: { url: 'https://openai', model: 'gpt-4o' } } }, 'endpoint:missing'),
    ).toThrow('endpoint "missing" is not configured')
  })

  it("throws on a harness model ref", () => {
    expect(() =>
      resolveLoopEndpoint({ active_endpoint: 'primary', endpoints: { primary: { url: 'https://openai', model: 'gpt-4o' } } }, 'harness:foo'),
    ).toThrow('CLI harnesses are not supported')
  })

  it("uses a bare model ref on the active endpoint", () => {
    const ep = resolveLoopEndpoint({
      active_endpoint: 'primary',
      endpoints: { primary: { url: 'https://openai', model: 'gpt-4o' } },
    }, 'gpt-4.5-turbo')
    expect(ep).toMatchObject({ model: 'gpt-4.5-turbo', baseUrl: 'https://openai' })
  })

  it("ignores the default model ref", () => {
    const ep = resolveLoopEndpoint({
      active_endpoint: 'primary',
      endpoints: { primary: { url: 'https://openai', model: 'gpt-4o' } },
    }, 'default')
    expect(ep).toMatchObject({ model: 'gpt-4o', baseUrl: 'https://openai' })
  })

  it("throws when no endpoint is configured", () => {
    // Mirrors createEndpointLlm: resolveSimpleAssistClientConfig is invoked first
    // and throws before the loop-specific message would appear.
    expect(() => resolveLoopEndpoint({ active_endpoint: null, endpoints: undefined }, undefined)).toThrow(
      /No endpoint configured/,
    )
  })

  it("prefers override endpoint config over the active endpoint", () => {
    const ep = resolveLoopEndpoint({
      active_endpoint: 'primary',
      endpoints: {
        primary: { url: 'https://openai', model: 'gpt-4o' },
        alt: { url: 'https://ollama', model: '', api_key: 'alt-key' },
      },
    }, 'endpoint:alt')
    // Empty model on override falls back to base model.
    expect(ep).toMatchObject({ baseUrl: 'https://ollama', apiKey: 'alt-key' })
  })
})

const baseCacheInputs: LoopCacheInputs = {
  activeEndpoint: 'primary',
  runtimeEndpoints: { primary: { url: 'https://openai', model: 'gpt-4o' } },
  loopAgentRefs: {},
  writerModelRef: undefined,
  ragEnabled: true,
  plannerEndpoint: { model: 'gpt-4o', baseUrl: 'https://openai' },
}

describe('resolveLoopCacheKey (cache invalidation)', () => {
  it("changes when RAG becomes enabled", () => {
    const enabled = resolveLoopCacheKey({ ...baseCacheInputs, ragEnabled: true })
    const disabled = resolveLoopCacheKey({ ...baseCacheInputs, ragEnabled: false, plannerEndpoint: undefined })
    expect(enabled).not.toBe(disabled)
  })

  it("changes when the writer model ref changes", () => {
    const a = resolveLoopCacheKey({ ...baseCacheInputs, writerModelRef: 'gpt-4o' })
    const b = resolveLoopCacheKey({ ...baseCacheInputs, writerModelRef: 'gpt-4.5-turbo' })
    expect(a).not.toBe(b)
  })

  it("changes when the planner endpoint changes", () => {
    const a = resolveLoopCacheKey({ ...baseCacheInputs, plannerEndpoint: { model: 'gpt-4o', baseUrl: 'https://openai' } })
    const b = resolveLoopCacheKey({ ...baseCacheInputs, plannerEndpoint: { model: 'gpt-4o', baseUrl: 'https://ollama' } })
    expect(a).not.toBe(b)
  })
})
