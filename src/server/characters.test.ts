// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

process.env.MARGIN_TEST_DIR = mkdtempSync(join(tmpdir(), 'margin-characters-test-'))

import {
  CharacterNotFoundError,
  CharacterStateError,
  CharacterValidationError,
  applyManualAction,
  extractAndMergeCharacters,
  mergeExtraction,
  normalizeCharacterState,
  parseExtraction,
  planCharacterChunks,
  readCharacterState,
  writeCharacterState,
  type ExtractedCharacter,
} from './characters.server'
import { reviewCurrentStateFromChapter } from './current-state-review.server'
import { Route as CharactersRoute } from '../routes/api.assist.characters'
import type { AssistSettings } from './assist.server'
import {
  CHARACTER_STATE_PATH,
  emptyAppearance,
  type CharacterAppearance,
  type CharacterRelationship,
  type CharacterState,
  type TrackedCharacter,
} from '../lib/characters'

const NOW = '2026-01-01T12:00:00.000Z'
const LATER = '2026-01-02T12:00:00.000Z'
const tempDirs: string[] = []

afterAll(() => {
  rmSync(process.env.MARGIN_TEST_DIR!, { recursive: true, force: true })
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function requestBody(init?: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
}

type CharacterOverrides = Omit<Partial<TrackedCharacter>, 'aliases' | 'appearance'> & {
  aliases?: string[]
  appearance?: Partial<CharacterAppearance>
}

function makeCharacter(overrides: CharacterOverrides = {}): TrackedCharacter {
  const base: TrackedCharacter = {
    id: 'elara',
    name: 'Elara',
    aliases: [],
    active: true,
    role: '',
    summary: '',
    clothes: '',
    appearance: emptyAppearance(),
    accessories: '',
    relationships: [],
    first_seen: NOW,
    last_seen: NOW,
    updated_at: NOW,
  }
  return {
    ...base,
    ...overrides,
    aliases: overrides.aliases ?? base.aliases,
    appearance: { ...emptyAppearance(), ...(overrides.appearance ?? {}) },
  }
}

function makeState(characters: TrackedCharacter[]): CharacterState {
  return {
    version: 1,
    updated_at: NOW,
    source_path: 'chapters/01.md',
    source_session: null,
    current_state: { location: '', description: '' },
    characters,
  }
}

function workspaceRequest(
  method: string,
  workspace: string,
  body?: unknown,
): Request {
  const headers: Record<string, string> = {
    'x-margin-client-settings': encodeURIComponent(
      JSON.stringify({ linked_workspace_dir: workspace }),
    ),
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  return new Request('http://localhost/api/assist/characters', {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function handlersOf(
  route: unknown,
): Record<string, (ctx: { request: Request }) => Promise<Response>> {
  return (
    route as {
      options: {
        server: { handlers: Record<string, (ctx: { request: Request }) => Promise<Response>> }
      }
    }
  ).options.server.handlers
}

type ExtractedOverrides = Omit<
  Partial<ExtractedCharacter>,
  'name' | 'aliases' | 'appearance' | 'relationships'
> & {
  name: string
  aliases?: string[]
  appearance?: Partial<CharacterAppearance>
  relationships?: CharacterRelationship[]
}

function extracted(overrides: ExtractedOverrides): ExtractedCharacter {
  return {
    name: overrides.name,
    aliases: overrides.aliases ?? [],
    active: overrides.active,
    exited: overrides.exited,
    role: overrides.role ?? '',
    summary: overrides.summary ?? '',
    clothes: overrides.clothes ?? '',
    appearance: { ...emptyAppearance(), ...(overrides.appearance ?? {}) },
    accessories: overrides.accessories ?? '',
    relationships: overrides.relationships ?? [],
  }
}

describe('mergeExtraction', () => {
  it('updates mentioned characters and leaves everyone else untouched', () => {
    const prior = makeState([
      makeCharacter({ id: 'elara', name: 'Elara', clothes: 'grey coat' }),
      makeCharacter({ id: 'kaelen', name: 'Kaelen', active: true }),
      makeCharacter({ id: 'mira', name: 'Mira', active: false }),
    ])
    prior.current_state = {
      location: 'The northern pass',
      description: 'A storm is closing in.',
    }

    const result = mergeExtraction(
      prior,
      [
        extracted({
          name: 'Elara',
          active: true,
          clothes: 'blue coat',
          appearance: { hair: 'black' },
        }),
      ],
      { mode: 'passage', sourcePath: 'chapters/02.md', sourceSession: 's1', now: LATER },
    )

    const elara = result.characters.find((c) => c.id === 'elara')!
    expect(elara.clothes).toBe('blue coat')
    expect(elara.appearance.hair).toBe('black')
    expect(elara.last_seen).toBe(LATER)
    expect(result.characters.find((c) => c.id === 'kaelen')!.active).toBe(true)
    expect(result.characters.find((c) => c.id === 'mira')!.active).toBe(false)
    expect(result.source_path).toBe('chapters/02.md')
    expect(result.source_session).toBe('s1')
    expect(result.current_state).toEqual(prior.current_state)
  })

  it('only deactivates a character when the extraction explicitly does', () => {
    const prior = makeState([
      makeCharacter({ id: 'elara', name: 'Elara' }),
      makeCharacter({ id: 'kaelen', name: 'Kaelen' }),
    ])

    const result = mergeExtraction(
      prior,
      [extracted({ name: 'Kaelen', active: false, summary: 'Fell at the pass.' })],
      { mode: 'rescan', sourcePath: 'chapters/01.md', sourceSession: null, now: LATER },
    )

    expect(result.characters.find((c) => c.id === 'elara')!.active).toBe(true)
    expect(result.characters.find((c) => c.id === 'kaelen')!.active).toBe(false)
  })

  it('matches by alias, keeps the canonical name, and preserves empty fields', () => {
    const prior = makeState([
      makeCharacter({
        id: 'elara-vance',
        name: 'Elara Vance',
        aliases: ['El'],
        summary: 'A cartographer.',
        appearance: { hair: 'auburn', eyes: 'grey' },
      }),
    ])

    const result = mergeExtraction(
      prior,
      [
        extracted({
          name: 'El',
          active: true,
          summary: '',
          appearance: { eyes: 'green', hair: '' },
        }),
      ],
      { mode: 'passage', sourcePath: null, sourceSession: null, now: LATER },
    )

    expect(result.characters).toHaveLength(1)
    const character = result.characters[0]
    expect(character.id).toBe('elara-vance')
    expect(character.name).toBe('Elara Vance')
    expect(character.aliases).toContain('El')
    expect(character.summary).toBe('A cartographer.')
    expect(character.appearance.hair).toBe('auburn')
    expect(character.appearance.eyes).toBe('green')
  })

  it('adds new characters with stable ids and de-duplicates aliases', () => {
    const prior = makeState([])
    const result = mergeExtraction(
      prior,
      [
        extracted({
          name: 'Rook',
          aliases: ['The Grey', 'the grey', 'Rook'],
          role: 'antagonist',
        }),
      ],
      { mode: 'passage', sourcePath: null, sourceSession: null, now: LATER },
    )

    expect(result.characters).toHaveLength(1)
    expect(result.characters[0].id).toBe('rook')
    expect(result.characters[0].aliases).toEqual(['The Grey'])
    expect(result.characters[0].first_seen).toBe(LATER)
  })

  it('honors an explicit exited flag on a newly extracted character', () => {
    const result = mergeExtraction(
      makeState([]),
      [extracted({ name: 'The Warden', active: true, exited: true })],
      { mode: 'rescan', sourcePath: null, sourceSession: null, now: LATER },
    )

    expect(result.characters[0].active).toBe(false)
  })

  it('does not evict existing cast to add a newcomer at the cap', () => {
    const prior = makeState(
      Array.from({ length: 40 }, (_, index) =>
        makeCharacter({ id: `character-${index}`, name: `Character ${index}` }),
      ),
    )
    const result = mergeExtraction(
      prior,
      [extracted({ name: 'Newcomer' })],
      { mode: 'passage', sourcePath: null, sourceSession: null, now: LATER },
    )

    expect(result.characters).toHaveLength(40)
    expect(result.characters.some((character) => character.name === 'Newcomer')).toBe(
      false,
    )
  })

  it('replaces prior relationships when the extraction provides a non-empty array', () => {
    const prior = makeState([
      makeCharacter({
        id: 'elara',
        name: 'Elara',
        relationships: [
          { name: 'Kaelen', nature: 'brother', status: 'estranged' },
          { name: 'Mira', nature: 'rival', status: 'allied' },
        ],
      }),
    ])

    const result = mergeExtraction(
      prior,
      [extracted({ name: 'Elara', relationships: [{ name: 'Rook', nature: 'commands', status: 'loyal' }] })],
      { mode: 'passage', sourcePath: null, sourceSession: null, now: LATER },
    )

    const elara = result.characters.find((c) => c.id === 'elara')!
    expect(elara.relationships).toEqual([{ name: 'Rook', nature: 'commands', status: 'loyal' }])
  })

  it('preserves prior relationships when the extraction omits them', () => {
    const prior = makeState([
      makeCharacter({
        id: 'elara',
        name: 'Elara',
        relationships: [{ name: 'Kaelen', nature: 'brother', status: 'estranged' }],
      }),
    ])

    const result = mergeExtraction(
      prior,
      [extracted({ name: 'Elara', clothes: 'blue coat' })],
      { mode: 'passage', sourcePath: null, sourceSession: null, now: LATER },
    )

    const elara = result.characters.find((c) => c.id === 'elara')!
    expect(elara.clothes).toBe('blue coat')
    expect(elara.relationships).toEqual([
      { name: 'Kaelen', nature: 'brother', status: 'estranged' },
    ])
  })

  it('carries relationships onto a newly extracted character', () => {
    const result = mergeExtraction(
      makeState([]),
      [
        extracted({
          name: 'Rook',
          relationships: [
            { name: 'Elara', nature: 'commands', status: 'loyal' },
            { name: 'Mira', nature: 'rival', status: 'allied' },
          ],
        }),
      ],
      { mode: 'passage', sourcePath: null, sourceSession: null, now: LATER },
    )

    const rook = result.characters[0]
    expect(rook.relationships).toEqual([
      { name: 'Elara', nature: 'commands', status: 'loyal' },
      { name: 'Mira', nature: 'rival', status: 'allied' },
    ])
  })
})

describe('parseExtraction', () => {
  it('parses fenced JSON and normalizes fields', () => {
    const result = parseExtraction(`\`\`\`json
      {"characters":[{"name":"  Elara  ","aliases":["El","el"],"active":true,"appearance":{"hair":"black"}}]}
    \`\`\``)

    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('Elara')
    expect(result[0].aliases).toEqual(['El'])
    expect(result[0].appearance.hair).toBe('black')
  })

  it('accepts a bare array with surrounding prose', () => {
    const result = parseExtraction(
      'Here is the cast: [{"name":"Rook","active":"false"},{"name":"Elara"}] — done.',
    )
    expect(result).toHaveLength(2)
    expect(result[0].active).toBe(false)
    expect(result[1].name).toBe('Elara')
  })

  it('rejects responses without JSON', () => {
    expect(() => parseExtraction('I could not find any characters.')).toThrow()
  })

  it('parses and normalizes relationships from model JSON', () => {
    const result = parseExtraction(`\`\`\`json
      {"characters":[{
        "name":"Elara",
        "relationships":[
          {"name":"  Orin  ","nature":"sister","status":"estranged"},
          {"name":"Orin","nature":"sister","status":"duplicate name dropped"},
          {"name":"","nature":"ghost","status":"anonymous dropped"},
          {"name":"Mira","nature":"rival","status":"allied"}
        ]
      }]}
    \`\`\``)

    expect(result).toHaveLength(1)
    expect(result[0].relationships).toEqual([
      { name: 'Orin', nature: 'sister', status: 'estranged' },
      { name: 'Mira', nature: 'rival', status: 'allied' },
    ])
  })
})

describe('applyManualAction', () => {
  it('updates current location and description, including clearing fields', () => {
    const state = makeState([])
    const updated = applyManualAction(
      state,
      {
        action: 'update_current_state',
        current_state: { location: 'The northern pass', description: 'A storm is closing in.' },
      },
      LATER,
    )
    expect(updated.current_state).toEqual({
      location: 'The northern pass',
      description: 'A storm is closing in.',
    })
    expect(updated.updated_at).toBe(LATER)
    expect(applyManualAction(updated, {
      action: 'update_current_state',
      current_state: { location: '', description: '' },
    }, NOW).current_state).toEqual({ location: '', description: '' })
  })

  it('creates, replaces provided fields, and deletes', () => {
    const state = makeState([])
    const created = applyManualAction(
      state,
      {
        action: 'create',
        character: {
          name: 'Rook',
          aliases: ['The Grey'],
          role: 'antagonist',
          summary: 'A hunter.',
        },
      },
      NOW,
    )

    expect(created.characters).toHaveLength(1)
    const rook = created.characters[0]
    expect(rook.active).toBe(true)
    expect(rook.aliases).toEqual(['The Grey'])

    const updated = applyManualAction(
      created,
      {
        action: 'update',
        id: rook.id,
        updates: {
          summary: '',
          clothes: 'red cloak',
          active: false,
          appearance: { eyes: 'green' },
        },
      },
      LATER,
    )
    const changed = updated.characters[0]
    expect(changed.summary).toBe('')
    expect(changed.clothes).toBe('red cloak')
    expect(changed.active).toBe(false)
    expect(changed.appearance.eyes).toBe('green')
    expect(changed.updated_at).toBe(LATER)

    const deleted = applyManualAction(updated, { action: 'delete', id: rook.id }, LATER)
    expect(deleted.characters).toHaveLength(0)
  })

  it('rejects empty names and unknown ids', () => {
    const state = makeState([makeCharacter({ id: 'elara', name: 'Elara' })])
    expect(() =>
      applyManualAction(state, { action: 'create', character: { name: '   ' } }),
    ).toThrow(CharacterValidationError)
    expect(() =>
      applyManualAction(state, {
        action: 'update',
        id: 'missing',
        updates: { role: 'ghost' },
      }),
    ).toThrow(CharacterNotFoundError)
  })

  it('preserves the old name as an alias when renaming', () => {
    const state = makeState([makeCharacter({ id: 'elara', name: 'Elara' })])
    const renamed = applyManualAction(
      state,
      { action: 'update', id: 'elara', updates: { name: 'Elara Vance' } },
      LATER,
    )
    expect(renamed.characters[0].name).toBe('Elara Vance')
    expect(renamed.characters[0].aliases).toContain('Elara')
  })

  it('sets relationships on create and replaces them on update', () => {
    const state = makeState([])
    const created = applyManualAction(
      state,
      {
        action: 'create',
        character: {
          name: 'Rook',
          relationships: [
            { name: 'Elara', nature: 'commands', status: 'loyal' },
            { name: '', nature: 'ghost', status: 'dropped' },
          ],
        },
      },
      NOW,
    )
    const rook = created.characters[0]
    expect(rook.relationships).toEqual([{ name: 'Elara', nature: 'commands', status: 'loyal' }])

    const updated = applyManualAction(
      created,
      {
        action: 'update',
        id: rook.id,
        updates: {
          relationships: [
            { name: 'Mira', nature: 'rival', status: 'allied' },
            { name: 'Kaelen', nature: 'brother', status: 'estranged' },
          ],
        },
      },
      LATER,
    )
    expect(updated.characters[0].relationships).toEqual([
      { name: 'Mira', nature: 'rival', status: 'allied' },
      { name: 'Kaelen', nature: 'brother', status: 'estranged' },
    ])
  })

  it('clears relationships when an update provides an empty array', () => {
    const state = makeState([
      makeCharacter({
        id: 'elara',
        name: 'Elara',
        relationships: [{ name: 'Kaelen', nature: 'brother', status: 'estranged' }],
      }),
    ])
    const updated = applyManualAction(
      state,
      { action: 'update', id: 'elara', updates: { relationships: [] } },
      LATER,
    )
    expect(updated.characters[0].relationships).toEqual([])
  })
})

describe('character state I/O', () => {
  it('writes and reads the workspace JSON file', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'margin-characters-ws-'))
    tempDirs.push(workspace)

    const state = makeState([
      makeCharacter({ id: 'elara', name: 'Elara', active: true }),
    ])
    await writeCharacterState(workspace, state)

    expect(existsSync(join(workspace, CHARACTER_STATE_PATH))).toBe(true)
    const loaded = await readCharacterState(workspace)
    expect(loaded.characters).toHaveLength(1)
    expect(loaded.characters[0].name).toBe('Elara')
  })

  it('returns an empty state when the file is missing', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'margin-characters-empty-'))
    tempDirs.push(workspace)
    const loaded = await readCharacterState(workspace)
    expect(loaded.characters).toEqual([])
  })

  it('reports corrupt JSON instead of silently replacing the cast', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'margin-characters-corrupt-'))
    tempDirs.push(workspace)
    mkdirSync(join(workspace, 'characters'), { recursive: true })
    const file = join(workspace, CHARACTER_STATE_PATH)
    writeFileSync(file, '{not json', 'utf-8')
    await expect(readCharacterState(workspace)).rejects.toBeInstanceOf(CharacterStateError)
  })

  it('serves GET and applies PATCH create/update/delete through the route', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'margin-characters-route-'))
    tempDirs.push(workspace)
    const handlers = handlersOf(CharactersRoute)

    const empty = await handlers.GET({ request: workspaceRequest('GET', workspace) })
    expect(empty.status).toBe(200)
    expect(((await empty.json()) as { state: CharacterState }).state.characters).toEqual([])

    const currentStateResponse = await handlers.PATCH({
      request: workspaceRequest('PATCH', workspace, {
        action: 'update_current_state',
        current_state: { location: 'The archive', description: 'The wards have failed.' },
      }),
    })
    expect(currentStateResponse.status).toBe(200)
    expect(((await currentStateResponse.json()) as { state: CharacterState }).state.current_state)
      .toEqual({ location: 'The archive', description: 'The wards have failed.' })

    const created = await handlers.PATCH({
      request: workspaceRequest('PATCH', workspace, {
        action: 'create',
        character: { name: 'Rook', role: 'antagonist' },
      }),
    })
    expect(created.status).toBe(200)
    const createdState = ((await created.json()) as { state: CharacterState }).state
    const rook = createdState.characters.find((character) => character.name === 'Rook')!
    expect(rook.active).toBe(true)

    const updated = await handlers.PATCH({
      request: workspaceRequest('PATCH', workspace, {
        action: 'update',
        id: rook.id,
        updates: { active: false, clothes: 'red cloak' },
      }),
    })
    expect(updated.status).toBe(200)
    const updatedState = ((await updated.json()) as { state: CharacterState }).state
    expect(updatedState.characters[0].active).toBe(false)
    expect(updatedState.characters[0].clothes).toBe('red cloak')

    const deleted = await handlers.PATCH({
      request: workspaceRequest('PATCH', workspace, { action: 'delete', id: rook.id }),
    })
    expect(deleted.status).toBe(200)
    expect(
      ((await deleted.json()) as { state: CharacterState }).state.characters,
    ).toEqual([])
  })
})

