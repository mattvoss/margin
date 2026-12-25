export interface RagConfig {
  enabled: boolean
  databasePath?: string
  embeddingUrl: string | undefined
  embeddingApiKey: string | undefined
  embeddingModel: string | undefined
  topK: number
  minimumScore: number
  maxPromptChars: number
}

export interface RagSettings {
  active_endpoint?: string | null
  endpoints?: Record<string, {
    url?: string
    api_key?: string
    embedding_model?: string
  }>
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

function env(name: string, source: Record<string, string | undefined>): string | undefined {
  const value = source[name]?.trim()
  return value || undefined
}

function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function nonNegativeNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

export function ragConfig(
  source: Record<string, string | undefined> = process.env,
  settings?: RagSettings | null,
): RagConfig {
  const retrievalDisabled = ['false', '0', 'no'].includes((source.MARGIN_RAG_ENABLED ?? '').toLowerCase())
  const activeEndpoint = settings?.active_endpoint
    ? settings.endpoints?.[settings.active_endpoint]
    : undefined
  const embeddingModel = activeEndpoint?.embedding_model?.trim() || undefined
  const embeddingUrl = activeEndpoint?.url?.trim().replace(/\/+$/, '')
  const embeddingApiKey = activeEndpoint?.api_key?.trim() || undefined

  return {
    enabled: !retrievalDisabled
      && Boolean(embeddingUrl && embeddingModel),
    databasePath: env('MARGIN_RAG_DB_PATH', source),
    embeddingUrl,
    embeddingApiKey,
    embeddingModel,
    topK: Math.min(Math.floor(positiveNumber(source.MARGIN_RAG_TOP_K, 5)), 50),
    minimumScore: nonNegativeNumber(source.MARGIN_RAG_MIN_SCORE, 0.45),
    maxPromptChars: Math.floor(positiveNumber(source.MARGIN_RAG_MAX_PROMPT_CHARS, 6000)),
  }
}

export function createRagEmbedder(
  config: RagConfig,
  fetcher: FetchLike = fetch,
  signal?: AbortSignal,
): (text: string) => Promise<number[]> {
  return async text => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

    if (!config.embeddingUrl || !config.embeddingModel) {
      throw new Error('RAG embedding URL and model are required')
    }

    const response = await fetcher(`${config.embeddingUrl}/embeddings`, {
      method: 'POST',
      headers: {
        ...(config.embeddingApiKey ? { authorization: `Bearer ${config.embeddingApiKey}` } : {}),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ input: text, model: config.embeddingModel }),
      ...(signal ? { signal } : {}),
    })

    if (!response.ok) throw new Error(`RAG embedding request failed (${response.status})`)

    const body: unknown = await response.json()
    const embedding = body && typeof body === 'object' && Array.isArray((body as { data?: unknown }).data)
      ? (body as { data: Array<{ embedding?: unknown }> }).data[0]?.embedding
      : undefined
    if (!Array.isArray(embedding) || embedding.some(value => typeof value !== 'number' || !Number.isFinite(value))) {
      throw new Error('RAG embedding response contained an invalid vector')
    }
    if (embedding.length === 0) throw new Error('RAG embedding response contained an empty vector')

    return embedding
  }
}
