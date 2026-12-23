import { createFileRoute } from '@tanstack/react-router'
import { join } from 'node:path'
import { err, json, readJson } from '../server/http.server'
import {
  createMemoryEmbedder,
  clearMemories,
  listMemories,
  memoryConfig,
  saveMemory,
  withMemoryStore,
  type MemoryKind,
} from '../server/memory.server'
import { DATA_ROOT } from '../server/env.server'
import { readWorkspaceFile, requestSettings, requestWorkspaceDir } from '../server/storage.server'
import { sourceContentHash } from '../server/memory-references.server'

export const Route = createFileRoute('/api/memory')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const workspace = await requestWorkspaceDir(request)
        const params = new URL(request.url).searchParams
        const config = memoryConfig(process.env, await requestSettings(request))
        const memories = await withMemoryStore(
          config.databasePath ?? join(DATA_ROOT, 'memory.duckdb'),
          store => listMemories(store, {
            workspaceKey: workspace,
            includeArchived: params.get('archived') === 'true',
          }),
        )
        // Read source files after the store is closed so the database lock is
        // never held across workspace I/O.
        for (const memory of memories) {
          if (memory.source) {
            try {
              const content = await readWorkspaceFile(memory.source.path, workspace)
              memory.sourceReferenceStale = memory.source.contentHash !== null && sourceContentHash(content) !== memory.source.contentHash
            } catch {
              memory.sourceReferenceStale = true
            }
          }
        }
        return json(memories)
      },
      POST: async ({ request }) => {
        const workspace = await requestWorkspaceDir(request)
        const body = await readJson(request)
        const kind = body.kind
        const content = body.content
        const validKinds = new Set<MemoryKind>(['fact', 'preference', 'skill', 'project_context', 'instruction', 'chapter', 'character', 'location', 'style'])
        if (typeof content !== 'string' || !content.trim()) return err(400, 'Memory content is required')
        if (typeof kind !== 'string' || !validKinds.has(kind as MemoryKind)) return err(400, 'Invalid memory kind')

        const config = memoryConfig(process.env, await requestSettings(request, body))
        if (!config.enabled || !config.embeddingUrl || !config.embeddingModel) {
          return err(503, 'Memory embeddings are not configured')
        }
        const embedding = await createMemoryEmbedder(config)(content)
        const memoryId = await withMemoryStore(
          config.databasePath ?? join(DATA_ROOT, 'memory.duckdb'),
          store => saveMemory(store, {
            workspaceKey: workspace,
            sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
            kind: kind as MemoryKind,
            content,
            embedding,
            sourceMessage: typeof body.sourceMessage === 'string' ? body.sourceMessage : null,
          }),
        )
        return json({ memoryId }, 201)
      },
      DELETE: async ({ request }) => {
        const workspace = await requestWorkspaceDir(request)
        const config = memoryConfig(process.env, await requestSettings(request))
        const cleared = await withMemoryStore(
          config.databasePath ?? join(DATA_ROOT, 'memory.duckdb'),
          store => clearMemories(store, { workspaceKey: workspace }),
        )
        return json({ status: 'ok', cleared })
      },
    },
  },
})
