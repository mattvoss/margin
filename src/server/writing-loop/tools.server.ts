/**
 * AI SDK tools for Writing Loop agents. All writes are scoped to a single
 * loop's `.work/` tree; reads of the live workspace are read-only and never reach
 * `.work/` or hidden paths. Ported skill libraries are exposed as tools so agents
 * call functions instead of shelling out to Python.
 */
import { tool, type Tool } from 'ai'
import { z } from 'zod'
import { dirname, join, resolve } from 'node:path'
import { mkdir, opendir, readFile, stat, writeFile } from 'node:fs/promises'
import { cleanRead } from '../../lib/skills/cleanRead'
import { listComments, addComment, replyComment, setStatus } from '../../lib/skills/marginComments'
import { extractProseText } from '../../lib/skills/aiCheck'
import { styleStats } from '../../lib/skills/styleStats'
import type { ArtifactType } from './types'

const MAX_FILE_BYTES = 2_000_000
const SOURCE_EXTENSIONS = /\.(md|markdown|txt|text)$/i

export interface LoopToolDeps {
  workspaceDir: string
  loopId: string
  sourceRelPath: string
  artifactType: ArtifactType
  draftText: string
  snapshotText?: string
}

function relError(path: string): string {
  return `Path "${path}" resolves outside the allowed location.`
}

/** Resolve a workspace-relative path to an absolute one, refusing traversal. */
export function resolveWorkspaceFile(workspaceDir: string, relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/')
  if (!normalized || normalized.split('/').some((part) => part.startsWith('.'))) {
    throw new Error('Hidden workspace paths are not available to loop agents.')
  }

  const abs = resolve(workspaceDir, relPath)
  const root = resolve(workspaceDir)
  if (!(abs === root || abs.startsWith(root + '/'))) throw new Error(relError(relPath))
  return abs
}

/** Resolve a draft or note path under the corresponding directory for this loop. */
export function resolveWorkPath(deps: LoopToolDeps, area: 'drafts' | 'loops', relPath: string): string {
  const base = resolve(deps.workspaceDir, '.work')
  const ownedRoot = resolve(base, area, deps.loopId)
  const abs = resolve(ownedRoot, relPath)
  if (!(abs.startsWith(ownedRoot + '/') && abs !== ownedRoot)) throw new Error(relError(relPath))
  return abs
}

export function draftPathFor(deps: LoopToolDeps, relPath: string): string {
  return resolveWorkPath(deps, 'drafts', relPath)
}

export interface LoopTools {
  set_needs_input: Tool
  read_clean: Tool
  read_workspace_file: Tool
  search_workspace: Tool
  list_comments: Tool
  add_comment: Tool
  reply_comment: Tool
  resolve_comment: Tool
  write_draft: Tool
  read_draft: Tool
  write_work_note: Tool
  style_stats: Tool
  ai_check: Tool
}

