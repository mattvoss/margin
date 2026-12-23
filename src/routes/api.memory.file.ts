import { createFileRoute } from '@tanstack/react-router'
import { join } from 'node:path'
import { err, json, readJson } from '../server/http.server'
import {
  createMemoryEmbedder,
  memoryConfig,
  replaceSourceMemories,
  withMemoryStore,
  type EmbeddedMemoryCandidate,
} from '../server/memory.server'
import { extractFileMemories, memoryKindForFile } from '../server/memory-extraction.server'
import { sourceReferenceFor } from '../server/memory-references.server'
import { DATA_ROOT } from '../server/env.server'
import { requestSettings, requestWorkspaceDir } from '../server/storage.server'

export const Route = createFileRoute('/api/memory/file')({
  server: { handlers: { POST: async ({ request }) => {
    const body = await readJson(request)
    if (typeof body.path !== 'string' || typeof body.content !== 'string') return err(400, 'File path and content are required')
    const path = body.path
    const content = body.content
    const kind = memoryKindForFile(path)
    if (!kind) return json({ saved: 0, ignored: true })
    const settings = await requestSettings(request)
    const config = memoryConfig(process.env, settings)
    if (!config.enabled || !config.extractionEnabled || !config.embeddingUrl || !config.embeddingModel) return json({ saved: 0, disabled: true })
    const workspace = await requestWorkspaceDir(request)
    const databasePath = config.databasePath ?? join(DATA_ROOT, 'memory.duckdb')

    // Extract and embed before touching the store: a provider failure can never
    // archive the file's existing memories, and the DuckDB write lock is held
    // only for the short transactional replace below.
    let candidates: EmbeddedMemoryCandidate[]
    try {
      const extracted = await extractFileMemories({ path, content, settings: settings as never })
      if (extracted.length === 0) {
        // A blank or unusable extraction must not erase what is already stored.
        return json({ saved: 0, kind })
      }
      const embed = createMemoryEmbedder(config)
      candidates = []
      for (const candidate of extracted) {
        candidates.push({
          kind: candidate.kind,
          content: candidate.content,
          embedding: await embed(candidate.content),
          source: sourceReferenceFor(path, content, candidate.content),
        })
      }
    } catch (error) {
      console.warn('File memory extraction failed:', error)
      return err(503, 'File memory extraction failed')
    }

    try {
      const saved = await withMemoryStore(databasePath, store => replaceSourceMemories(store, {
        workspaceKey: workspace,
        sourceMessage: `file:${path}`,
        candidates,
      }), { recoverOnCorruption: true })
      return json({ saved, kind })
    } catch (error) {
      console.warn('File memory storage failed:', error)
      return err(503, 'File memory storage failed')
    }
  } } },
})
