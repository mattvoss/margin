import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, json, readJson } from '../server/http.server'
import { createMemoryEmbedder, memoryConfig } from '../server/memory.server'
import { listIndexableTextFiles, readRagExclusions, requestSettings, requestWorkspaceDir, setRagExclusion } from '../server/storage.server'
import { deleteRagDocument, getRagStatus, listRagChunks, listRagDocuments, ragDatabasePath, syncWorkspaceIndex, withRagStore } from '../server/rag-index.server'

export const Route = createFileRoute('/api/rag/index/')({
  server: { handlers: {
    GET: async ({ request }) => {
      const workspace = await requestWorkspaceDir(request)
      const settings = await requestSettings(request)
      const config = memoryConfig(process.env, settings)
      const requestedFile = new URL(request.url).searchParams.get('file')?.trim() ?? ''
      if (requestedFile) {
        try {
          const chunks = await withRagStore(ragDatabasePath(config, workspace), store => listRagChunks(store, requestedFile))
          return json({ chunks })
        } catch {
          return json({ chunks: [] })
        }
      }
      const excludedPaths = await readRagExclusions(workspace)
      try {
        const documentIndex = await withRagStore(ragDatabasePath(config, workspace), async store => ({ documents: await listRagDocuments(store), status: await getRagStatus(store) }))
        const files = await listIndexableTextFiles(workspace)
        return json({ ...documentIndex, excludedPaths, filesDiscovered: files.length })
      } catch {
        return json({ documents: [], excludedPaths, filesDiscovered: 0, status: { documentCount: 0, chunkCount: 0, lastSyncAt: null } })
      }
    },
    DELETE: async ({ request }) => {
      const workspace = await requestWorkspaceDir(request)
      const url = new URL(request.url)
      let requestedFile = url.searchParams.get('file')?.trim() ?? ''
      if (!requestedFile) {
        const body = await readJson(request)
        if (typeof body.filePath === 'string') requestedFile = body.filePath.trim()
        else if (typeof body.file === 'string') requestedFile = body.file.trim()
      }
      if (!requestedFile) return err(400, 'Provide a workspace file path to delete from the index.')
      const settings = await requestSettings(request)
      const config = memoryConfig(process.env, settings)
      try {
        const deleted = await withRagStore(ragDatabasePath(config, workspace), store => deleteRagDocument(store, requestedFile))
        return json({ success: true, deleted, filePath: requestedFile })
      } catch (error) {
        console.warn('Failed to delete indexed file:', error)
        return err(500, 'Failed to delete the file index.')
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
        const result = await withRagStore(ragDatabasePath(config, workspace), store => syncWorkspaceIndex({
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
