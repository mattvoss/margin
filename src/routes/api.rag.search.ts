import { createFileRoute } from '@tanstack/react-router'
import { err, json, readJson } from '../server/http.server'
import { createMemoryEmbedder, memoryConfig } from '../server/memory.server'
import { readWorkspaceFile, requestSettings, requestWorkspaceDir } from '../server/storage.server'
import { currentChapterNumber, formatRagContext, getRagStatus, ragDatabasePath, searchRagIndex, withRagStore } from '../server/rag-index.server'

export const Route = createFileRoute('/api/rag/search')({
  server: { handlers: { POST: async ({ request }) => {
    const body = await readJson(request)
    const query = typeof body.query === 'string' ? body.query.trim() : ''
    if (!query) return err(400, 'A search query is required')
    const workspace = await requestWorkspaceDir(request)
    const settings = await requestSettings(request, body)
    const config = memoryConfig(process.env, settings)
    if (!config.enabled || !config.embeddingUrl || !config.embeddingModel) return json({ available: false, results: [], context: '' })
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
    try {
      const { hasIndex, results } = await withRagStore(ragDatabasePath(config, workspace), async store => {
        const status = await getRagStatus(store)
        if (status.documentCount === 0) return { hasIndex: false, results: [] }
        const results = await searchRagIndex({
          store,
          query,
          embed: createMemoryEmbedder(config),
          model: config.embeddingModel!,
          currentChapter,
          profile,
          minimumScore: config.minimumScore,
        })
        return { hasIndex: true, results }
      })
      if (!hasIndex) return json({ available: true, currentChapter, results: [], context: '' })
      return json({ available: true, currentChapter, results, context: formatRagContext(results, config.maxPromptChars) })
    } catch (error) {
      console.warn('Workspace RAG search failed:', error)
      return json({ available: false, results: [], context: '' })
    }
  } } },
})
