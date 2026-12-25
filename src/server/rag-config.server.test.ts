import { describe, expect, it, vi } from 'vitest'
import { createRagEmbedder, ragConfig } from './rag-config.server'

describe('RAG configuration', () => {
  it('enables workspace retrieval when the active endpoint has an embedding model', () => {
    const settings = {
      active_endpoint: 'local',
      endpoints: { local: { url: 'http://embed.test/v1', embedding_model: 'embed-model' } },
    }

    expect(ragConfig({}, settings)).toMatchObject({ enabled: true, minimumScore: 0.45, maxPromptChars: 6000 })
    expect(ragConfig({ MARGIN_RAG_ENABLED: 'true' }, settings)).toMatchObject({
      enabled: true,
      embeddingUrl: 'http://embed.test/v1',
      embeddingModel: 'embed-model',
    })
    expect(ragConfig({ MARGIN_RAG_ENABLED: 'false' }, settings).enabled).toBe(false)
    expect(ragConfig({ MARGIN_RAG_ENABLED: '0' }, settings).enabled).toBe(false)
    expect(ragConfig({}, {
      ...settings,
      endpoints: { local: { url: 'http://embed.test/v1' } },
    }).enabled).toBe(false)
  })

  it('creates an embedder for the active endpoint, forwards cancellation, and validates the response', async () => {
    const signal = new AbortController().signal
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('http://embed.test/v1/embeddings')
      expect(init?.headers).toEqual({ authorization: 'Bearer endpoint-key', 'content-type': 'application/json' })
      expect(init?.signal).toBe(signal)
      expect(JSON.parse(String(init?.body))).toEqual({ input: 'search this', model: 'embed-model' })
      return Response.json({ data: [{ embedding: [0.25, -0.75] }] })
    })
    const embed = createRagEmbedder({
      enabled: true, embeddingUrl: 'http://embed.test/v1',
      embeddingApiKey: 'endpoint-key', embeddingModel: 'embed-model', topK: 5,
      minimumScore: 0.45, maxPromptChars: 6000,
    }, fetcher, signal)

    await expect(embed('search this')).resolves.toEqual([0.25, -0.75])
  })

  it('does not send an embedding request after cancellation', async () => {
    const fetcher = vi.fn(async () => Response.json({ data: [{ embedding: [1, 0] }] }))
    const signal = AbortSignal.abort()
    const embed = createRagEmbedder({
      enabled: true, embeddingUrl: 'http://embed.test/v1',
      embeddingApiKey: undefined, embeddingModel: 'embed-model', topK: 5,
      minimumScore: 0.45, maxPromptChars: 6000,
    }, fetcher, signal)

    await expect(embed('search this')).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
