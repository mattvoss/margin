/** Deterministic, advisory banned-word/phrase checks for generated prose. */

export type BannedPhraseMatchType = 'word' | 'phrase' | 'fragment'
export type BannedPhraseSource = 'builtin' | 'custom'

export interface BannedPhraseRule {
  id: string
  text: string
  matchType: BannedPhraseMatchType
  enabled: boolean
  source: BannedPhraseSource
}

export interface BannedPhraseMatch {
  ruleId: string
  ruleText: string
  matchType: BannedPhraseMatchType
  matchedText: string
  start: number
  end: number
  sentenceStart: number
  sentenceEnd: number
  sentenceText: string
}

export interface BannedPhraseSettings {
  version: number
  enabled: boolean
  disabledBuiltins: string[]
  customRules: BannedPhraseRule[]
}

export const BANNED_PHRASE_VERSION = 1
export const MAX_BANNED_CUSTOM_RULES = 200
export const MAX_BANNED_RULE_CHARS = 200
export const MAX_BANNED_TOTAL_CUSTOM_CHARS = 20_000

/**
 * The initial editorial list. Single-word entries are deliberately disabled
 * by default; users can opt them in individually from Settings.
 */
const INITIAL_PHRASES = [
  'Eyes sparkling with mischief', 'Eyes twinkling with mischief', 'Maybe, just maybe',
  'Ministrations', 'Couldn’t help but', 'Racing with anticipation', 'Leaves little to the imagination',
  'Shivers down', 'Shivers up', 'Ministration', 'Waggles her eyebrows', 'A testament to',
  'A moth to a flame', 'Canvas', 'Eyes glinted', 'Camaraderie', 'Humble abode',
  'Cold and calculating', 'Unbeknownst to them', 'Iridescent', 'A dance as old as time',
  'Husky whispers', 'Half-lidded eyes', 'Seductive purrs', 'Little did they know',
  'Little did she know', 'Little did he know', 'Towers over', 'Rich tapestry', 'Delve',
  'Lean in', 'Leans in', 'Leans in close', 'Ah', "Don't stop, don't ever stop",
  'Make me yours, claim me', 'Mind, body, and soul', 'Another day in your life',
  'A symphony of', 'Audible pop', 'The world narrows', 'Body and soul', 'Pleasure and pain',
  'Like a predator stalking its prey', 'Orchestra', 'Depths', 'Dance', 'Chuckles darkly',
  'Could not help but', "Couldn't help but", 'Felt a mix of X and Y', 'A mischievous glint',
  'Husky voice', 'A smirk playing on her lips', 'Playfully smirking', 'Rivulets of',
  'The ball is in your court', 'The game is on', "I don't bite... unless you want me to",
  'Waves of arousal pooling in her belly', 'Kiss-bruised lips', 'Torn between propriety and desire',
  'The night is still young', 'Pupils blown wide with pleasure', 'Tongue darts out',
  'Nails rake angry red lines', 'Cheeks flame', 'Inner walls clenching',
  'Heart, body, and soul belong to you', 'Eyes alight with mirth', 'Naughty boy',
  'Tracing a finger along your jawline', 'Oh my...', 'The atmosphere',
  'Pushing aside a strand of hair', "Adam's apple bobbing", 'Palpable', 'Bosomy breasts',
  'Looking like the cat that got the cream', 'Softly but firmly', 'Siren call', "Siren's call",
  'Dimly lit', 'The air is thick', 'You really know how to treat a lady', 'Grins wickedly',
  'Despite herself', 'Despite himself', 'Despite themselves', 'Fiery red hair', 'Long lashes',
  'Still lodged deep inside him', 'Still lodged deep inside them', 'Wet pop', 'Admit it',
  'Pebbled', 'Perhaps, just perhaps', 'Warring with', 'Take your pleasure',
  'Fiddles with the hem of', 'A bruising kiss', 'Yours to take', 'Wanton',
  'With reckless abandon', 'Eyes searching', 'Torn between', "But he can't help it",
  "But she can't help it", "But they can't help it", 'Knuckles turning white',
  'Propriety be damned', 'Chestnut eyes', 'What do you say', 'Whether you like it or not',
  'Without waiting for a response', 'As an AI', 'However, it is important to note',
  "However, it's important", 'Important to remember that', 'Nestled deep within',
  'An ethereal beauty', 'Breathless and eager', 'Whispering words of passion', 'Was soft and gentle',
  'Dance of pleasure', 'Sent shockwaves', 'In a rhythm', 'Wild abandon', 'Exhausted and spent',
  'Life would never be the same again', 'Like an electric shock', 'Threatens to consume',
  'Lay ahead', 'For what seemed like', 'For what felt like', 'To meet her gaze',
  'To meet his gaze', 'Bites your ear', 'Cheeks flaming', 'Her cheeks flaming',
  'Cheeks hollowing', 'Stars burst behind her eyes', 'Puckered hole', 'Her wet heat',
  'His wet heat', 'Their wet heat', 'Whimpers, biting her lip', 'Whimpers, biting his lip',
  'Whimpers, biting their lip', 'Dusky nipples', 'Slick folds', 'Hum with delight',
  'Embark on this', 'Evident in his eyes', 'Evident in her eyes', 'Evident in their eyes',
  'Overwhelmed by the sheer', 'Was taken aback', 'Cheeks redden', 'Little mouse', 'Minx',
  "You're a bold one", 'Conspiratorial whisper', 'Conspiratorial whispers',
  'With each slow, deliberate movement', 'Tantalizing promise', 'Sway hypnotically',
  'Sways hypnotically', 'Catch my drift', 'The pressure in her loins', 'The pressure in his loins',
  'Penetrated to the hilt', 'Arched spine', 'Shivers running up', 'Grips like a vice',
  'Words turn into a purr', 'Straddles your', 'Pooled around her', 'Her bare mound',
  'Her bare mounds', 'Revulsion warred with reluctant', 'Revulsion warred with reluctance',
  'Journey of mutual understanding', 'The din of the crowd', 'Steeling herself', 'Steeling himself',
  'Heaving with desire', 'For the sake of keeping things', 'What seemed like an eternity',
  'What felt like an eternity', 'Sensitive flesh', 'Wet flesh', 'With each breath',
  'Reveling in the satisfaction', 'Finds solace in', 'Haze of pleasure', 'Air was filled with',
  'Air filled with', 'As you turn to leave', 'Barely above a whisper', 'Barely a whisper',
  'Crinkle at the corner', 'Crinkling at the corner', 'Deep shade', 'Deeper shade',
  'For now, that', 'For what comes next', 'Game changer', 'Eye alight', 'Eye full', 'Eye gleam',
  'Eye glint', 'Eye glow', 'Eye shin', 'Eye sparkl', 'Eye twinkl', 'Eyes alight', 'Eyes full',
  'Eyes gleam', 'Eyes glint', 'Eyes glow', 'Eyes shin', 'Eyes sparkl', 'Eyes twinkl',
  'Knowing smile', 'Knuckles whitening', 'Mask of', 'Maybe that was enough', 'Maybe, that was enough',
  'Maybe... just maybe', "Maybe you'll find you", 'Mischie', 'Only just getting started',
  'Practiced ease', 'Sending a shive', 'Sending shive', 'Sends a shive', 'Sends shive',
  'Sent a shive', 'Sent shive', 'Shiver down', 'Shiver run', 'Shiver up', 'Shivers run',
  'Soothing balm', 'Steels h', 'Steeling h', 'Swallowed hard', 'Swallowing hard', 'Swallows hard',
  'Symphony of', 'Tapestry of', 'Testament to', 'That was enough', 'The scene shifts',
  'The shift in', 'The task at hand', 'The weight of', 'The world narrow', 'They would face it together',
  'Was only just beginning', 'With a mix', 'With emotion', 'With genuine emotion',
  'I want to know. I want to understand.', 'I want to understand.',
] as const

