/**
 * TypeScript port of upstream
 * `haowjy/creative-writing-skills` `skills/iceberg-theory/resources/comment.py`.
 *
 * Margin comments live as one Markdown file per comment in a `.comments/`
 * folder beside the document, so a Meridian Flow import picks them up. The file
 * format (YAML front matter + an `On [Chapter](path):` line + body + reply
 * blockquotes) is preserved exactly: this module is the single source of truth
 * for both filesystem writes and the AI SDK comment tools.
 */
import { opendir, readFile, writeFile, mkdir, rm, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { sep } from 'node:path'

export const QUOTE_MAX = 400
export const QUOTE_EDGE = 200
export const QUOTE_SEP = ' … '
export const CONTEXT = 32

export interface CommentMeta {
  status: 'open' | 'resolved'
  author: string
  created: string
  quote?: string
  quoteLength?: number
  prefix?: string
  suffix?: string
  tags?: string[]
  authorUserId?: string
  authorThreadId?: string
}

export interface CommentFile {
  /** Absolute or workspace-relative path to the source document. */
  sourcePath: string
  meta: CommentMeta
  chapterLine: string | null
  body: string
  replies: Array<{ author: string; created: string; body: string; attribution?: string }>
}

// ---------------------------------------------------------------------------
// Minimal YAML front matter (subset sufficient for comment files; no nested
// structures, no flow styles). Kept in sync with `yaml.safe_dump` output used by
// comment.py for these scalar/list fields.
// ---------------------------------------------------------------------------

function yamlEscape(value: string): string {
  // Minimal: plain scalars only when they are simple identifiers; everything
  // else is double-quoted (Flow accepts quoted YAML; this stays close enough to
  // yaml.safe_dump for comment-file fields).
  if (value === '') return '""'
  if (/^[A-Za-z0-9_-]+$/.test(value)) return value
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"'
}

export function dumpFrontMatter(meta: CommentMeta): string {
  const order: (keyof CommentMeta)[] = [
    'status',
    'author',
    'created',
    'quote',
    'prefix',
    'suffix',
    'quoteLength',
    'tags',
    'authorUserId',
    'authorThreadId',
  ]
  const lines: string[] = ['---']
  for (const k of order) {
    const v = meta[k]
    if (v === undefined || v === null) continue
    if (k === 'tags') {
      const arr = v as unknown as string[]
      if (arr.length === 0) {
        lines.push('tags: []')
      } else {
        lines.push('tags:')
        for (const item of arr) lines.push(`  - ${yamlEscape(item)}`)
      }
      continue
    }
    if (k === 'quoteLength') {
      lines.push(`quoteLength: ${v}`)
      continue
    }
    lines.push(`${k}: ${yamlEscape(v as string)}`)
  }
  lines.push('---')
  return lines.join('\n') + '\n'
}

function parseScalar(raw: string): string | number | string[] | undefined {
  if (/^\d+$/.test(raw)) return Number(raw)
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1).replace(/\\n/g, '\n').replace(/\\\\/g, '\\').replace(/\\"/g, '"').replace(/\\'/g, "'")
  }
  if (raw === '[]') return []
  return raw
}

export function parseFrontMatter(source: string): { meta: CommentMeta; body: string } {
  if (!source.startsWith('---\n')) return { meta: {} as CommentMeta, body: source }
  const end = source.indexOf('\n---\n', 4)
  if (end === -1) return { meta: {} as CommentMeta, body: source }
  const yaml = source.slice(4, end)
  const rest = source.slice(end + 5)
  const meta: Record<string, unknown> = {}
  let i = 0
  const lines = yaml.split('\n')
  while (i < lines.length) {
    const line = lines[i]
    const m = /^([A-Za-z]+):\s?(.*)$/.exec(line)
    if (m) {
      const key = m[1]
      const val = m[2]
      if (val === '') {
        // could be a block list
        const items: string[] = []
        let j = i + 1
        while (j < lines.length && /^\s+- /.test(lines[j])) {
          items.push(lines[j].replace(/^\s+- /, ''))
          j++
        }
        meta[key] = items
        i = j
        continue
      }
      meta[key] = parseScalar(val)
      i++
      continue
    }
    i++
  }
  return { meta: meta as unknown as CommentMeta, body: rest }
}

// ---------------------------------------------------------------------------
// Domain logic ported from comment.py
// ---------------------------------------------------------------------------

const REPLY_RE = /^> \*\*(.+?)\*\* · (\d{4}-\d{2}-\d{2}\S*)/m

