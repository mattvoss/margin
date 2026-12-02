/**
 * Pure helpers for `@file` references in the manuscript editor.
 *
 * References are deliberately plain text: selecting a file inserts
 * `@characters/elara.md` into the document and the editor decorates it as a
 * chip. Keeping the doc as ordinary markdown means references survive
 * copy/paste, undo, git, AI rewrites, and a rename/delete (the chip simply
 * reverts to text). Nothing here touches the DOM or the editor state.
 */

export interface ReferenceFile {
  name: string
  path: string
}

export interface MentionAlias {
  /** Text after the `@` that resolves to `target` (basename or relative path). */
  alias: string
  target: ReferenceFile
}

export interface MentionMatch {
  /** Offset of the leading `@` inside the scanned text. */
  from: number
  /** Offset just past the file name. */
  to: number
  target: ReferenceFile
}

export interface MentionMatcher {
  findRanges: (text: string) => MentionMatch[]
}

function normalizeMentionSearch(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

function editDistance(a: string, b: string): number {
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0]
    previous[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const saved = previous[j]
      previous[j] = a[i - 1] === b[j - 1]
        ? diagonal
        : 1 + Math.min(previous[j], previous[j - 1], diagonal)
      diagonal = saved
    }
  }
  return previous[b.length]
}

/** Rank mention candidates without dropping close matches after a typo. */
export function rankMentionCandidates<T>(
  items: T[],
  query: string,
  fields: (item: T) => string[],
): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...items]
  const normalizedQuery = normalizeMentionSearch(q)
  return items
    .map((item, index) => {
      const values = fields(item).filter(Boolean).map((value) => value.toLowerCase())
      const normalized = values.map(normalizeMentionSearch)
      let score = Number.POSITIVE_INFINITY
      for (const [fieldIndex, value] of values.entries()) {
        const compact = normalized[fieldIndex]
        if (value === q) score = Math.min(score, fieldIndex * 2)
        else if (compact === normalizedQuery) score = Math.min(score, 3 + fieldIndex * 2)
        else if (value.startsWith(q) || compact.startsWith(normalizedQuery)) score = Math.min(score, 10 + fieldIndex * 2)
        else if (value.includes(q) || compact.includes(normalizedQuery)) score = Math.min(score, 20 + fieldIndex * 2)
        else if (normalizedQuery.length >= 2 && compact.includes(normalizedQuery.slice(0, -1))) score = Math.min(score, 35 + fieldIndex * 2)
        else if (normalizedQuery.length >= 3) {
          const distance = editDistance(normalizedQuery, compact.slice(0, normalizedQuery.length))
          if (distance <= Math.max(1, Math.floor(normalizedQuery.length / 4))) score = Math.min(score, 50 + distance * 5 + fieldIndex * 2)
        }
      }
      return { item, score, index }
    })
    .filter((entry) => Number.isFinite(entry.score))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.item)
}