const BROAD_WORDS = new Set(
  INITIAL_PHRASES.filter((phrase) => /^[\p{L}'-]+$/u.test(phrase.trim())).map((phrase) => phrase.toLowerCase()),
)

function slug(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 72) || 'rule'
}

function cleanRuleText(text: string): string {
  return text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim()
}

export const BUILTIN_BANNED_RULES: readonly BannedPhraseRule[] = Object.freeze(
  Array.from(new Map(INITIAL_PHRASES.map((raw) => {
    const text = cleanRuleText(raw)
    const matchType: BannedPhraseMatchType = BROAD_WORDS.has(text.toLowerCase())
      ? 'word'
      : text.includes('sparkl') || text.includes('twinkl') || text.includes('mischie') || text.includes('shive') || text.includes('steeling h') || text.includes('steels h')
        ? 'fragment'
        : 'phrase'
    return [`builtin-${slug(text)}`, { id: `builtin-${slug(text)}`, text, matchType, enabled: !BROAD_WORDS.has(text.toLowerCase()), source: 'builtin' as const }]
  })).values()),
)

export function createDefaultBannedPhraseSettings(): BannedPhraseSettings {
  return { version: BANNED_PHRASE_VERSION, enabled: false, disabledBuiltins: [], customRules: [] }
}

function normalizeRuleText(value: unknown): string {
  return typeof value === 'string' ? cleanRuleText(value).slice(0, MAX_BANNED_RULE_CHARS) : ''
}

export function normalizeBannedPhraseSettings(raw: unknown): BannedPhraseSettings {
  const defaults = createDefaultBannedPhraseSettings()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults
  const record = raw as Record<string, unknown>
  const disabledBuiltins = Array.isArray(record.disabledBuiltins)
    ? Array.from(new Set(record.disabledBuiltins.filter((id): id is string => typeof id === 'string' && BUILTIN_BANNED_RULES.some((rule) => rule.id === id))))
    : []
  const customRules: BannedPhraseRule[] = []
  let totalChars = 0
  const seen = new Set<string>()
  if (Array.isArray(record.customRules)) {
    for (const value of record.customRules) {
      if (customRules.length >= MAX_BANNED_CUSTOM_RULES || !value || typeof value !== 'object' || Array.isArray(value)) continue
      const item = value as Record<string, unknown>
      const text = normalizeRuleText(item.text)
      if (!text || totalChars + text.length > MAX_BANNED_TOTAL_CUSTOM_CHARS) continue
      const matchType = item.matchType === 'word' || item.matchType === 'fragment' ? item.matchType : 'phrase'
      const base = `custom-${slug(text)}`
      const id = uniqueRuleId(base, seen)
      seen.add(id)
      customRules.push({ id, text, matchType, enabled: item.enabled !== false, source: 'custom' })
      totalChars += text.length
    }
  }
  return {
    version: BANNED_PHRASE_VERSION,
    enabled: record.enabled === true,
    disabledBuiltins,
    customRules,
  }
}

function uniqueRuleId(base: string, used: Set<string>): string {
  let id = base
  let n = 2
  while (used.has(id) || BUILTIN_BANNED_RULES.some((rule) => rule.id === id)) id = `${base}-${n++}`
  return id
}

export function activeBannedPhraseRules(settings: BannedPhraseSettings | unknown): BannedPhraseRule[] {
  const normalized = normalizeBannedPhraseSettings(settings)
  const disabled = new Set(normalized.disabledBuiltins)
  return [
    ...BUILTIN_BANNED_RULES.filter((rule) => rule.enabled && !disabled.has(rule.id)),
    ...normalized.customRules.filter((rule) => rule.enabled),
  ]
}

function normalizeWithMap(text: string): { value: string; starts: number[]; ends: number[] } {
  let value = ''
  const starts: number[] = []
  const ends: number[] = []
  let pendingSpace = false
  for (let i = 0; i < text.length; i++) {
    const raw = text[i]
    const normalized = raw === '“' || raw === '”' ? '"' : raw === '‘' || raw === '’' ? "'" : raw.toLowerCase()
    if (/\s/u.test(normalized)) {
      pendingSpace = value.length > 0
      continue
    }
    if (pendingSpace) {
      value += ' '
      starts.push(Math.max(0, i - 1))
      ends.push(i)
      pendingSpace = false
    }
    value += normalized
    starts.push(i)
    ends.push(i + 1)
  }
  return { value, starts, ends }
}

function sentenceRange(text: string, start: number, end: number): [number, number] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' })
    for (const segment of segmenter.segment(text)) {
      const segmentStart = segment.index
      const segmentEnd = segmentStart + segment.segment.length
      if (start < segmentEnd && end > segmentStart) return [segmentStart, segmentEnd]
    }
  }
  const before = text.slice(0, start).search(/[^.!?]*$/u)
  let sentenceStart = before < 0 ? 0 : before
  while (sentenceStart < text.length && /\s/u.test(text[sentenceStart])) sentenceStart++
  const tail = text.slice(end).search(/[.!?](?:\s|$)/u)
  const sentenceEnd = tail < 0 ? text.length : end + tail + 1
  return [sentenceStart, sentenceEnd]
}

