/**
 * TypeScript port of the deterministic prose-extraction and reporting shape of
 * upstream `haowjy/creative-writing-skills` `plugin/claude/skills/ai-checker/
 * scripts/ai_check.py`.
 *
 * The model scoring itself (MELD) is a Python/torch backend and is NOT ported:
 * it lives behind a `ProseCheckBackend` interface and is optional. When no
 * backend is configured, `aiCheck` returns prose extraction + an `unavailable`
 * signal and the loop continues — exactly as the skill prescribes for ephemeral
 * or unconfigured environments.
 */

export interface Paragraph {
  /** 1-based starting line number in the source. */
  line: number
  /** Cleaned prose text (inline Markdown stripped to plain words). */
  text: string
  /** Word count of the cleaned text. */
  words: number
}

export interface ProseCheckResult {
  proseWords: number
  paragraphCount: number
  qualifyingParagraphs: number
  paragraphs: Paragraph[]
  shortInputWarning: boolean
}

/** Optional local backend; returns undefined/unavailable when absent. */
export interface ProseCheckBackend {
  readonly name: string
  readonly ready: boolean
  /** Exit code semantics: 0 ok, 2 missing env/weights. */
  missingModules(): string[]
  score(text: string): { p_ai: number; score: number; flagged: boolean; truncated?: boolean } | undefined
  flaggedPhrases(text: string): string[]
}