export function commentSlug(body: string, taken: Set<string>): string {
  const plain = body.replace(/[*_`#()><]/g, ' ').replace(/[[\]]/g, ' ')
  const normalized = Array.from(plain.normalize('NFKD'))
    .filter((c) => !/\p{M}/u.test(c))
    .join('')
    .toLowerCase()
  const words = normalized.match(/[a-z0-9]+/g) || []
  const base = words.slice(0, 4).join('-').slice(0, 80).replace(/-+$/, '') || 'comment'
  if (!taken.has(base)) return base
  for (let i = 1; i < 36 ** 4; i++) {
    const candidate = `${base}-${base36(i).padStart(4, '0')}`
    if (!taken.has(candidate)) return candidate
  }
  throw new Error(`No free comment slug for ${base}`)
}

function base36(n: number): string {
  const digits = '0123456789abcdefghijklmnopqrstuvwxyz'
  let out = ''
  let num = n
  while (num) {
    const r = num % 36
    num = Math.floor(num / 36)
    out = digits[r] + out
  }
  return out || '0'
}

export function boundQuote(passage: string): { quote: string; quoteLength?: number } {
  if (passage.length <= QUOTE_MAX) return { quote: passage }
  return {
    quote: passage.slice(0, QUOTE_EDGE) + QUOTE_SEP + passage.slice(-QUOTE_EDGE),
    quoteLength: passage.length,
  }
}

export function mdLabel(text: string): string {
  return text.replace(/\\|[[\]]/g, (m) => `\\${m}`)
}

export function formatReply(
  author: string,
  created: string,
  body: string,
  user_id?: string,
  thread_id?: string,
): string {
  const name = (author || '').split(/\s+/).join(' ').replace(/\\|[[\]{}]|[*_<>`~&!|>/@%]/g, (m) => `\\${m}`)
  const attribution = user_id || (thread_id ? `authorThreadId: ${thread_id}` : undefined)
  const header = `> **${name}** · ${created}` + (attribution ? ` · ${attribution}` : '')
  const trimmed = body.trim()
  if (!trimmed) return header
  const lines = trimmed.split('\n')
  return [header, '>', ...lines.map((l) => (l === '' ? '>' : `> ${l}`))].join('\n')
}

export interface NowProvider {
  (): string
}
export function utcNow(): string {
  const d = new Date()
  return new Date(d.getTime() - d.getTimezoneOffset()).toISOString().replace('.000Z', 'Z')
}

export interface AddCommentOptions {
  chapterPath: string
  body: string
  quote?: string
  occurrence?: number
  tags?: string[]
  author?: string
  userId?: string
  threadId?: string
  now?: NowProvider
}

export interface CommentSummary {
  slug: string
  path: string
  status: 'open' | 'resolved'
  author: string
  created: string
  chapter: { label: string; href: string } | null
  quote?: string
  tags: string[]
  preview: string
  replies: number
}

function commentsDir(chapterPath: string): string {
  const p = resolve(chapterPath)
  return join(p, '..', '.comments')
}

export async function addComment(opts: AddCommentOptions): Promise<string> {
  const chapterPath = resolve(opts.chapterPath)
  const text = await readFile(chapterPath, 'utf8')
  let body = opts.body
  if (body === '-') body = await readStdin()
  body = body.trim()
  if (!body) throw new Error('Empty comment body')

  const meta: CommentMeta = {
    status: 'open',
    author: opts.author || '',
    created: (opts.now || utcNow)(),
  }
  if (opts.userId) meta.authorUserId = opts.userId
  if (opts.threadId) meta.authorThreadId = opts.threadId

  if (opts.quote) {
    const start = locate(text, opts.quote, opts.occurrence)
    const end = start + opts.quote.length
    const lineStart = text.lastIndexOf('\n', start) + 1
    let lineEnd = text.indexOf('\n', end)
    lineEnd = lineEnd === -1 ? text.length : lineEnd
    Object.assign(meta, boundQuote(opts.quote))
    const prefix = text.slice(lineStart, start).slice(-CONTEXT)
    const suffix = text.slice(end, lineEnd).slice(0, CONTEXT)
    if (prefix) meta.prefix = prefix
    if (suffix) meta.suffix = suffix
  }
  meta.tags = opts.tags && opts.tags.length ? opts.tags : []

  const folder = commentsDir(chapterPath)
  await mkdir(folder, { recursive: true })
  const taken = new Set<string>()
  for await (const entry of await opendir(folder)) {
    if (entry.isFile() && entry.name.endsWith('.md')) taken.add(entry.name.slice(0, -3))
  }
  const slug = commentSlug(body, taken)
  const href = relative(folder, chapterPath).split(sep).join('/')
  // chapter_label: first # heading, else stem
  const heading = text.match(/^#\s+(.+?)\s*#*\s*$/m)
  const label = (heading ? heading[1].trim() : chapterPath.replace(/.*\//, '').replace(/\.[^/.]+$/, ''))
  const opening = `On [${mdLabel(label)}](${encodeURI(href)}):`
  const path = join(folder, `${slug}.md`)
  const content = `${dumpFrontMatter(meta)}\n${opening}\n\n${body}\n`
  await writeFile(path, content, 'utf8')
  return path
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => (data += chunk))
    process.stdin.on('end', () => resolve(data))
    process.stdin.on('error', reject)
  })
}

export function locate(text: string, passage: string, occurrence?: number): number {
  const escaped = passage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(escaped, 'g')
  const starts: number[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) starts.push(m.index)
  if (starts.length === 0) throw new Error('Quote not found in the chapter. Copy it exactly (inline comments count as text).')
  if (occurrence === undefined) {
    if (starts.length > 1) throw new Error(`Quote appears ${starts.length} times; pass an occurrence or quote more text.`)
    return starts[0]
  }
  if (!(1 <= occurrence && occurrence <= starts.length)) throw new Error(`occurrence must be 1..${starts.length}`)
  return starts[occurrence - 1]
}