export function findBannedPhraseMatches(text: string, rules: BannedPhraseRule[] = []): BannedPhraseMatch[] {
  if (!text || rules.length === 0) return []
  const normalized = normalizeWithMap(text)
  const matches: BannedPhraseMatch[] = []
  for (const rule of rules) {
    const target = normalizeWithMap(rule.text).value.trim()
    if (!target) continue
    const boundary = rule.matchType === 'fragment' ? '' : '(?<![\\p{L}\\p{N}])'
    const endBoundary = rule.matchType === 'fragment' ? '' : '(?![\\p{L}\\p{N}])'
    const regex = new RegExp(`${boundary}${escapeRegExp(target)}${endBoundary}`, 'giu')
    for (const match of normalized.value.matchAll(regex)) {
      const matchStart = match.index ?? 0
      const normalizedEnd = matchStart + match[0].length
      const start = normalized.starts[matchStart] ?? 0
      const end = normalized.ends[Math.max(matchStart, normalizedEnd - 1)] ?? start
      const [sentenceStart, sentenceEnd] = sentenceRange(text, start, end)
      matches.push({
        ruleId: rule.id,
        ruleText: rule.text,
        matchType: rule.matchType,
        matchedText: text.slice(start, end),
        start,
        end,
        sentenceStart,
        sentenceEnd,
        sentenceText: text.slice(sentenceStart, sentenceEnd).trim(),
      })
    }
  }
  return matches.sort((a, b) => a.start - b.start || a.end - b.end || a.ruleId.localeCompare(b.ruleId))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

