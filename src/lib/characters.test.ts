import { describe, expect, it } from 'vitest'
import {
  emptyAppearance,
  emptyCharacterState,
  formatCharacterPrompt,
  formatLeanCharacterPrompt,
  selectInPlayCharacters,
  type CharacterState,
  type CharacterRelationship,
  type TrackedCharacter,
} from './characters'

function character(overrides: Partial<TrackedCharacter> = {}): TrackedCharacter {
  return {
    id: 'mara',
    name: 'Mara Venn',
    aliases: ['Mara'],
    active: true,
    role: 'protagonist',
    summary: 'A cartographer searching for her brother.',
    clothes: 'green coat',
    appearance: { ...emptyAppearance(), hair: 'black', eyes: 'brown' },
    accessories: 'brass compass',
    relationships: [],
    first_seen: '2026-01-01T00:00:00.000Z',
    last_seen: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('formatCharacterPrompt', () => {
  it('omits the context message for an empty cast', () => {
    expect(formatCharacterPrompt(emptyCharacterState())).toBeNull()
  })

  it('includes the editable current state even when the cast is empty', () => {
    const state = emptyCharacterState()
    state.current_state = { location: 'The archive', description: 'The wards have failed.' }
    const result = formatCharacterPrompt(state)
    expect(result).not.toBeNull()
    const payload = JSON.parse(result!.slice('```CHARACTERS:```\n'.length)) as {
      current_state: { location: string; description: string }
      characters: unknown[]
    }
    expect(payload.current_state).toEqual({
      location: 'The archive',
      description: 'The wards have failed.',
    })
    expect(payload.characters).toEqual([])
  })

  it('prefixes all cast entries with the marker and excludes storage metadata', () => {
    const state = emptyCharacterState()
    state.characters = [character(), character({
      id: 'orin',
      name: 'Orin Vale',
      aliases: [],
      active: false,
      role: 'supporting',
    })]

    const result = formatCharacterPrompt(state)
    expect(result?.startsWith('```CHARACTERS:```\n')).toBe(true)
    const payload = JSON.parse(result!.slice('```CHARACTERS:```\n'.length)) as {
      current_state: { location: string; description: string }
      characters: Array<Record<string, unknown>>
    }
    expect(payload.characters).toHaveLength(2)
    expect(payload.characters[0]).toMatchObject({
      name: 'Mara Venn',
      aliases: ['Mara'],
      status: 'active',
      clothes: 'green coat',
      appearance: { hair: 'black', eyes: 'brown' },
      accessories: 'brass compass',
    })
    expect(payload.characters[1]).toMatchObject({ name: 'Orin Vale', status: 'inactive' })
    expect(payload.current_state).toEqual({ location: '', description: '' })
    expect(payload.characters[0]).not.toHaveProperty('id')
    expect(payload.characters[0]).not.toHaveProperty('first_seen')
  })
})

describe('TrackedCharacter.relationships', () => {
  it('carries a relationships array on the character shape', () => {
    const relationships: CharacterRelationship[] = [
      { name: 'Orin Vale', nature: 'sister', status: 'estranged' },
      { name: 'The Warden', nature: 'commands', status: 'allied' },
    ]
    const withRelations = character({ relationships })
    expect(withRelations.relationships).toEqual(relationships)
  })

  it('defaults to an empty array and preserves it through formatCharacterPrompt', () => {
    const state = emptyCharacterState()
    state.characters = [character()]
    const result = formatCharacterPrompt(state)
    expect(result).not.toBeNull()
    // formatCharacterPrompt does not serialize relationships in this slice;
    // the tracked field is preserved on the source character untouched.
    expect(state.characters[0].relationships).toEqual([])
  })
})

function stateWith(characters: TrackedCharacter[]): CharacterState {
  const state = emptyCharacterState()
  state.characters = characters
  return state
}

describe('selectInPlayCharacters', () => {
  it('returns nothing when the cast has no active characters', () => {
    const state = stateWith([
      character({ id: 'orin', name: 'Orin Vale', aliases: ['Orin'], active: false }),
    ])
    expect(selectInPlayCharacters(state, { query: 'Orin' })).toEqual([])
  })

  it('returns the whole active cast when the request names no one', () => {
    const state = stateWith([
      character({ id: 'mara', name: 'Mara Venn', aliases: ['Mara'], last_seen: '2026-01-01T00:00:00.000Z' }),
      character({ id: 'orin', name: 'Orin Vale', aliases: ['Orin'], last_seen: '2026-01-02T00:00:00.000Z' }),
    ])
    const inPlay = selectInPlayCharacters(state, { query: 'continue the scene' })
    expect(inPlay.map((c) => c.name)).toEqual(['Mara Venn', 'Orin Vale'])
  })

  it('keeps named characters plus the most-recently-seen cast', () => {
    const state = stateWith([
      character({ id: 'mara', name: 'Mara Venn', aliases: ['Mara'], last_seen: '2026-01-01T00:00:00.000Z' }),
      character({ id: 'orin', name: 'Orin Vale', aliases: ['Orin'], last_seen: '2026-01-03T00:00:00.000Z' }),
      character({ id: 'len', name: 'Len', aliases: ['Len'], last_seen: '2026-01-02T00:00:00.000Z' }),
    ])
    // Mara is named; Orin is the most-recently-seen (on stage); Len is neither.
    const inPlay = selectInPlayCharacters(state, { query: 'Where is Mara?' })
    expect(inPlay.map((c) => c.name).sort()).toEqual(['Mara Venn', 'Orin Vale'])
  })

  it('matches a character by alias', () => {
    const state = stateWith([
      character({ id: 'mara', name: 'Mara Venn', aliases: ['Mara', 'the cartographer'], last_seen: '2026-01-03T00:00:00.000Z' }),
      character({ id: 'orin', name: 'Orin Vale', aliases: ['Orin'], last_seen: '2026-01-01T00:00:00.000Z' }),
    ])
    const inPlay = selectInPlayCharacters(state, { query: 'talk to the cartographer' })
    expect(inPlay.map((c) => c.name)).toEqual(['Mara Venn'])
  })

  it('does not match a name that is only a substring of another', () => {
    const state = stateWith([
      character({ id: 'ann', name: 'Ann', aliases: ['Ann'], last_seen: '2026-01-03T00:00:00.000Z' }),
      character({ id: 'marianne', name: 'Marianne', aliases: ['Marianne'], last_seen: '2026-01-01T00:00:00.000Z' }),
    ])
    const inPlay = selectInPlayCharacters(state, { query: 'ask Ann' })
    expect(inPlay.map((c) => c.name)).toEqual(['Ann'])
  })
})

describe('formatLeanCharacterPrompt', () => {
  it('returns null when there is no in-play cast and no current state', () => {
    expect(formatLeanCharacterPrompt(emptyCharacterState())).toBeNull()
  })

  it('keeps the current state even when the in-play roster is empty', () => {
    const state = emptyCharacterState()
    state.current_state = { location: 'The archive', description: 'The wards have failed.' }
    const result = formatLeanCharacterPrompt(state)
    expect(result).not.toBeNull()
    const payload = JSON.parse(result!.slice('```CHARACTERS:```\n'.length)) as {
      current_state: { location: string; description: string }
      characters: unknown[]
    }
    expect(payload.current_state).toEqual({
      location: 'The archive',
      description: 'The wards have failed.',
    })
    expect(payload.characters).toEqual([])
  })

  it('ships only the in-play active cast, never the full or inactive cast', () => {
    const state = stateWith([
      character({ id: 'mara', name: 'Mara Venn', aliases: ['Mara'], last_seen: '2026-01-03T00:00:00.000Z' }),
      character({ id: 'orin', name: 'Orin Vale', aliases: ['Orin'], active: false, last_seen: '2026-01-03T00:00:00.000Z' }),
      character({ id: 'len', name: 'Len', aliases: ['Len'], last_seen: '2026-01-01T00:00:00.000Z' }),
    ])
    const result = formatLeanCharacterPrompt(state, { query: 'Mara draws a map.' })
    const payload = JSON.parse(result!.slice('```CHARACTERS:```\n'.length)) as {
      characters: Array<Record<string, unknown>>
    }
    expect(payload.characters.map((c) => c.name)).toEqual(['Mara Venn'])
    // Lean entry carries the high-value fields but not the verbose ones.
    expect(payload.characters[0]).toMatchObject({
      name: 'Mara Venn',
      aliases: ['Mara'],
      status: 'active',
      role: 'protagonist',
      summary: 'A cartographer searching for her brother.',
      clothes: 'green coat',
      relationships: [],
    })
    expect(payload.characters[0]).not.toHaveProperty('appearance')
    expect(payload.characters[0]).not.toHaveProperty('accessories')
    expect(payload.characters[0]).not.toHaveProperty('id')
  })
})