export const MIN_WORDS_DEFAULT = 40

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/
const HTML_COMMENT_RE = /<!--.*?-->/g
const DETAILS_RE = /<details\b[^>]*>[\s\S]*?<\/details>/gi
const SUMMARY_RE = /<summary\b[^>]*>[\s\S]*?<\/summary>/gi
const FENCE_START_RE = /^\s*(`{3,}|~{3,})/
const HEADING_RE = /^\s*#{1,6}\s+/
const HR_RE = /^\s*(?:[-*_]\s*){3,}$/
const TABLE_RE = /^\s*\|/
const IMAGE_ONLY_RE = /^\s*!\[[^\]]*\]\([^)]*\)\s*$/
const LINK_REF_RE = /^\s*\[[^\]]+\]:\s+\S+/
const HTML_ONLY_RE = /^\s*<\/?[a-zA-Z][^>]*>\s*$/
const INLINE_IMAGE_RE = /!\[[^\]]*\]\([^)]+\)/g
const MD_LINK_RE = /\[([^\]]+)\]\([^)]+\)/g
const INLINE_CODE_RE = /`([^`]+)`/g
const EMPHASIS_RE = /(\*{2}|__)(.+?)\1/g
// Strips standalone emphasis without a lookbehind (OXC cannot parse `(?<!…)`).
const ITALIC_RE = /(\*|_)((?:\*[^*]|_*[^*_])+)\1/g
const BLOCKQUOTE_PREFIX_RE = /^\s*> ?/
const LIST_PREFIX_RE = /^\s*(?:[-*+]|\d+\.)\s+/
const WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g

function blankPreserving(match: string): string {
  return '\n'.repeat(match.split('\n').length - 1)
}

function cleanInlineMarkdown(text: string): string {
  text = text.replace(INLINE_IMAGE_RE, '')
  text = text.replace(MD_LINK_RE, '$1')
  text = text.replace(INLINE_CODE_RE, '$1')
  text = text.replace(EMPHASIS_RE, '$2')
  text = text.replace(ITALIC_RE, '$2')
  return text.replace(/\s+/g, ' ').trim()
}

function replaceKeepNewlines(re: RegExp, value: string, replacement: (m: string) => string): string {
  return value.replace(re, (m) => replacement(m))
}

/** Port of `extract_prose` — splits prose into paragraphs with 1-based lines. */
export function extractProse(raw: string, opts: { includeDetails?: boolean } = {}): Paragraph[] {
  let text = replaceKeepNewlines(FRONTMATTER_RE, raw, blankPreserving)
  text = replaceKeepNewlines(HTML_COMMENT_RE, text, blankPreserving)
  if (!opts.includeDetails) {
    text = replaceKeepNewlines(DETAILS_RE, text, blankPreserving)
  } else {
    text = replaceKeepNewlines(SUMMARY_RE, text, blankPreserving)
  }

  const paragraphs: Paragraph[] = []
  let buf: string[] = []
  let startLine: number | null = null
  let inFence: string | null = null

  const flush = () => {
    if (buf.length === 0 || startLine == null) {
      buf = []
      startLine = null
      return
    }
    const cleaned = cleanInlineMarkdown(buf.join(' '))
    if (cleaned) {
      const words = (cleaned.match(WORD_RE) || []).length
      if (words > 0) paragraphs.push({ line: startLine, text: cleaned, words })
    }
    buf = []
    startLine = null
  }

  const lines = text.split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx++) {
    const lineno = idx + 1
    const line = lines[idx]
    const fenceMatch = FENCE_START_RE.exec(line)
    if (inFence) {
      if (fenceMatch && fenceMatch[1][0] === inFence[0] && fenceMatch[1].length >= inFence.length) {
        inFence = null
      }
      continue
    }
    if (fenceMatch) {
      flush()
      inFence = fenceMatch[1]
      continue
    }

    const stripped = line.trim()
    if (!stripped) {
      flush()
      continue
    }
    if (HEADING_RE.test(line) || HR_RE.test(line) || TABLE_RE.test(line) || IMAGE_ONLY_RE.test(line) || LINK_REF_RE.test(line) || HTML_ONLY_RE.test(line)) {
      flush()
      continue
    }

    let proseLine = line.replace(BLOCKQUOTE_PREFIX_RE, '')
    if (LIST_PREFIX_RE.test(proseLine)) {
      flush()
      proseLine = proseLine.replace(LIST_PREFIX_RE, '')
    }
    proseLine = proseLine.trim()
    if (!proseLine) {
      flush()
      continue
    }
    if (startLine == null) startLine = lineno
    buf.push(proseLine)
  }
  flush()
  return paragraphs
}

export function extractProseText(raw: string, opts: { includeDetails?: boolean } = {}): ProseCheckResult {
  const paragraphs = extractProse(raw, opts)
  const proseWords = paragraphs.reduce((sum, p) => sum + p.words, 0)
  const qualifying = paragraphs.filter((p) => p.words >= MIN_WORDS_DEFAULT).length
  return {
    proseWords,
    paragraphCount: paragraphs.length,
    qualifyingParagraphs: qualifying,
    paragraphs,
    shortInputWarning: 0 < proseWords && proseWords < 100,
  }
}

export function snippet(text: string, width = 96): string {
  const oneLine = text.split(/\s+/).join(' ')
  if (oneLine.length <= width) return oneLine
  return oneLine.slice(0, width - 3).trimEnd() + '...'
}

/** Build a payload shaped like ai_check.py's JSON output. Scoring fields are
 * `undefined` when no backend is configured (the loop treats that as
 * "unavailable, continue"). */
export interface AiCheckPayload {
  backend: string
  proseWords: number
  paragraphCount: number
  qualifyingParagraphs: number
  shortInputWarning: boolean
  paragraphs: Array<{
    line: number
    words: number
    text: string
    p_ai?: number
    score?: number
    flagged?: boolean
  }>
  whole?: { p_ai: number; score: number; flagged: boolean; truncated?: boolean }
  unavailable?: string
}

export interface AiCheckOptions {
  includeDetails?: boolean
  minWords?: number
  top?: number
  backend?: ProseCheckBackend
}

export function aiCheck(raw: string, opts: AiCheckOptions = {}): AiCheckPayload {
  const paragraphs = extractProse(raw, { includeDetails: opts.includeDetails })
  const proseWords = paragraphs.reduce((sum, p) => sum + p.words, 0)
  const minWords = opts.minWords ?? MIN_WORDS_DEFAULT
  const qualifying = paragraphs.filter((p) => p.words >= minWords)

  const payload: AiCheckPayload = {
    backend: opts.backend?.name ?? 'unavailable',
    proseWords,
    paragraphCount: paragraphs.length,
    qualifyingParagraphs: qualifying.length,
    shortInputWarning: 0 < proseWords && proseWords < 100,
    paragraphs: paragraphs.map((p) => ({ line: p.line, words: p.words, text: p.text })),
  }

  if (!opts.backend || !opts.backend.ready) {
    payload.unavailable = 'ai-checker backend is not installed or not configured; prose extraction returned without scoring'
    return payload
  }
  if (paragraphs.length === 0) return payload
  const joined = paragraphs.map((p) => p.text).join('\n\n')
  const whole = opts.backend.score(joined)
  if (whole) {
    payload.whole = {
      p_ai: Math.round(whole.p_ai * 10000) / 10000,
      score: Math.round(whole.score * 10000) / 10000,
      flagged: whole.flagged,
      truncated: whole.truncated,
    }
  }
  const scored: AiCheckPayload['paragraphs'][number][] = []
  for (const p of qualifying) {
    const res = opts.backend.score(p.text)
    if (!res) continue
    scored.push({
      line: p.line,
      words: p.words,
      text: snippet(p.text),
      p_ai: Math.round(res.p_ai * 10000) / 10000,
      score: Math.round(res.score * 10000) / 10000,
      flagged: res.flagged,
    })
  }
  scored.sort((a, b) => (b.p_ai ?? 0) - (a.p_ai ?? 0))
  const top = opts.top ?? 5
  payload.paragraphs = scored.slice(0, Math.max(0, top))
  return payload
}
