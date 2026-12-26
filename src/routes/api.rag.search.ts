import { createFileRoute } from '@tanstack/react-router'
import { err, json, readJson } from '../server/http.server'
import { createRagEmbedder, ragConfig } from '../server/rag-config.server'
import { readWorkspaceFile, requestSettings, requestWorkspaceDir } from '../server/storage.server'
import { readCharacterState } from '../server/characters.server'
import { currentChapterNumber, DEFAULT_AGENT_RAG_PAGE_SIZE, DEFAULT_SEARCH_PAGE_SIZE, formatRagContext, getRagStatus, MAX_SEARCH_PAGE_SIZE, ragDatabasePath, searchRagIndex, withRagStore, type RagRetrievalProfile } from '../server/rag-index.server'
import { searchTemporalWorkspaceRag, searchWorkspaceRag } from '../server/rag-tool.server'
import { createRagQueryPlannerModel, extractTemporalEvidenceIntent, paginateAgenticRagResults, runTemporalSearchAgent, searchAgenticRagPage, searchWithQueryAgent } from '../server/rag-search-agent.server'
import { clarificationQuestionsSchema, validateClarificationAnswers } from '../lib/clarification'
import { createPendingTemporalSearch, getPendingTemporalSearch, takePendingTemporalSearch, updatePendingTemporalSearchAnswers } from '../server/temporal-search-session.server'
import { resolveClarificationChapter, resolveTemporalSearchIntent } from '../server/temporal-search.server'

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
    let currentChapter = currentChapterNumber(chapterPath, chapterContent)
    if (currentChapter == null) {
      try {
        const state = await readCharacterState(workspace)
        const description = `${state.current_state?.location ?? ''} ${state.current_state?.description ?? ''}`.trim()
        const match = description.match(/(?:chapter[-_ ]?|@chapters\/chapter[-_]? )(\d+)/i)
        if (match) {
          const num = Number(match[1])
          if (Number.isSafeInteger(num) && num > 0) currentChapter = num
        } else if (state.source_path) {
          // Fallback to the chapter last scanned for the current state
          try {
            const srcContent = await readWorkspaceFile(state.source_path, workspace).catch(() => null)
            const srcChapter = currentChapterNumber(state.source_path, srcContent)
            if (srcChapter != null) currentChapter = srcChapter
          } catch {}
        }
      } catch {}
    }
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
      const clarificationId = typeof body.clarification_id === 'string' ? body.clarification_id : null
      const currentChapterPath = chapterPath
      let clarificationAnswers: Record<string, string> = {}
      let resolvedAnchorChapter: number | null = null
      let pendingTemporal: ReturnType<typeof getPendingTemporalSearch> = null
      if (clarificationId) {
        pendingTemporal = getPendingTemporalSearch(clarificationId, {
          workspaceDir: workspace,
          query,
          profile,
          currentChapterPath,
        })

        if (!pendingTemporal) return err(409, 'This search clarification expired or no longer matches the current workspace search.')

        if (pendingTemporal.questions.length === 0) {
          return err(409, 'This search clarification has already been answered.')
        }

        let submittedAnswers: Record<string, string>
        try {
          submittedAnswers = validateClarificationAnswers(
            pendingTemporal.questions,
            body.clarification_answers,
          )
        } catch (error) {
          return err(400, error instanceof Error ? error.message : 'Invalid clarification answers.')
        }
        clarificationAnswers = { ...pendingTemporal.answers, ...submittedAnswers }
        resolvedAnchorChapter = resolveClarificationChapter(
          clarificationAnswers['temporal-anchor'],
          pendingTemporal.anchorChapter ?? currentChapter,
          pendingTemporal.temporalMode,
        )
        if (pendingTemporal.temporalMode === 'current_state' && (!resolvedAnchorChapter || resolvedAnchorChapter < 1)) {
          return err(400, 'Provide a positive chapter number to anchor a current-state search.')
        }
        if (resolvedAnchorChapter != null && submittedAnswers['temporal-anchor'] != null) {
          const indexedChapters = await withRagStore(ragDatabasePath(config, workspace), async store => {
            const rows = await store.all<{ chapter_num: number }>(
              "SELECT DISTINCT chapter_num FROM rag_chunks WHERE chapter_num IS NOT NULL AND (doc_type = 'chapter' OR chunk_type = 'scene_summary')",
            )

            return rows.map(row => Number(row.chapter_num))
          })

          if (!indexedChapters.includes(resolvedAnchorChapter)) {
            return err(404, 'The selected chapter is not present in the workspace index. Sync the workspace or choose an indexed chapter.')
          }
        }
        if (pendingTemporal.temporalMode === 'current_state') {
          pendingTemporal = {
            ...pendingTemporal,
            anchorChapter: resolvedAnchorChapter,
            answers: { ...clarificationAnswers, 'temporal-anchor': `Chapter ${resolvedAnchorChapter}` },
          }
        }
      }

      const intent = pendingTemporal
        ? { mode: pendingTemporal.temporalMode, anchorChapter: resolvedAnchorChapter ?? currentChapter }
        : resolveTemporalSearchIntent(query, currentChapter)
      if (intent.mode === 'at_chapter') resolvedAnchorChapter = intent.anchorChapter
      const temporalAnchorChapter = pendingTemporal
        ? resolvedAnchorChapter ?? pendingTemporal.anchorChapter ?? currentChapter
        : intent.mode === 'at_chapter'
          ? resolvedAnchorChapter ?? intent.anchorChapter
          : currentChapter
      const temporalChapterNumber = intent.mode === 'at_chapter'
        ? resolvedAnchorChapter ?? intent.anchorChapter ?? undefined
        : undefined

      let evidenceNotice: string | undefined
      if (intent.mode === 'at_chapter' && resolvedAnchorChapter != null) {
        const indexedChapters = await withRagStore(ragDatabasePath(config, workspace), async store => {
          const rows = await store.all<{ chapter_num: number }>(
            "SELECT DISTINCT chapter_num FROM rag_chunks WHERE chapter_num IS NOT NULL AND (doc_type = 'chapter' OR chunk_type = 'scene_summary')",
          )

          return rows.map(row => Number(row.chapter_num))
        })
        if (!indexedChapters.includes(resolvedAnchorChapter)) {
          evidenceNotice = `Chapter ${resolvedAnchorChapter} is not present in the workspace index. No substitute chapter was searched.`
        }
      }
      const chatEndpoint = searchEndpoint(settings)
      if (!chatEndpoint && pendingTemporal) return err(503, 'A chat endpoint is required to continue clarification.')

      if (!chatEndpoint && intent.mode !== 'general' && temporalAnchorChapter == null) {
        return err(503, 'A chat endpoint is required to ask which chapter to treat as current.')
      }

      const plannerModel = chatEndpoint ? createRagQueryPlannerModel(chatEndpoint) : null
      let temporalIntent = {
        ...intent,
        subject: typeof body.subject === 'string' ? body.subject : null as string | null,
        factToFind: typeof body.factToFind === 'string' ? body.factToFind : null as string | null,
        explicitChapter: intent.mode === 'at_chapter' ? resolvedAnchorChapter ?? intent.anchorChapter : null,
      }
      if (!evidenceNotice && plannerModel && intent.mode !== 'general' && temporalAnchorChapter != null) {
        try {
          const extracted = await extractTemporalEvidenceIntent({
            model: plannerModel,
            query,
            currentChapter,
            profile,
            clarificationAnswers,
            abortSignal: request.signal,
          })
          temporalIntent = {
            ...temporalIntent,
            subject: extracted.subject ?? temporalIntent.subject,
            factToFind: extracted.factToFind ?? temporalIntent.factToFind,
          }
        } catch (error) {
          if (request.signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
          // Fall back to lexical intent metadata when structured extraction is unsupported.
        }
      }

      const status = await withRagStore(ragDatabasePath(config, workspace), getRagStatus)

      if (status.documentCount === 0 && !pendingTemporal) {
        return json({ available: true, currentChapter, results: [], totalResults: 0, nextOffset: null, context: '' })
      }
      const searchTemporalQuery = async (
        temporalQuery: string,
        anchorChapter: number,
        chapterNumber?: number,
      ) => {
        const queryVector = await createRagEmbedder(config, fetch, request.signal)(temporalQuery)

        return searchTemporalWorkspaceRag({
          context: { workspaceDir: workspace, config, currentChapter: anchorChapter, profile },
          query: temporalQuery,
          queryVector,
          anchorChapter,
          ...(chapterNumber == null ? {} : { chapterNumber }),
          abortSignal: request.signal,
        })
      }
      const canReusePlannedQueries = !pendingTemporal && offset > 0
        && offset < MAX_SEARCH_PAGE_SIZE * requestedQueries.length
        && requestedQueries.length > 0
      const reusedPage = canReusePlannedQueries && !evidenceNotice
        ? await searchAgenticRagPage({
          queries: requestedQueries,
          offset,
          limit,
          search: intent.mode === 'general'
            ? async (plannedQuery, queryOffset, resultLimit) => {
              const toolResult = await searchWorkspaceRag(
                { workspaceDir: workspace, config, currentChapter, profile },
                plannedQuery,
                { offset: queryOffset, limit: resultLimit,
                  throwOnUnavailable: true,
                  abortSignal: request.signal,
                },
              )

              return toolResult.available ? toolResult.results : []
            }
            : async (plannedQuery) => temporalAnchorChapter == null
              ? []
              : searchTemporalQuery(plannedQuery, temporalAnchorChapter, temporalChapterNumber),
        })
        : null
      const agenticResults = evidenceNotice
        ? { results: [], queries: [], usedFallback: false, temporalMode: intent.mode, currentChapter: resolvedAnchorChapter }
        : reusedPage
        ? {
          ...reusedPage,
          queries: requestedQueries,
          usedFallback: false,
          ...(intent.mode === 'general' ? {} : { temporalMode: intent.mode, currentChapter: temporalAnchorChapter }),
        }
        : intent.mode !== 'general'
        ? plannerModel
          ? await runTemporalSearchAgent({
            model: plannerModel,
            query,
            intent: temporalIntent,
            profile,
            anchorChapter: temporalAnchorChapter,
            answers: clarificationAnswers,
            searchTemporalEvidence: async ({ query: temporalQuery, anchorChapter, chapterNumber }) =>
              searchTemporalQuery(temporalQuery, anchorChapter, chapterNumber),
            runPlannerLoop: async plannerOptions => {
              const { generateText } = await import('ai')
              return generateText(plannerOptions)
            },
            abortSignal: request.signal,
          }).then(result => ({
            results: result.results,
            queries: result.queries,
            usedFallback: result.fallback,
            clarification: result.clarification,
            temporalMode: intent.mode,
            currentChapter: temporalAnchorChapter,
          }))
          : {
            results: temporalAnchorChapter != null
              ? await searchTemporalQuery(query, temporalAnchorChapter, temporalChapterNumber)
              : [],
            queries: [query],
            usedFallback: true,
            temporalMode: intent.mode,
            currentChapter: temporalAnchorChapter,
          }
        : plannerModel
        ? await searchWithQueryAgent({
          model: plannerModel,
          query,
          profile,
          currentChapter,
          temporalMode: intent.mode,
          clarificationAnswers,
          extractIntent: async () => ({ mode: 'general', subject: null, factToFind: null, explicitChapter: null }),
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
      if (agenticResults.clarification?.length) {
        const questions = clarificationQuestionsSchema.parse({ questions: agenticResults.clarification }).questions
        const pending = clarificationId && pendingTemporal
          ? updatePendingTemporalSearchAnswers(
            clarificationId,
            { workspaceDir: workspace, query, profile, currentChapterPath },
            clarificationAnswers,
            questions,
          )
          : createPendingTemporalSearch({
            workspaceDir: workspace,
            query,
            profile,
            currentChapterPath,
            temporalMode: intent.mode,
            anchorChapter: resolvedAnchorChapter ?? currentChapter,
            answers: clarificationAnswers,
            questions,
          })

        if (!pending) return err(409, 'This search clarification expired or no longer matches the current workspace search.')

        return json({ available: true, status: 'needs_clarification', clarification_id: pending.id, questions })
      }

      if (clarificationId) {
        takePendingTemporalSearch(clarificationId, { workspaceDir: workspace, query, profile, currentChapterPath })
      }

      const page = reusedPage
        ? { results: reusedPage.results, totalResults: reusedPage.totalResults, nextOffset: reusedPage.nextOffset }
        : paginateAgenticRagResults({ results: agenticResults.results, offset, limit })

      return json({
        available: true,
        status: 'complete',
        currentChapter: agenticResults.currentChapter ?? currentChapter,
        ...page,
        context: formatRagContext(page.results, config.maxPromptChars),
        plannedQueries: agenticResults.queries,
        plannerFallback: agenticResults.usedFallback,
        ...(evidenceNotice ? { evidenceNotice } : {}),
      })
    } catch (error) {
      console.warn('Workspace RAG search failed:', error)
      return json({ available: false, results: [], totalResults: 0, nextOffset: null, context: '' })
    }
  } } },
})
