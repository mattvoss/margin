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
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cleanRead } from '../../lib/skills/cleanRead'
import { listComments, addComment, replyComment, setStatus } from '../../lib/skills/marginComments'
import { extractProseText } from '../../lib/skills/aiCheck'
import { styleStats } from '../../lib/skills/styleStats'
import { createSearchRagTool, type RagToolContext } from '../rag-tool.server'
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
  /** RAG context backing `search_workspace_memory`. The tool is only registered
   * when this is present, so callers that supply it must also ensure the writer
   * role is the only consumer. */
  rag?: RagToolContext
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
  find_workspace_files: Tool
  search_workspace: Tool
  rg_search: Tool
  list_comments: Tool
  add_comment: Tool
  reply_comment: Tool
  resolve_comment: Tool
  write_draft: Tool
  read_draft: Tool
  write_work_note: Tool
  style_stats: Tool
  ai_check: Tool
  search_workspace_memory?: Tool
}

export function loopTools(deps: LoopToolDeps): LoopTools {
  const readWorkspaceRelative = async (relPath: string): Promise<{ text?: string; error?: string; suggestions?: string[] }> => {
    const abs = resolveWorkspaceFile(deps.workspaceDir, relPath)
    const st = await stat(abs).catch(() => null)

    if (!st) {
      const allFiles = await listWorkspaceFiles()
      const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
      const target = normalize(relPath)
      const suggestions = allFiles
        .filter((f) => {
          const normF = normalize(f)
          return normF.includes(target) || target.includes(normF)
        })
        .slice(0, 5)
      return { error: `File not found: ${relPath}`, suggestions }
    }

    if (!st.isFile()) {
      return { error: `Path is a directory, not a file: ${relPath}` }
    }

    if (st.size > MAX_FILE_BYTES) {
      return { error: `File too large: ${relPath}` }
    }

    return { text: await readFile(abs, 'utf8') }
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

  const listWorkspaceFiles = async (extensions?: RegExp): Promise<string[]> => {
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
        } else if (!extensions || extensions.test(e.name)) {
          out.push(r)
        }
      }
    }
    await walk(deps.workspaceDir, '')
    return out
  }

  const execRipgrep = promisify(execFile)

  return {
    set_needs_input: tool({
      description: 'Pause the writing loop for a material author decision. Use this only when the unresolved choice changes confirmed story direction or canon.',
      inputSchema: z.object({ question: z.string().min(1), options: z.array(z.string()).default([]), blocking: z.boolean().default(true) }),
      execute: async ({ question, options, blocking }) => ({ status: 'needs_input', question, options, blocking }),
    }),
    read_clean: tool({
      description: 'Clean copy of a workspace Markdown file for blind reads (strips inline comments; in prose mode also unwraps relative links).',
      inputSchema: z.object({ path: z.string().describe('Workspace-relative path to read and clean.'), mode: z.enum(['prose', 'focus']).default('prose') }),
      execute: async ({ path, mode }) => {
        const res = await readWorkspaceRelative(path)
        if (res.error) return { error: res.error, suggestions: res.suggestions }
        return { text: cleanRead(res.text!, { mode }) }
      },
    }),
    read_workspace_file: tool({
      description: 'Read a workspace Markdown file verbatim. Cannot read `.work/` or hidden paths.',
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path }) => {
        const res = await readWorkspaceRelative(path)
        if (res.error) return { error: res.error, suggestions: res.suggestions }
        return { path, text: res.text! }
      },
    }),
    find_workspace_files: tool({
      description: 'Find files in the workspace matching a name or glob pattern. Excludes .work/, outputs/, and node_modules/.',
      inputSchema: z.object({ pattern: z.string(), limit: z.number().int().min(1).max(200).default(50) }),
      execute: async ({ pattern, limit }) => {
        const files = await listWorkspaceFiles()
        const matches = files.filter((f) => f.toLowerCase().includes(pattern.toLowerCase())).slice(0, limit)
        return { matches }
      },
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
        for (const file of await listWorkspaceFiles(SOURCE_EXTENSIONS)) {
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
    rg_search: tool({
      description: 'Fast content search using ripgrep. Excludes .work/, outputs/, and node_modules/. Use for large-scale continuity checks.',
      inputSchema: z.object({ query: z.string(), isRegex: z.boolean().optional(), limit: z.number().int().min(1).max(100).default(20) }),
      execute: async ({ query, isRegex, limit }) => {
        const args = ['--no-config', '--line-number', '--no-heading', '-m', `${limit}`, '--glob', '!.work/**', '--glob', '!outputs/**', '--glob', '!node_modules/**']
        if (!isRegex) args.push('-F')
        args.push(query)
        args.push('.')

        try {
          const { stdout } = await execRipgrep('rg', args, { timeout: 5000, cwd: deps.workspaceDir })
          if (stdout.length > 65536) {
            return { results: stdout.slice(0, 65536), truncated: true, message: 'Output capped at 64KB' }
          }
          return { results: stdout }
        } catch (e: unknown) {
          console.error('rg_search error:', e)
          const code = e instanceof Error && 'code' in e ? (e as { code: string }).code : undefined
          if (code === 'ENOENT') return { error: 'ripgrep not installed', fallback: 'search_workspace' }
          return { error: e instanceof Error ? e.message : String(e) }
        }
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

/** The full set of loop tools, with the temporal search tool registered only
 * when a RAG context was supplied and RAG is enabled. Role scoping (writer only)
 * is enforced by the caller via `toolsForRole`; this function only controls
 * presence. */
export function loopToolsWithRag(deps: LoopToolDeps): Record<string, unknown> {
  const tools = loopTools(deps)
  if (!deps.rag || !deps.rag.config.enabled) return tools as unknown as Record<string, unknown>
  return { ...(tools as unknown as Record<string, unknown>), search_workspace_memory: createSearchRagTool(deps.rag, deps.rag.plannerEndpoint ?? undefined) }
}