describe('relationship normalization', () => {
  it('normalizes stored relationship arrays and drops bad entries', () => {
    const state = normalizeCharacterState({
      version: 1,
      updated_at: NOW,
      current_state: { location: '', description: '' },
      characters: [
        {
          name: 'Elara',
          relationships: [
            { name: '  Orin  ', nature: 'sister', status: 'estranged' },
            { name: 'Orin', nature: 'sister', status: 'deduped' },
            { nature: 'ghost', status: 'no name' },
            { name: 'Mira', nature: 'rival', status: 'allied' },
            42,
          ],
        },
      ],
    })

    expect(state.characters[0].relationships).toEqual([
      { name: 'Orin', nature: 'sister', status: 'estranged' },
      { name: 'Mira', nature: 'rival', status: 'allied' },
    ])
  })

  it('treats a missing or non-array relationships field as empty', () => {
    const state = normalizeCharacterState({
      version: 1,
      updated_at: NOW,
      current_state: { location: '', description: '' },
      characters: [{ name: 'Elara', relationships: 'orin' }],
    })
    expect(state.characters[0].relationships).toEqual([{ name: 'orin', nature: '', status: '' }])

    const bare = normalizeCharacterState({
      version: 1,
      updated_at: NOW,
      current_state: { location: '', description: '' },
      characters: [{ name: 'Elara' }],
    })
    expect(bare.characters[0].relationships).toEqual([])
  })

  it('caps the number of relationships per character', () => {
    const relationships = Array.from({ length: 30 }, (_, index) => ({
      name: `Character ${index}`,
      nature: 'acquaintance',
      status: 'known',
    }))
    const state = normalizeCharacterState({
      version: 1,
      updated_at: NOW,
      current_state: { location: '', description: '' },
      characters: [{ name: 'Elara', relationships }],
    })
    expect(state.characters[0].relationships).toHaveLength(20)
  })

  it('round-trips relationships through write then read', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'margin-characters-rel-'))
    tempDirs.push(workspace)
    const state = makeState([
      makeCharacter({
        id: 'elara',
        name: 'Elara',
        relationships: [{ name: 'Kaelen', nature: 'brother', status: 'estranged' }],
      }),
    ])
    await writeCharacterState(workspace, state)
    const loaded = await readCharacterState(workspace)
    expect(loaded.characters[0].relationships).toEqual([
      { name: 'Kaelen', nature: 'brother', status: 'estranged' },
    ])
  })
})

