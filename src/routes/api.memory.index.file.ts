import { createFileRoute } from '@tanstack/react-router'
import { join } from 'node:path'
import { err, json } from '../server/http.server'
import { DATA_ROOT } from '../server/env.server'
import { createMemoryEmbedder, memoryConfig, openMemoryStore } from '../server/memory.server'
import { indexWorkspaceFile } from '../server/memory-indexing.server'
import { requestSettings, requestWorkspaceDir } from '../server/storage.server'

export const Route = createFileRoute('/api/memory/index/file')({
  server: { handlers: { POST: async ({ request }) => {
    const body = await request.json().catch(() => null) as { path?: unknown } | null
    if (!body || typeof body.path !== 'string' || !body.path.trim()) return err(400, 'A file path is required')
    const settings = await requestSettings(request)
    const config = memoryConfig(process.env, settings)
    if (!config.enabled || !config.embeddingUrl || !config.embeddingModel) {
      return err(503, 'Memory embeddings are not configured')
    }
    const workspace = await requestWorkspaceDir(request)
    const store = await openMemoryStore(config.databasePath ?? join(DATA_ROOT, 'memory.duckdb'))
    try {
      const result = await indexWorkspaceFile({
        workspaceDir: workspace,
        workspaceKey: workspace,
        path: body.path.trim(),
        store,
        config,
        settings: settings as never,
        embed: createMemoryEmbedder(config),
      })
      if (result.failures.length > 0) return err(400, result.failures[0].reason)
      return json(result)
    } catch (error) {
      console.warn('File memory indexing failed:', error)
      return err(503, 'File memory indexing failed')
    } finally {
      await store.close()
    }
  } } },
})
