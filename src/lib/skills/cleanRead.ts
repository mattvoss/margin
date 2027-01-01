/**
 * TypeScript port of upstream
 * `haowjy/creative-writing-skills` `skills/iceberg-theory/resources/clean_read.py`.
 *
 * Produces the clean copy given to blind readers (reader-sim, character-sim),
 * AI-prose checkers, cold readers, POV-limited writer reads, and publishing.
 *
 * Modes (matching the CLI `--mode`):
 *  - `prose` (default): strips HTML `<!-- ... -->` / `%% ... %%` comments,
 *    drops a leading `[Notes](…)` line, and unwraps internal relative Markdown
 *    links ([label](relative/path.md) → label) while keeping images and
 *    `http/https/mailto` links intact.
 *  - `focus`: strips comments only and keeps internal links intact.
 *
 * Text inside fenced code blocks is left alone. Behavior matches the Python
 * implementation exactly; see `markdownComments.ts` for the shared grammar.
 */
import {
  COMMENT_PATTERN,
  STRAY_HTML_PATTERN,
  splitFences,
  stripCommentChunk,
} from './markdownComments'

export type CleanMode = 'prose' | 'focus'

export interface CleanReadOptions {
  mode?: CleanMode
  keepNotesLink?: boolean
}

/** Matches a leading (possibly indented) `[Notes](...)` line, exactly like upstream. */
const NOTES_LINE_RE = /^\s*\[Notes\]\([^)]*\)\s*$/
/** Matches `[label](target)` whose target is not an external scheme. */
const INTERNAL_LINK_RE = /\[([^\]]+)\]\((?!https?:\/\/|mailto:)([^)]+)\)/g

/** Like the Python `(?<!...)` lookbehind but avoids lookbehind (the OXC build
 * pipeline cannot parse lookbehind regexes): the preceding character is
 * inspected so the `!` image marker is never matched away. */
function unwrapInternalLinks(text: string): string {
  let out = ''
  let last = 0
  let m: RegExpExecArray | null
  INTERNAL_LINK_RE.lastIndex = 0
  while ((m = INTERNAL_LINK_RE.exec(text)) !== null) {
    const prev = m.index > 0 ? text[m.index - 1] : ''
    out += text.slice(last, m.index)
    out += prev === '!' ? m[0] : m[1]
    last = m.index + m[0].length
  }
  out += text.slice(last)
  return out
}

/** Port of `clean_read.clean`. */
export function cleanRead(text: string, opts: CleanReadOptions = {}): string {
  const { mode = 'prose', keepNotesLink = false } = opts

  // Strip comments per non-code chunk, mirroring `parts = [(is_code, chunk if
  // is_code else _strip_comments(chunk)) for ...]`.
  const parts = splitFences(text).map((p) =>
    p.code ? p : { code: false, text: stripCommentChunk(p.text) },
  )

  let working = parts
  if (!keepNotesLink && mode === 'prose') {
    working = dropLeadingNotesLine(working)
  }
  if (mode === 'prose') {
    working = working.map((p) =>
      p.code ? p : { code: false, text: unwrapInternalLinks(p.text) },
    )
  }

  let result = working.map((p) => p.text).join('')
  result = result.replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '')
  return result + '\n'
}

/** Port of the notes-link handling in `clean`: drop the first non-empty,
 * non-code line if it is a `[Notes](…)` link. The "dropped" flag flips once
 * either a non-empty non-code line or any code line is seen. */
function dropLeadingNotesLine(parts: Array<{ code: boolean; text: string }>) {
  const out: Array<{ code: boolean; text: string }> = []
  let dropped = false
  for (const p of parts) {
    if (!dropped && !p.code) {
      const lines = p.text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim() === '') continue
        if (NOTES_LINE_RE.test(lines[i])) lines.splice(i, 1)
        dropped = true
        break
      }
      out.push({ code: false, text: lines.join('\n') })
    } else {
      if (!dropped && p.code && p.text.trim() !== '') dropped = true
      out.push(p)
    }
  }
  return out
}

/** Port of `clean_read.has_comments` (the `--check` exit condition). */
export function hasInlineComments(text: string): boolean {
  for (const c of splitFences(text)) {
    if (!c.code && (COMMENT_TEST(c.text) || STRAY_TEST(c.text))) return true
  }
  return false
}

function COMMENT_TEST(chunk: string) {
  COMMENT_PATTERN.lastIndex = 0
  return COMMENT_PATTERN.test(chunk)
}
function STRAY_TEST(chunk: string) {
  STRAY_HTML_PATTERN.lastIndex = 0
  return STRAY_HTML_PATTERN.test(chunk)
}
