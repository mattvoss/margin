import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, json, readJson } from '../server/http.server'
import { createMemoryEmbedder, memoryConfig } from '../server/memory.server'
import { listIndexableTextFiles, readRagExclusions, requestSettings, requestWorkspaceDir, setRagExclusion } from '../server/storage.server'
import { getRagStatus, listRagDocuments, ragDatabasePath, syncWorkspaceIndex, withRagStore } from '../server/rag-index.server'

export const Route = createFileRoute('/api/rag/index/')({
  server: { handlers: {
    GET: async ({ request }) => {
      const workspace = await requestWorkspaceDir(request)
      const settings = await requestSettings(request)
      const config = memoryConfig(process.env, settings)
      const excludedPaths = await readRagExclusions(workspace)
      try {
        const documentIndex = await withRagStore(ragDatabasePath(config), async store => ({ documents: await listRagDocuments(store), status: await getRagStatus(store) }))
        const files = await listIndexableTextFiles(workspace)
        return json({ ...documentIndex, excludedPaths, filesDiscovered: files.length })
      } catch {
        return json({ documents: [], excludedPaths, filesDiscovered: 0, status: { documentCount: 0, chunkCount: 0, lastSyncAt: null } })
      }
    },
    PATCH: async ({ request }) => {
      const workspace = await requestWorkspaceDir(request)
      const body = await readJson(request)
      if (typeof body.path !== 'string' || !body.path.trim() || typeof body.excluded !== 'boolean') {
        return err(400, 'Provide a workspace path and an excluded boolean.')
      }
      try {
        const excludedPaths = await setRagExclusion({
          workspaceDir: workspace,
          path: body.path,
          excluded: body.excluded,
        })
        return json({ excludedPaths })
      } catch (error) {
        return err(400, errMsg(error))
      }
    },
    POST: async ({ request }) => {
      const workspace = await requestWorkspaceDir(request)
      const settings = await requestSettings(request)
      const config = memoryConfig(process.env, settings)
      if (!config.enabled || !config.embeddingUrl || !config.embeddingModel) return err(503, 'Configure an embedding model in Settings → Endpoints before indexing.')
      try {
        const result = await withRagStore(ragDatabasePath(config), store => syncWorkspaceIndex({
          workspaceDir: workspace,
          store,
          config,
          embed: createMemoryEmbedder(config),
        }))
        return json(result)
      } catch (error) {
        console.warn('Workspace RAG sync failed:', error)
        return err(503, 'Workspace index sync failed')
      }
    },
  } },
})
