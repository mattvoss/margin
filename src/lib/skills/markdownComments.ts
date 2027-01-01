/**
 * Shared inline-comment grammar for the writing-loop skill.
 *
 * Ports the comment-detection and stripping core of upstream
 * `haowjy/creative-writing-skills` `skills/iceberg-theory/resources/clean_read.py`
 * to TypeScript. Both the editor extension and the `cleanRead` library import
 * the primitives from here, so preserving and stripping comments can never
 * disagree.
 *
 * Supports two comment styles (matching Meridian Flow's clean read):
 *   - HTML comments: `<!-- ... -->` (may span multiple lines; closes at the
 *     first `-->`).
 *   - Obsidian-style: `%% ... %%` (block-level; closes at the first `%%`).
 *
 * Content inside fenced code blocks and inline code spans is passed through
 * untouched by every exported helper. We do not enable arbitrary raw HTML.
 */

export type CommentStyle = 'html' | 'percent'

export interface CommentToken {
  /** Absolute start offset in the original text. */
  start: number
  /** Absolute end offset (exclusive). */
  end: number
  /** The full matched source, delimiters included. */
  raw: string
  /** Comment body without delimiters. */
  inner: string
  style: CommentStyle
}

export interface FenceChunk {
  /** Whether this chunk is inside a fenced code block. */
  code: boolean
  text: string
}

/** Matches `<!-- ... -->` or `%% ... %%`, DOTALL, non-greedy. Same as upstream. */
const OPEN_COMMENT = '<!--'
const CLOSE_HTML = '-->'
const OPEN_PERCENT = '%%'

/** Matches any complete HTML or percent comment, including multi-line. */
export const COMMENT_PATTERN = /<!--[\s\S]*?-->|%%[\s\S]*?%%/g
/** Matches stray/unclosed comment delimiters (HTML only, matching upstream). */
export const STRAY_HTML_PATTERN = /<!--|-->/

function fenceLineStart(line: string): string | null {
  // `^[ \t]{0,3}(`{3,}|~{3,})`, returning the matched delimiter run.
  const m = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)
  return m ? m[1] : null
}

/** Split text into (code, text) chunks on fenced code blocks, mirroring
 * `clean_read._split_fences`. Line endings are preserved. */
function splitLinesKeep(text: string): string[] {
  const parts = text.split(/(\r?\n)/)
  const lines: string[] = []
  for (let i = 0; i < parts.length; i += 2) {
    lines.push(parts[i] + (i + 1 < parts.length ? parts[i + 1] : ''))
  }
  return lines
}

export function splitFences(text: string): FenceChunk[] {
  const chunks: FenceChunk[] = []
  let buf: string[] = []
  let fence: string | null = null

  const flush = (code: boolean) => {
    if (buf.length) chunks.push({ code: fence !== null, text: buf.join('') })
    buf = []
    fence = code ? '' : null
  }

  for (const line of splitLinesKeep(text)) {
    const m = fenceLineStart(line)
    if (fence === null && m) {
      // opening fence
      flush(false) // flush prior non-fence buffer
      buf = [line]
      fence = m
    } else if (fence !== null && m && m.startsWith(fence)) {
      // closing fence: upstream uses m.startsWith(fence) where fence is the
      // opening run, so a longer same-char run still closes.
      buf.push(line)
      chunks.push({ code: true, text: buf.join('') })
      buf = []
      fence = null
    } else {
      buf.push(line)
    }
  }
  flush(fence !== null)
  return chunks
}

/** Strip comments from a single non-code chunk, matching
 * `clean_read._strip_comments` verbatim: replaces comment tokens with a marker,
 * drops lines that held only comments, and left-strips lines that began (after
 * optional indentation) with a comment. */
export function stripCommentChunk(chunk: string): string {
  const MARK = '\u0000'
  const marked = chunk.replace(COMMENT_PATTERN, MARK)
  const out: string[] = []
  for (const line of marked.split('\n')) {
    if (!line.includes(MARK)) {
      out.push(line)
      continue
    }
    if (line.replace(new RegExp(MARK, 'g'), '').trim() === '') {
      // The line held only comments (possibly after indentation).
      continue
    }
    const startsWithComment = line.trimStart().startsWith(MARK)
    // Remove every marker plus preceding horizontal whitespace, same as
    // `re.sub(r"[ \t]*" + MARK, "", line)`.
    // eslint-disable-next-line no-control-regex
    const stripped = line.replace(/[ \t]*\u0000/g, '')
    out.push(startsWithComment ? stripped.replace(/^\s+/, '') : stripped)
  }
  return out.join('\n')
}

/** Fence-aware comment strip over a whole document, matching `clean`. */
export function stripComments(text: string): string {
  const parts = splitFences(text).map((p) =>
    p.code ? p : { code: false, text: stripCommentChunk(p.text) },
  )
  let result = parts.map((p) => p.text).join('')
  result = result.replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '')
  return result + '\n'
}

/** True when any non-code chunk still contains a comment or a stray HTML
 * comment delimiter. Matches `clean_read.has_comments`. */
export function hasComments(text: string): boolean {
  for (const c of splitFences(text)) {
    if (!c.code && (COMMENT_PATTERN.test(c.text) || STRAY_HTML_PATTERN.test(c.text))) {
      return true
    }
  }
  return false
}

// Reset lastIndex because the exported patterns are stateful (`g`).
COMMENT_PATTERN.lastIndex = 0
STRAY_HTML_PATTERN.lastIndex = 0

/** Absolute-offset scan of comments (comments in code blocks excluded), for
 * tooling that needs token positions. */
export function findComments(text: string): CommentToken[] {
  let offset = 0
  const tokens: CommentToken[] = []
  for (const chunk of splitFences(text)) {
    if (chunk.code) {
      offset += chunk.text.length
      continue
    }
    const re = new RegExp(COMMENT_PATTERN.source, 'g')
    let m: RegExpExecArray | null
    while ((m = re.exec(chunk.text)) !== null) {
      const raw = m[0]
      const start = offset + m.index
      const end = start + raw.length
      let inner: string
      let style: CommentStyle
      if (raw.startsWith(OPEN_COMMENT) && raw.endsWith(CLOSE_HTML)) {
        inner = raw.slice(OPEN_COMMENT.length, -CLOSE_HTML.length)
        style = 'html'
      } else {
        inner = raw.slice(OPEN_PERCENT.length, -(OPEN_PERCENT.length))
        style = 'percent'
      }
      tokens.push({ start, end, raw, inner, style })
    }
    offset += chunk.text.length
  }
  return tokens
}