export async function listComments(root: string): Promise<CommentSummary[]> {
  const rows: CommentSummary[] = []
  for await (const file of walkCommentFiles(resolve(root))) {
    rows.push(await summary(file))
  }
  return rows
}

async function* walkCommentFiles(root: string): AsyncGenerator<string> {
  // Recursively walk for `.comments/<name>.md` files (matches comment.py's
  // `root.rglob(".comments/*.md")`).
  let entries: Array<{ name: string; isDirectory: boolean; namePath: string }>
  try {
    entries = await recursiveList(resolve(root))
  } catch {
    return
  }
  for (const e of entries) {
    if (e.isDirectory && e.namePath.endsWith('.comments')) {
      const dirPath = join(root, e.namePath)
      for await (const entry of await opendir(dirPath)) {
        if (entry.isFile() && entry.name.endsWith('.md') && !entry.name.includes('.git')) {
          yield join(dirPath, entry.name)
        }
      }
    }
  }
}

interface ListEntry {
  name: string
  isDirectory: boolean
  namePath: string
}

async function recursiveList(root: string): Promise<ListEntry[]> {
  const out: ListEntry[] = []
  async function walk(base: string, rel: string) {
    let dir: AsyncIterable<{ name: string; isDirectory(): boolean }>
    try {
      dir = await opendir(base)
    } catch {
      return
    }
    for await (const entry of dir) {
      if (entry.name.startsWith('.git')) continue
      const relPath = rel ? `${rel}/${entry.name}` : entry.name
      const isDir = entry.isDirectory()
      out.push({ name: entry.name, isDirectory: isDir, namePath: relPath })
      if (isDir) await walk(join(base, entry.name), relPath)
    }
  }
  await walk(root, '')
  return out
}

export async function summary(path: string): Promise<CommentSummary> {
  const source = await readFile(path, 'utf8')
  const { meta, body } = parseFrontMatter(source)
  const lines = body.trim().split('\n')
  let chapter: CommentSummary['chapter'] = null
  if (lines.length && lines[0].trim()) {
    const m = /^On \[(.*?)\]\(([^)]*)\):\s*$/s.exec(lines[0])
    if (m) {
      chapter = { label: m[1], href: m[2] }
      lines.shift()
    }
  }
  const rest = lines.join('\n')
  const replyMatch = rest.search(new RegExp(REPLY_RE.source, REPLY_RE.flags))
  const opening = replyMatch >= 0 ? rest.slice(0, replyMatch) : rest
  return {
    slug: path.replace(/.*\//, '').replace(/\.[^/.]+$/, ''),
    path,
    status: meta.status === 'resolved' ? 'resolved' : 'open',
    author: meta.author,
    created: String(meta.created),
    chapter,
    quote: meta.quote,
    tags: meta.tags ?? [],
    preview: opening.split(/\s+/).join(' ').slice(0, 200),
    replies: countReplies(rest),
  }
}

function countReplies(rest: string): number {
  const re = new RegExp(REPLY_RE.source, REPLY_RE.flags + 'g')
  let n = 0
  while (re.exec(rest) !== null) n++
  return n
}

export async function showComment(slug: string, root: string): Promise<string> {
  const path = await findComment(slug, root)
  return readFile(path, 'utf8')
}

async function findComment(slug: string, root: string): Promise<string> {
  const direct = resolve(slug)
  try {
    const st = await stat(direct)
    if (st.isFile()) return direct
  } catch {
      // direct path does not exist; search by slug
    }
  const matches = (await listComments(root)).map((s) => s.path).filter((p) => p.replace(/.*\//, '').replace(/\.[^/.]+$/, '') === slug)
  if (matches.length === 0) throw new Error(`No comment '${slug}' under ${root}`)
  if (matches.length > 1) throw new Error('Several comments share that slug; pass the file path:\n' + matches.join('\n'))
  return matches[0]
}

export async function replyComment(
  slug: string,
  root: string,
  opts: { body: string; author?: string; userId?: string; threadId?: string; now?: NowProvider },
): Promise<string> {
  const path = await findComment(slug, root)
  const source = (await readFile(path, 'utf8')).replace(/\n+$/, '')
  let body = opts.body
  if (body === '-') body = await readStdin()
  const reply = formatReply(opts.author || '', (opts.now || utcNow)(), body.trim(), opts.userId, opts.threadId)
  await writeFile(path, `${source}\n\n${reply}\n`, 'utf8')
  return path
}

export async function setStatus(slug: string, root: string, status: 'open' | 'resolved'): Promise<string> {
  const path = await findComment(slug, root)
  const { meta, body } = parseFrontMatter(await readFile(path, 'utf8'))
  meta.status = status
  await writeFile(path, dumpFrontMatter(meta) + body, 'utf8')
  return path
}

export async function deleteComment(slug: string, root: string): Promise<void> {
  const path = await findComment(slug, root)
  await rm(path, { force: true })
}
