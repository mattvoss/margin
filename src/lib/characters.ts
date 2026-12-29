/**
 * Shared character-tracker shapes.
 *
 * Kept in `lib/` (not `server/`) so the client store and dialog can import the
 * types without pulling any server-only modules into the browser bundle.
 */

export interface CharacterAppearance {
  hair: string
  eyes: string
  face: string
  height: string
  build: string
  skin: string
}

/**
 * A relationship from this character to another character mentioned in the
 * story. Kept minimal on purpose: relationships are stable, high-leverage
 * continuity facts, so they are tracked authoritatively rather than retrieved.
 */
export interface CharacterRelationship {
  name: string
  nature: string
  status: string
}

export interface TrackedCharacter {
  id: string
  name: string
  aliases: string[]
  active: boolean
  role: string
  summary: string
  clothes: string
  appearance: CharacterAppearance
  accessories: string
  relationships: CharacterRelationship[]
  first_seen: string
  last_seen: string
  updated_at: string
}

export interface CharacterState {
  version: 1
  updated_at: string
  source_path: string | null
  source_session: string | null
  current_state: {
    location: string
    description: string
  }
  characters: TrackedCharacter[]
}

/** Fields the dialog owns when creating or editing a character. */
export interface CharacterDraft {
  name: string
  aliases: string[]
  active: boolean
  role: string
  summary: string
  clothes: string
  appearance: CharacterAppearance
  accessories: string
  relationships: CharacterRelationship[]
}

export const CHARACTER_STATE_PATH = 'characters/ACTIVE_CHARACTERS.json'
export const MAX_TRACKED_CHARACTERS = 40
export const CHARACTER_PROMPT_MARKER = '```CHARACTERS:```'

/** Format the workspace cast as a standalone user-message payload. */
export function formatCharacterPrompt(state: CharacterState): string | null {
  if (
    state.characters.length === 0 &&
    !state.current_state.location &&
    !state.current_state.description
  ) {
    return null
  }

  const characters = state.characters.map((character) => ({
    name: character.name,
    aliases: character.aliases,
    status: character.active ? 'active' : 'inactive',
    role: character.role,
    summary: character.summary,
    clothes: character.clothes,
    appearance: character.appearance,
    accessories: character.accessories,
  }))

  return `${CHARACTER_PROMPT_MARKER}\n${JSON.stringify(
    { current_state: state.current_state, characters },
    null,
    2,
  )}`
}

/** One character in the lean context message: the high-value continuity fields. */
export interface LeanCharacterEntry {
  name: string
  aliases: string[]
  status: 'active' | 'inactive'
  role: string
  summary: string
  clothes: string
  relationships: CharacterRelationship[]
}

export interface InPlayCharacterOptions {
  /**
   * Request + selected text + cursor paragraph + anchor window. Used only to
   * detect which characters the current request is about.
   */
  query?: string | null
}

function normalizeForMatch(value: string): string {
  return value.normalize('NFKD').toLowerCase()
}

/** True when any of `names` appears in `query` as a whole name token. */
function mentionsCharacter(names: string[], query: string | null | undefined): boolean {
  if (!query) return false
  const q = normalizeForMatch(query)
  for (const raw of names) {
    const term = normalizeForMatch(raw).trim()
    if (!term) continue
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // Boundaries are non-letter/non-number, so "Ann" does not match "Marianne"
    // and accented names match under NFKD. The 'u' flag enables \p{L}/\p{N}.
    const pattern = new RegExp(
      `(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`,
      'u',
    )
    if (pattern.test(q)) return true
  }
  return false
}

/**
 * The working cast for the current request: active characters that are either
 * named in the request/anchor text or were seen in the most recent extraction
 * pass (a chapter-agnostic proxy for "on stage now").
 *
 * Safe by construction: when the request names no one we cannot narrow, so the
 * whole active cast is returned rather than risk dropping an on-stage character.
 * Retrieval tools are the backstop for any detail omitted here.
 */
export function selectInPlayCharacters(
  state: CharacterState,
  options: InPlayCharacterOptions = {},
): TrackedCharacter[] {
  const active = state.characters.filter((character) => character.active)
  if (active.length === 0) return []

  const mentioned = active.filter((character) =>
    mentionsCharacter([character.name, ...character.aliases], options.query ?? ''),
  )
  if (mentioned.length === 0) return active

  const maxLastSeen = active.reduce(
    (max, character) => (character.last_seen > max ? character.last_seen : max),
    '',
  )
  const recent = active.filter((character) => character.last_seen === maxLastSeen)

  const inPlay = new Set<TrackedCharacter>([...mentioned, ...recent])
  return active.filter((character) => inPlay.has(character))
}

/**
 * Lean replacement for `formatCharacterPrompt`: immediate story state plus an
 * in-play roster (names, aliases, role, summary, clothes, relationships) —
 * never the full cast JSON, and never the verbose appearance/accessories, which
 * surface on demand. Same marker and `{ current_state, characters }` shape, so
 * it drops into every place `formatCharacterPrompt` is used.
 */
export function formatLeanCharacterPrompt(
  state: CharacterState,
  options: InPlayCharacterOptions = {},
): string | null {
  const inPlay = selectInPlayCharacters(state, options)
  const hasState = Boolean(state.current_state.location || state.current_state.description)
  if (inPlay.length === 0 && !hasState) return null

  const current_state = {
    location: state.current_state.location,
    description: state.current_state.description,
  }
  const characters: LeanCharacterEntry[] = inPlay.map((character) => ({
    name: character.name,
    aliases: character.aliases,
    status: character.active ? 'active' : 'inactive',
    role: character.role,
    summary: character.summary,
    clothes: character.clothes,
    relationships: character.relationships,
  }))

  return `${CHARACTER_PROMPT_MARKER}\n${JSON.stringify(
    { current_state, characters },
    null,
    2,
  )}`
}

export function emptyAppearance(): CharacterAppearance {
  return { hair: '', eyes: '', face: '', height: '', build: '', skin: '' }
}

export function emptyCharacterState(now = new Date().toISOString()): CharacterState {
  return {
    version: 1,
    updated_at: now,
    source_path: null,
    source_session: null,
    current_state: { location: '', description: '' },
    characters: [],
  }
}
