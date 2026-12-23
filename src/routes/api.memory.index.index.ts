import { createFileRoute } from '@tanstack/react-router'
import { join } from 'node:path'
import { err, json } from '../server/http.server'
import { DATA_ROOT } from '../server/env.server'
import { createMemoryEmbedder, memoryConfig, withMemoryStore } from '../server/memory.server'
import { indexWorkspaceMarkdown } from '../server/memory-indexing.server'
import { requestSettings, requestWorkspaceDir } from '../server/storage.server'

export const Route = createFileRoute('/api/memory/index/')({
  server: { handlers: { POST: async ({ request }) => {
    const settings = await requestSettings(request)
    const config = memoryConfig(process.env, settings)
    if (!config.enabled || !config.embeddingUrl || !config.embeddingModel) {
      return err(503, 'Memory embeddings are not configured')
    }
    const workspace = await requestWorkspaceDir(request)
    try {
      const result = await withMemoryStore(
        config.databasePath ?? join(DATA_ROOT, 'memory.duckdb'),
        store => indexWorkspaceMarkdown({
          workspaceDir: workspace,
          workspaceKey: workspace,
          store,
          config,
          settings: settings as never,
          embed: createMemoryEmbedder(config),
        }),
      )
      return json(result)
    } catch (error) {
      console.warn('Workspace memory indexing failed:', error)
      return err(503, 'Workspace memory indexing failed')
    }
  } } },
})