/** `@` can only reference workspace markdown — never prompts or hidden paths. */
export function isReferenceablePath(path: string): boolean {
  if (!path || !path.toLowerCase().endsWith('.md')) return false
  if (path.startsWith('prompts/')) return false
  return !path.split('/').some((part) => part.startsWith('.'))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Aliases a reference can be written as. Basenames are only aliased when they
 * are unique in the workspace; otherwise references use the relative path so
 * a click can never resolve to the wrong file.
 */
export function buildMentionAliases(
  files: ReferenceFile[],
  currentPath?: string | null,
): MentionAlias[] {
  const candidates = files.filter(
    (file) => isReferenceablePath(file.path) && file.path !== currentPath,
  )

  const nameCounts = new Map<string, number>()
  const stemCounts = new Map<string, number>()
  for (const file of candidates) {
    nameCounts.set(file.name, (nameCounts.get(file.name) ?? 0) + 1)
    const stem = file.name.replace(/\.md$/i, '')
    if (stem !== file.name) stemCounts.set(stem, (stemCounts.get(stem) ?? 0) + 1)
  }

  const seen = new Set<string>()
  const aliases: MentionAlias[] = []
  const add = (alias: string, target: ReferenceFile) => {
    if (!alias || seen.has(alias)) return
    seen.add(alias)
    aliases.push({ alias, target: { name: target.name, path: target.path } })
  }

  for (const file of candidates) {
    if ((nameCounts.get(file.name) ?? 0) === 1) add(file.name, file)
    // Extensionless shorthand (e.g. @general) is convenient in chat prompts.
    // Only expose it when unique so it cannot silently select the wrong file.
    const stem = file.name.replace(/\.md$/i, '')
    if (stem !== file.name && (stemCounts.get(stem) ?? 0) === 1) add(stem, file)
    // Paths are always aliases. For a root file the path equals the basename,
    // which keeps `@notes.md` pointing at the root copy when a same-named file
    // lives in a folder.
    add(file.path, file)
  }

  // Longest first: the matcher re-sorts too, but keeping the list ordered
  // makes menu/debug output deterministic.
  return aliases.sort((a, b) => b.alias.length - a.alias.length)
}

/**
 * Compile one matcher for a set of aliases. Decoration passes reuse it across
 * every text node instead of rebuilding a regex per node.
 *
 * Boundaries mirror `promptMentions`: emails never match, and `@notes.md`
 * does not match inside `@notes.md.bak` while sentence punctuation after a
 * reference is allowed.
 */
export function createMentionMatcher(aliases: MentionAlias[]): MentionMatcher {
  const byAlias = new Map<string, ReferenceFile>()
  for (const { alias, target } of aliases) {
    if (!alias || !target?.path) continue
    if (!byAlias.has(alias)) byAlias.set(alias, target)
  }
  if (byAlias.size === 0) return { findRanges: () => [] }

  const alternatives = Array.from(byAlias.keys())
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|')

  const pattern = new RegExp(
    `(?<![\\w@])@(${alternatives})(?![\\w-]|\\.\\w)`,
    'g',
  )

  return {
    findRanges(text: string): MentionMatch[] {
      const matches: MentionMatch[] = []
      if (!text) return matches
      pattern.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = pattern.exec(text)) !== null) {
        const target = byAlias.get(match[1])
        if (!target) continue
        matches.push({
          from: match.index,
          to: match.index + match[0].length,
          target,
        })
      }
      return matches
    },
  }
}

export function findMentionRanges(
  text: string,
  aliases: MentionAlias[],
): MentionMatch[] {
  return createMentionMatcher(aliases).findRanges(text)
}

/**
 * Text inserted for a picked file. Duplicate basenames fall back to the
 * relative path, matching `buildMentionAliases`.
 */
export function mentionTextFor(
  file: ReferenceFile,
  files: ReferenceFile[],
  currentPath?: string | null,
): string {
  const candidates = files.filter(
    (candidate) =>
      isReferenceablePath(candidate.path) && candidate.path !== currentPath,
  )
  const duplicateName =
    candidates.filter((candidate) => candidate.name === file.name).length > 1
  return `@${duplicateName ? file.path : file.name}`
}

/**
 * Menu filter/ranking: basename-prefix matches first, then basename
 * substrings, then path matches. Ties (and the empty query) fall back to
 * alphabetical path order.
 */
export function filterMentionFiles(
  files: Array<ReferenceFile | null | undefined>,
  query: string,
  currentPath?: string | null,
): ReferenceFile[] {
  const q = query.trim().toLowerCase()
  const candidates = files.filter(
    (file): file is ReferenceFile =>
      !!file && typeof file.name === 'string' && typeof file.path === 'string' &&
      isReferenceablePath(file.path) && file.path !== currentPath,
  )
  const ranked = rankMentionCandidates(candidates, q, (file) => [file.name, file.path])
  return q ? ranked : ranked.sort((a, b) => a.path.localeCompare(b.path))
}