describe('background current-state review', () => {
  const settings = {
    active_endpoint: 'mock',
    endpoints: {
      mock: {
        url: 'http://mock.local/v1',
        model: 'mock',
        context_window: 8192,
        is_thinking: true,
      },
    },
  } as unknown as AssistSettings

  it('updates current state when the revised chapter clearly establishes a new situation', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'margin-current-state-review-'))
    tempDirs.push(workspace)
    mkdirSync(join(workspace, 'chapters'), { recursive: true })
    const filePath = 'chapters/07.md'
    const content = '# The Crossing\n\nElara reaches the observatory as the storm breaks.'
    writeFileSync(join(workspace, filePath), content, 'utf-8')
    const state = makeState([])
    state.current_state = {
      location: 'The northern road',
      description: 'Elara is still travelling toward the observatory.',
    }
    await writeCharacterState(workspace, state)

    const requestBodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requestBodies.push(requestBody(init))
      return jsonResponse({
        choices: [{
          message: {
            content: JSON.stringify({
              should_update: true,
              location: 'The observatory',
              description: 'Elara has reached the observatory as the storm breaks.',
            }),
          },
          finish_reason: 'stop',
        }],
      })
    }))

    await expect(reviewCurrentStateFromChapter({
      workspaceDir: workspace,
      filePath,
      content,
      settings,
    })).resolves.toBe(true)

    expect(requestBodies).toHaveLength(1)
    expect(JSON.stringify(requestBodies[0])).toContain('UPDATED CHAPTER PATH: chapters/07.md')
    const loaded = await readCharacterState(workspace)
    expect(loaded.current_state).toEqual({
      location: 'The observatory',
      description: 'Elara has reached the observatory as the storm breaks.',
    })
  })

  it('does not apply a review if the current state changes while the agent is running', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'margin-current-state-stale-'))
    tempDirs.push(workspace)
    mkdirSync(join(workspace, 'chapters'), { recursive: true })
    const filePath = 'chapters/07.md'
    const content = '# The Crossing\n\nElara reaches the observatory.'
    writeFileSync(join(workspace, filePath), content, 'utf-8')
    const state = makeState([])
    state.current_state = { location: 'The road', description: 'Elara is travelling.' }
    await writeCharacterState(workspace, state)

    vi.stubGlobal('fetch', vi.fn(async () => {
      const manualEdit = await readCharacterState(workspace)
      manualEdit.current_state = { location: 'The observatory', description: 'Manual update.' }
      await writeCharacterState(workspace, manualEdit)
      return jsonResponse({
        choices: [{
          message: {
            content: JSON.stringify({
              should_update: true,
              location: 'An older road',
              description: 'A stale agent result.',
            }),
          },
          finish_reason: 'stop',
        }],
      })
    }))

    await expect(reviewCurrentStateFromChapter({
      workspaceDir: workspace,
      filePath,
      content,
      settings,
    })).resolves.toBe(false)
    expect((await readCharacterState(workspace)).current_state).toEqual({
      location: 'The observatory',
      description: 'Manual update.',
    })
  })

  it('does not apply a review if the chapter is saved again while the agent is running', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'margin-current-state-chapter-stale-'))
    tempDirs.push(workspace)
    mkdirSync(join(workspace, 'chapters'), { recursive: true })
    const filePath = 'chapters/07.md'
    const content = '# The Crossing\n\nElara reaches the observatory.'
    writeFileSync(join(workspace, filePath), content, 'utf-8')
    const state = makeState([])
    state.current_state = { location: 'The road', description: 'Elara is travelling.' }
    await writeCharacterState(workspace, state)

    vi.stubGlobal('fetch', vi.fn(async () => {
      writeFileSync(join(workspace, filePath), `${content}\n\nA later revision changes the ending.`, 'utf-8')
      return jsonResponse({
        choices: [{
          message: {
            content: JSON.stringify({
              should_update: true,
              location: 'The observatory',
              description: 'The old ending.',
            }),
          },
          finish_reason: 'stop',
        }],
      })
    }))

    await expect(reviewCurrentStateFromChapter({
      workspaceDir: workspace,
      filePath,
      content,
      settings,
    })).resolves.toBe(false)
    expect((await readCharacterState(workspace)).current_state).toEqual(state.current_state)
  })

  it('preserves the current state when the reviewer finds no clear change', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'margin-current-state-unchanged-'))
    tempDirs.push(workspace)
    mkdirSync(join(workspace, 'chapters'), { recursive: true })
    const filePath = 'chapters/07.md'
    const content = '# The Crossing\n\nElara continues along the road.'
    writeFileSync(join(workspace, filePath), content, 'utf-8')
    const state = makeState([])
    state.current_state = { location: 'The road', description: 'Elara is travelling.' }
    await writeCharacterState(workspace, state)

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      choices: [{
        message: { content: '{"should_update":false,"location":"","description":""}' },
        finish_reason: 'stop',
      }],
    })))

    await expect(reviewCurrentStateFromChapter({
      workspaceDir: workspace,
      filePath,
      content,
      settings,
    })).resolves.toBe(false)
    expect((await readCharacterState(workspace)).current_state).toEqual(state.current_state)
  })
})

