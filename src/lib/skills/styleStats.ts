/**
 * Lightweight prose-style metrics, inspired by upstream
 * `haowjy/creative-writing-skills` `skills/style-creator/scripts/style_stats.py`
 * (full statistical parity is tracked separately; this exposes the metrics the
 * writing-loop reviewer and style prompts need today).
 */

const WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g
const SENTENCE_END_RE = /[.!?…]+/g
const DIALOGUE_RE = /(["“].*?["”])/gs

export interface StyleStats {
  words: number
  sentences: number
  paragraphs: number
  chars: number
  charsNoSpace: number
  avgWordsPerSentence: number
  avgSentencesPerParagraph: number
  avgWordLength: number
  lexicalDiversity: number
  dialogueRatio: number
  topWords: Array<{ word: string; count: number }>
}

const STOP_WORDS = new Set(`a an the and but or for nor so yet to of in on at by with from as is it this that these those was were be been being not no do does did has have had him his her she they them their we you i me my us our your yours his hers ours yours theirs`.split(' '))

export function styleStats(text: string, opts: { topWords?: number } = {}): StyleStats {
  const paragraphs = text.split(/\n\n/).filter((p) => p.trim().length > 0)
  const words = (text.match(WORD_RE) || []).map((w) => w.toLowerCase())
  const sentences = (text.match(SENTENCE_END_RE) || []).length || 1
  const chars = text.length
  const charsNoSpace = text.replace(/\s/g, '').length
  const lexicalDiversity = words.length ? distinct(words) / words.length : 0
  const dialogue = (text.match(DIALOGUE_RE) || [])
  const dialogueWords = dialogue.flatMap((d) => (d.match(WORD_RE) || []))
  const dialogueRatio = words.length ? dialogueWords.length / words.length : 0

  const freq = new Map<string, number>()
  for (const w of words) {
    if (STOP_WORDS.has(w)) continue
    freq.set(w, (freq.get(w) ?? 0) + 1)
  }
  const topWords = [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, opts.topWords ?? 10)
    .map(([word, count]) => ({ word, count }))

  return {
    words: words.length,
    sentences,
    paragraphs: paragraphs.length,
    chars,
    charsNoSpace,
    avgWordsPerSentence: words.length / sentences,
    avgSentencesPerParagraph: sentences / (paragraphs.length || 1),
    avgWordLength: charsNoSpace / (words.length || 1),
    lexicalDiversity,
    dialogueRatio,
    topWords,
  }
}

function distinct(words: string[]): number {
  return new Set(words).size
}