export function loopTools(deps: LoopToolDeps): LoopTools {
  const readWorkspaceRelative = async (relPath: string): Promise<string> => {
    const abs = resolveWorkspaceFile(deps.workspaceDir, relPath)
    const st = await stat(abs).catch(() => null)
    if (!st || !st.isFile()) throw new Error(`Not a file: ${relPath}`)
    if (st.size > MAX_FILE_BYTES) throw new Error(`File too large: ${relPath}`)
    return readFile(abs, 'utf8')
  }

  const writeUnderWork = async (relWithinWork: string, content: string): Promise<string> => {
    const [area, ...segments] = relWithinWork.split('/')
    if (area !== 'drafts' && area !== 'loops') throw new Error(relError(relWithinWork))
    const loopId = segments.shift()
    if (loopId !== deps.loopId) throw new Error(relError(relWithinWork))
    const abs = resolveWorkPath(deps, area, segments.join('/'))
    await mkdir(dirname(abs), { recursive: true })
    await writeFile(abs, content, 'utf8')
    return abs
  }

  const listWorkspaceMarkdown = async (): Promise<string[]> => {
    const out: string[] = []
    const walk = async (dir: string, rel: string) => {
      let entries
      try {
        entries = await opendir(dir)
      } catch {
        return
      }
      for await (const e of entries) {
        if (e.name.startsWith('.')) continue
        const full = join(dir, e.name)
        const r = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) {
          if (e.name === '.work' || e.name === 'outputs' || e.name === 'node_modules') continue
          await walk(full, r)
        } else if (SOURCE_EXTENSIONS.test(e.name)) {
          out.push(r)
        }
      }
    }
    await walk(deps.workspaceDir, '')
    return out
  }

  return {
    set_needs_input: tool({
      description: 'Pause the writing loop for a material author decision. Use this only when the unresolved choice changes confirmed story direction or canon.',
      inputSchema: z.object({ question: z.string().min(1), options: z.array(z.string()).default([]), blocking: z.boolean().default(true) }),
      execute: async ({ question, options, blocking }) => ({ status: 'needs_input', question, options, blocking }),
    }),
    read_clean: tool({
      description: 'Clean copy of a workspace Markdown file for blind reads (strips inline comments; in prose mode also unwraps relative links).',
      inputSchema: z.object({ path: z.string().describe('Workspace-relative path to read and clean.'), mode: z.enum(['prose', 'focus']).default('prose') }),
      execute: async ({ path, mode }) => ({ text: cleanRead(await readWorkspaceRelative(path), { mode }) }),
    }),
    read_workspace_file: tool({
      description: 'Read a workspace Markdown file verbatim. Cannot read `.work/` or hidden paths.',
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path }) => ({ path, text: await readWorkspaceRelative(path) }),
    }),
    search_workspace: tool({
      description: 'Literal (case-insensitive) or regex search across workspace Markdown text; never searches `.work/`. Returns limited matches with source paths and context snippets.',
      inputSchema: z.object({ query: z.string(), isRegex: z.boolean().optional(), limit: z.number().int().max(50).default(12) }),
      execute: async ({ query, isRegex, limit }) => {
        let needle: RegExp
        try {
          needle = isRegex ? new RegExp(query, 'i') : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
        } catch {
          return { matches: [], error: 'Invalid regular expression' }
        }
        const matches: Array<{ path: string; snippet: string }> = []
        for (const file of await listWorkspaceMarkdown()) {
          if (matches.length >= limit) break
          const text = await readFile(join(deps.workspaceDir, file), 'utf8').catch(() => '')
          const idx = text.search(needle)
          if (idx >= 0) {
            const start = Math.max(0, idx - 40)
            const end = Math.min(text.length, idx + 80)
            matches.push({ path: file, snippet: text.slice(start, end).replace(/\n/g, ' ') })
          }
        }
        return { matches }
      },
    }),
    list_comments: tool({
      description: 'List margin comments under the workspace `.comments/` tree.',
      inputSchema: z.object({ root: z.string().optional(), status: z.enum(['open', 'resolved', 'all']).default('open') }),
      execute: async ({ root, status }) => {
        const rows = await listComments(root ?? deps.workspaceDir)
        const filtered = status === 'all' ? rows : rows.filter((r) => r.status === status)
        return { comments: filtered.map((r) => ({ slug: r.slug, status: r.status, quote: r.quote, preview: r.preview, replies: r.replies })) }
      },
    }),
    add_comment: tool({
      description: 'Add a margin comment anchored to a quote in the source document.',
      inputSchema: z.object({ body: z.string(), quote: z.string().optional(), occurrence: z.number().int().positive().optional(), tags: z.array(z.string()).optional(), author: z.string().optional() }),
      execute: async (args) => {
        const path = await addComment({ chapterPath: join(deps.workspaceDir, deps.sourceRelPath), body: args.body, quote: args.quote, occurrence: args.occurrence, tags: args.tags, author: args.author })
        return { path }
      },
    }),
    reply_comment: tool({
      description: 'Reply to a margin comment by slug.',
      inputSchema: z.object({ slug: z.string(), body: z.string(), author: z.string().optional() }),
      execute: async ({ slug, body, author }) => ({ path: await replyComment(slug, deps.workspaceDir, { body, author }) }),
    }),
    resolve_comment: tool({
      description: 'Resolve or reopen a margin comment by slug.',
      inputSchema: z.object({ slug: z.string(), status: z.enum(['resolved', 'open']) }),
      execute: async ({ slug, status }) => ({ path: await setStatus(slug, deps.workspaceDir, status) }),
    }),
    write_draft: tool({
      description: 'Write to the loop\'s draft tree only (`.work/drafts/<loopId>/...`). Never writes the live document.',
      inputSchema: z.object({ path: z.string().describe('Workspace-relative draft path'), content: z.string() }),
      execute: async ({ path, content }) => ({ path: await writeUnderWork(join('drafts', deps.loopId, path), content) }),
    }),
    read_draft: tool({
      description: 'Read a file from the loop\'s draft tree.',
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path }) => {
        const abs = draftPathFor(deps, path)
        const text = await readFile(abs, 'utf8')
        return { path, text }
      },
    }),
    write_work_note: tool({
      description: 'Write a working note under `.work/loops/<loopId>/...`.',
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      execute: async ({ path, content }) => ({ path: await writeUnderWork(join('loops', deps.loopId, path), content) }),
    }),
    style_stats: tool({
      description: 'Lightweight prose-style metrics (word/sentence/paragraph counts, lexical diversity).',
      inputSchema: z.object({ text: z.string(), topWords: z.number().int().positive().optional() }),
      execute: async ({ text, topWords }) => ({ stats: styleStats(text, { topWords: topWords ?? 10 }) }),
    }),
    ai_check: tool({
      description: 'Deterministic prose extraction + AI-cadence check. Returns prose metrics; scoring is unavailable unless a local MELD backend is configured.',
      inputSchema: z.object({ text: z.string() }),
      execute: async ({ text }) => ({ result: extractProseText(text) }),
    }),
  }
}
