import { createFileRoute } from '@tanstack/react-router'
import { err, json, readJson } from '../server/http.server'
import { createRagEmbedder, ragConfig } from '../server/rag-config.server'
import { readWorkspaceFile, requestSettings, requestWorkspaceDir } from '../server/storage.server'
import { currentChapterNumber, DEFAULT_SEARCH_PAGE_SIZE, formatRagContext, getRagStatus, MAX_SEARCH_PAGE_SIZE, paginateRagResults, ragDatabasePath, searchRagIndex, withRagStore } from '../server/rag-index.server'

export const Route = createFileRoute('/api/rag/search')({
  server: { handlers: { POST: async ({ request }) => {
    const body = await readJson(request)
    const query = typeof body.query === 'string' ? body.query.trim() : ''
    if (!query) return err(400, 'A search query is required')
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
    const requestedProfile = body.profile
    const profile = requestedProfile === 'continuity' || requestedProfile === 'drafting' || requestedProfile === 'lore'
      ? requestedProfile
      : 'general'
    const requestedLimit = typeof body.limit === 'number' && Number.isInteger(body.limit) ? body.limit : DEFAULT_SEARCH_PAGE_SIZE
    const requestedOffset = typeof body.offset === 'number' && Number.isInteger(body.offset) ? body.offset : 0
    const limit = Math.max(1, Math.min(MAX_SEARCH_PAGE_SIZE, requestedLimit))
    const offset = Math.max(0, requestedOffset)
    try {
      const searchResult = await withRagStore(ragDatabasePath(config, workspace), async store => {
        const status = await getRagStatus(store)
        if (status.documentCount === 0) return { hasIndex: false as const, page: null }
        const results = await searchRagIndex({
          store,
          query,
          embed: createRagEmbedder(config),
          model: config.embeddingModel!,
          currentChapter,
          profile,
          scoring: { minimumScore: config.minimumScore },
        })
        return { hasIndex: true as const, page: paginateRagResults(results, { offset, limit }) }
      })
      if (!searchResult.hasIndex || !searchResult.page) return json({ available: true, currentChapter, results: [], totalResults: 0, nextOffset: null, context: '' })
      return json({
        available: true,
        currentChapter,
        ...searchResult.page,
        context: formatRagContext(searchResult.page.results, config.maxPromptChars),
      })
    } catch (error) {
      console.warn('Workspace RAG search failed:', error)
      return json({ available: false, results: [], totalResults: 0, nextOffset: null, context: '' })
    }
  } } },
})