describe('planCharacterChunks', () => {
  it('splits a long chapter and caps the number of scans', () => {
    const settings = {
      active_endpoint: 'local',
      endpoints: {
        local: { url: 'http://localhost:1234/v1', model: 'test', context_window: 2048 },
      },
    } as unknown as AssistSettings

    const text = Array.from(
      { length: 300 },
      (_, index) => `Paragraph ${index}. ${'The road went on. '.repeat(30)}`,
    ).join('\n\n')

    const chunks = planCharacterChunks(text, settings, makeState([]))
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.length).toBeLessThanOrEqual(8)
    expect(chunks[0].length).toBeLessThanOrEqual(8000)
  })

  it('returns an empty list for blank text', () => {
    const settings = { active_endpoint: null, endpoints: {} } as unknown as AssistSettings
    expect(planCharacterChunks('   ', settings, makeState([]))).toEqual([])
  })
})

describe('extractAndMergeCharacters', () => {
  const settings = {
    active_endpoint: 'mock',
    endpoints: {
      mock: {
        url: 'http://mock.local/v1',
        model: 'mock',
        context_window: 8192,
        is_thinking: true,
      },
    },
  } as unknown as AssistSettings

  it('retries with thinking disabled when the first response is empty', async () => {
    const bodies: Record<string, unknown>[] = []
    let call = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(requestBody(init))
        call += 1
        if (call === 1) {
          return jsonResponse({
            choices: [
              {
                message: { content: '', reasoning_content: 'deliberation' },
                finish_reason: 'length',
              },
            ],
          })
        }
        return jsonResponse({
          choices: [
            {
              message: {
                content:
                  '{"characters":[{"name":"Elara","active":true,"clothes":"blue coat"}]}',
              },
              finish_reason: 'stop',
            },
          ],
        })
      }),
    )

    const state = await extractAndMergeCharacters({
      mode: 'rescan',
      text: 'Elara crossed the bridge in her blue coat.',
      filePath: 'chapters/07.md',
      sessionId: null,
      prior: makeState([]),
      settings,
    })

    expect(bodies).toHaveLength(2)
    expect(bodies[0].chat_template_kwargs).toBeUndefined()
    expect(bodies[1].chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(bodies[1].max_tokens).toBe(4096)
    expect(state.characters).toHaveLength(1)
    expect(state.characters[0].name).toBe('Elara')
    expect(state.characters[0].clothes).toBe('blue coat')
  })

  it('accepts valid JSON even when finish_reason is length', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(requestBody(init))
        return jsonResponse({
          choices: [
            {
              message: { content: '{"characters":[{"name":"Elara"}]}' },
              finish_reason: 'length',
            },
          ],
        })
      }),
    )

    const state = await extractAndMergeCharacters({
      mode: 'passage',
      text: 'Elara crossed the bridge.',
      filePath: 'chapters/07.md',
      sessionId: null,
      prior: makeState([]),
      settings,
    })

    expect(bodies).toHaveLength(1)
    expect(state.characters.map((character) => character.name)).toEqual(['Elara'])
  })

  it('surfaces finish reason and reasoning size when both attempts are empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          choices: [
            {
              message: { content: '', reasoning_content: 'deliberation' },
              finish_reason: 'content_filter',
            },
          ],
        }),
      ),
    )

    await expect(
      extractAndMergeCharacters({
        mode: 'passage',
        text: 'A short passage.',
        filePath: 'chapters/07.md',
        sessionId: null,
        prior: makeState([]),
        settings,
      }),
    ).rejects.toThrow(/finish_reason=content_filter/)
  })
})
