import { createFileRoute } from '@tanstack/react-router'
import { err, json, readJson } from '../server/http.server'
import { createRagEmbedder, ragConfig } from '../server/rag-config.server'
import { readWorkspaceFile, requestSettings, requestWorkspaceDir } from '../server/storage.server'
import { currentChapterNumber, DEFAULT_AGENT_RAG_PAGE_SIZE, DEFAULT_SEARCH_PAGE_SIZE, formatRagContext, getRagStatus, MAX_SEARCH_PAGE_SIZE, ragDatabasePath, searchRagIndex, withRagStore, type RagRetrievalProfile } from '../server/rag-index.server'
import { searchWorkspaceRag } from '../server/rag-tool.server'
import { createRagQueryPlannerModel, paginateAgenticRagResults, searchAgenticRagPage, searchWithQueryAgent } from '../server/rag-search-agent.server'

const MAX_SEARCH_QUERY_LENGTH = 1000
const MAX_PLANNED_SEARCHES = 3

function retrievalProfile(value: unknown): RagRetrievalProfile {
  return value === 'continuity' || value === 'drafting' || value === 'lore'
    ? value
    : 'general'
}

function searchEndpoint(settings: Record<string, unknown>) {
  const activeEndpointId = settings.active_endpoint
  if (typeof activeEndpointId !== 'string') return null

  const endpoints = settings.endpoints
  if (!endpoints || typeof endpoints !== 'object') return null

  const endpoint = (endpoints as Record<string, unknown>)[activeEndpointId]
  if (!endpoint || typeof endpoint !== 'object') return null

  const value = endpoint as Record<string, unknown>
  if (typeof value.model !== 'string' || typeof value.url !== 'string') return null

  return {
    model: value.model,
    baseUrl: value.url,
    apiKey: typeof value.api_key === 'string' ? value.api_key : undefined,
  }
}

export const Route = createFileRoute('/api/rag/search')({
  server: { handlers: { POST: async ({ request }) => {
    const body = await readJson(request)
    const query = typeof body.query === 'string' ? body.query.trim() : ''
    if (!query) return err(400, 'A search query is required')
    if (query.length > MAX_SEARCH_QUERY_LENGTH) return err(400, 'Search queries must be 1000 characters or fewer.')
    const workspace = await requestWorkspaceDir(request)
    const settings = await requestSettings(request, body)
    const config = ragConfig(process.env, settings)
    if (!config.enabled || !config.embeddingUrl || !config.embeddingModel) {
      return json({ available: false, results: [], totalResults: 0, nextOffset: null, context: '' })
    }
    let chapterPath = typeof body.currentChapterPath === 'string' ? body.currentChapterPath : null
    let chapterContent: string | null = null
    if (chapterPath) {
      try { chapterContent = await readWorkspaceFile(chapterPath, workspace) } catch { chapterPath = null }
    }
    const currentChapter = currentChapterNumber(chapterPath, chapterContent)
    const profile = retrievalProfile(body.profile)
    const requestedLimit = typeof body.limit === 'number' && Number.isInteger(body.limit) ? body.limit : DEFAULT_SEARCH_PAGE_SIZE
    const requestedOffset = typeof body.offset === 'number' && Number.isInteger(body.offset) ? body.offset : 0
    const limit = Math.max(1, Math.min(MAX_SEARCH_PAGE_SIZE, requestedLimit))
    const offset = Math.max(0, requestedOffset)
    const requestedQueries = Array.isArray(body.plannedQueries)
      ? body.plannedQueries.filter((value): value is string => typeof value === 'string')
        .map(value => value.trim())
        .filter(value => value.length > 0 && value.length <= MAX_SEARCH_QUERY_LENGTH)
        .slice(0, MAX_PLANNED_SEARCHES)
      : []
    try {
      const status = await withRagStore(ragDatabasePath(config, workspace), getRagStatus)

      if (status.documentCount === 0) {
        return json({ available: true, currentChapter, results: [], totalResults: 0, nextOffset: null, context: '' })
      }

      const chatEndpoint = searchEndpoint(settings)
      const canReusePlannedQueries = offset > 0
        && offset < MAX_SEARCH_PAGE_SIZE * requestedQueries.length
        && requestedQueries.length > 0
      const agenticResults = canReusePlannedQueries
        ? {
          ...await searchAgenticRagPage({
            queries: requestedQueries,
            offset,
            limit,
            search: async (plannedQuery, queryOffset, resultLimit) => {
              const toolResult = await searchWorkspaceRag(
                { workspaceDir: workspace, config, currentChapter, profile },
                plannedQuery,
                { offset: queryOffset, limit: resultLimit,
                  throwOnUnavailable: true,
                  abortSignal: request.signal,
                },
              )

              return toolResult.available ? toolResult.results : []
            },
          }),
          queries: requestedQueries,
          usedFallback: false,
        }
        : chatEndpoint
        ? await searchWithQueryAgent({
          model: createRagQueryPlannerModel(chatEndpoint),
          query,
          profile,
          currentChapter,
          abortSignal: request.signal,
          search: async (plannedQuery, queryOffset = 0, resultLimit = DEFAULT_AGENT_RAG_PAGE_SIZE) => {
            const toolResult = await searchWorkspaceRag(
              { workspaceDir: workspace, config, currentChapter, profile },
              plannedQuery,
              { offset: queryOffset, limit: resultLimit, throwOnUnavailable: true, abortSignal: request.signal },
            )
            return toolResult.available ? toolResult.results : []
          },
        })
        : {
          results: await withRagStore(ragDatabasePath(config, workspace), store => searchRagIndex({
            store,
            query,
            embed: createRagEmbedder(config, fetch, request.signal),
            model: config.embeddingModel!,
            currentChapter,
            profile,
            scoring: { minimumScore: config.minimumScore },
          })),
          queries: [query],
          usedFallback: true,
        }
      const page = paginateAgenticRagResults({ results: agenticResults.results, offset, limit })

      return json({
        available: true,
        currentChapter,
        ...page,
        context: formatRagContext(page.results, config.maxPromptChars),
        plannedQueries: agenticResults.queries,
        plannerFallback: agenticResults.usedFallback,
      })
    } catch (error) {
      console.warn('Workspace RAG search failed:', error)
      return json({ available: false, results: [], totalResults: 0, nextOffset: null, context: '' })
    }
  } } },
})
