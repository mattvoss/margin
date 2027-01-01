/**
 * Lightweight knowledge-base metrics, inspired by upstream
 * `haowjy/creative-writing-skills` `skills/kb-capture/scripts/kb_metrics.py`
 * (full port deferred; this exposes the counts the writing-loop handback and
 * kb proposal reviewer need today).
 */

const WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g
const LINK_RE = /\[([^\]]+)\]\([^)]+\)/g

export interface KbMetrics {
  files: number
  words: number
  characters: number
  links: number
  headings: number
  avgWordsPerFile: number
}

export interface KbFile {
  path: string
  words: number
  characters: number
  links: number
  headings: number
}

export function kbMetrics(files: KbFile[]): KbMetrics {
  const words = files.reduce((s, f) => s + f.words, 0)
  const characters = files.reduce((s, f) => s + f.characters, 0)
  const links = files.reduce((s, f) => s + f.links, 0)
  const headings = files.reduce((s, f) => s + f.headings, 0)
  return {
    files: files.length,
    words,
    characters,
    links,
    headings,
    avgWordsPerFile: files.length ? words / files.length : 0,
  }
}

export function fileMetrics(text: string): Omit<KbFile, 'path'> {
  const words = (text.match(WORD_RE) || []).length
  const characters = text.length
  const links = (text.match(LINK_RE) || []).length
  const headings = (text.match(/^#{1,6}\s+/gm) || []).length
  return { words, characters, links, headings }
}
