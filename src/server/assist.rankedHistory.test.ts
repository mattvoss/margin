// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  buildRankedChatHistoryMessages,
  type AssistSettings,
  type SimpleAssistLogEntry,
} from './assist.server'

const settings: AssistSettings = { history_turns: 5, ignored_ref_files: [], pinned_ref_files: [] }

function log(
  overrides: Partial<SimpleAssistLogEntry> & { instruction?: string; output?: string },
): SimpleAssistLogEntry {
  return {
    id: 'x',
    timestamp: new Date().toISOString(),
    mode: 'chat',
    session_id: 's1',
    system_prompt: '',
    user_prompt: '',
    instruction: overrides.instruction ?? '',
    output: overrides.output ?? '',
    success: true,
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    ...overrides,
  } as SimpleAssistLogEntry
}

function at(day: number): string {
  return `2026-01-0${day}T00:00:00.000Z`
}

/** Deterministic embedder: returns the caller-supplied vector for each text. */
function fakeEmbed(map: Record<string, number[]>): (text: string) => Promise<number[]> {
  return async (text: string) => {
    const v = map[text]
    if (!v) throw new Error(`no embedding for ${JSON.stringify(text)}`)
    return v
  }
}

// A "dragon" turn leans [1,0]; a "wedding" turn leans [0,1]. The current
// request "dragon" embeds to [1,0], so dragon turns score ~1.0 and wedding
// turns score ~0.05 against it.
const dragon = [0.95, 0.05]
const wedding = [0.05, 0.95]
const queryDragon = [1, 0]

describe('buildRankedChatHistoryMessages', () => {
  it('returns [] without a session id', async () => {
    const embed = fakeEmbed({})
    const out = await buildRankedChatHistoryMessages(
      undefined,
      settings,
      [log({ instruction: 'hi', output: 'there' })],
      'dragon',
      embed,
      { enabled: true },
    )
    expect(out).toEqual([])
  })

  it('returns [] when history is disabled', async () => {
    const embed = fakeEmbed({})
    const out = await buildRankedChatHistoryMessages(
      's1',
      { ...settings, history_turns: 0 },
      [log({ instruction: 'hi', output: 'there' })],
      'dragon',
      embed,
      { enabled: true },
    )
    expect(out).toEqual([])
  })

  it('returns [] when no turns match the session/mode', async () => {
    const embed = fakeEmbed({})
    const out = await buildRankedChatHistoryMessages(
      's1',
      settings,
      [log({ session_id: 'other', mode: 'edit_plan', instruction: 'hi', output: 'there' })],
      'dragon',
      embed,
      { enabled: true },
    )
    expect(out).toEqual([])
  })

  it('orders survivors oldest-first, keeping only those above threshold', async () => {
    const logs = [
      log({ timestamp: at(1), instruction: 'fight the dragon', output: 'the dragon breathes fire' }),
      log({ timestamp: at(2), instruction: 'plan the wedding', output: 'the cake is vanilla' }),
      log({ timestamp: at(3), instruction: 'slay the dragon', output: 'the dragon falls' }),
    ]
    const embed = fakeEmbed({
      'fight the dragon\nthe dragon breathes fire': dragon,
      'plan the wedding\nthe cake is vanilla': wedding,
      'slay the dragon\nthe dragon falls': dragon,
      dragon: queryDragon,
    })
    const out = await buildRankedChatHistoryMessages('s1', settings, logs, 'dragon', embed, {
      enabled: true,
      threshold: 0.5,
    })
    // Wedding turn (sim ~0.05) is dropped; the two dragon turns survive,
    // re-ordered oldest-first regardless of their individual scores.
    expect(out.map((m) => m.content)).toEqual([
      'fight the dragon',
      'the dragon breathes fire',
      'slay the dragon',
      'the dragon falls',
    ])
  })

  it('orders by recency, not by score, among survivors', async () => {
    // The most-relevant turn is in the middle; survivors still come back
    // oldest-first, so the prefix-cache head stays stable across turns.
    const logs = [
      log({ timestamp: at(1), instruction: 'plan the wedding', output: 'the cake is vanilla' }),
      log({ timestamp: at(2), instruction: 'fight the dragon', output: 'the dragon breathes fire' }),
      log({ timestamp: at(3), instruction: 'slay the dragon', output: 'the dragon falls' }),
    ]
    const embed = fakeEmbed({
      'plan the wedding\nthe cake is vanilla': wedding,
      'fight the dragon\nthe dragon breathes fire': [0.8, 0.2],
      'slay the dragon\nthe dragon falls': [0.9, 0.1],
      dragon: queryDragon,
    })
    const out = await buildRankedChatHistoryMessages('s1', settings, logs, 'dragon', embed, {
      enabled: true,
      threshold: 0.5,
    })
    expect(out.map((m) => m.content)).toEqual([
      'fight the dragon',
      'the dragon breathes fire',
      'slay the dragon',
      'the dragon falls',
    ])
  })

  it('caps survivors at topK, keeping the most relevant', async () => {
    const logs = [
      log({ timestamp: at(1), instruction: 'fight the dragon', output: 'the dragon breathes fire' }),
      log({ timestamp: at(2), instruction: 'the dragon hides treasure', output: 'in the mountain' }),
      log({ timestamp: at(3), instruction: 'plan the wedding', output: 'the cake is vanilla' }),
    ]
    const embed = fakeEmbed({
      'fight the dragon\nthe dragon breathes fire': [0.9, 0.1],
      'the dragon hides treasure\nin the mountain': [0.8, 0.2],
      'plan the wedding\nthe cake is vanilla': wedding,
      dragon: queryDragon,
    })
    const out = await buildRankedChatHistoryMessages('s1', settings, logs, 'dragon', embed, {
      enabled: true,
      topK: 1,
    })
    // Only the single most-relevant dragon turn survives.
    expect(out.map((m) => m.content)).toEqual(['fight the dragon', 'the dragon breathes fire'])
  })

  it('drops turns below the similarity threshold', async () => {
    const logs = [
      log({ timestamp: at(1), instruction: 'fight the dragon', output: 'the dragon breathes fire' }),
      log({ timestamp: at(2), instruction: 'plan the wedding', output: 'the cake is vanilla' }),
    ]
    const embed = fakeEmbed({
      'fight the dragon\nthe dragon breathes fire': dragon,
      'plan the wedding\nthe cake is vanilla': wedding,
      dragon: queryDragon,
    })
    const out = await buildRankedChatHistoryMessages('s1', settings, logs, 'dragon', embed, {
      enabled: true,
      threshold: 0.9,
    })
    // The wedding turn is far below 0.9; the dragon turn clears it.
    expect(out.map((m) => m.content)).toEqual(['fight the dragon', 'the dragon breathes fire'])
  })

  it('falls back to the recency window when RAG is disabled', async () => {
    const logs = [
      log({ timestamp: at(1), instruction: 'fight the dragon', output: 'fire' }),
      log({ timestamp: at(2), instruction: 'plan the wedding', output: 'cake' }),
      log({ timestamp: at(3), instruction: 'slay the dragon', output: 'falls' }),
    ]
    // Embedder would throw, but enabled:false must short-circuit before it runs.
    const out = await buildRankedChatHistoryMessages('s1', settings, logs, 'dragon', fakeEmbed({}), {
      enabled: false,
    })
    // Recency keeps all three turns, oldest-first, untouched.
    expect(out.map((m) => m.content)).toEqual([
      'fight the dragon',
      'fire',
      'plan the wedding',
      'cake',
      'slay the dragon',
      'falls',
    ])
  })

  it('falls back to recency when embedding throws', async () => {
    const logs = [
      log({ timestamp: at(1), instruction: 'fight the dragon', output: 'fire' }),
      log({ timestamp: at(2), instruction: 'plan the wedding', output: 'cake' }),
    ]
    const boom = async () => {
      throw new Error('embedding endpoint down')
    }
    const out = await buildRankedChatHistoryMessages('s1', settings, logs, 'dragon', boom, {
      enabled: true,
    })
    expect(out.map((m) => m.content)).toEqual(['fight the dragon', 'fire', 'plan the wedding', 'cake'])
  })

  it('falls back to recency when the threshold clears the whole pool', async () => {
    const logs = [
      log({ timestamp: at(1), instruction: 'fight the dragon', output: 'fire' }),
      log({ timestamp: at(2), instruction: 'plan the wedding', output: 'cake' }),
    ]
    const embed = fakeEmbed({
      'fight the dragon\nfire': dragon,
      'plan the wedding\ncake': wedding,
      dragon: queryDragon,
    })
    // 0.999 clears both turns; rather than lose all history we keep recency.
    const out = await buildRankedChatHistoryMessages('s1', settings, logs, 'dragon', embed, {
      enabled: true,
      threshold: 0.999,
    })
    expect(out.map((m) => m.content)).toEqual(['fight the dragon', 'fire', 'plan the wedding', 'cake'])
  })

  it('skips empty instruction/output turns', async () => {
    const logs = [
      log({ timestamp: at(1), instruction: 'fight the dragon', output: 'fire' }),
      log({ timestamp: at(2), instruction: '', output: '' }),
      log({ timestamp: at(3), instruction: 'slay the dragon', output: 'falls' }),
    ]
    const embed = fakeEmbed({
      'fight the dragon\nfire': dragon,
      'slay the dragon\nfalls': dragon,
      dragon: queryDragon,
    })
    const out = await buildRankedChatHistoryMessages('s1', settings, logs, 'dragon', embed, {
      enabled: true,
    })
    expect(out.map((m) => m.content)).toEqual(['fight the dragon', 'fire', 'slay the dragon', 'falls'])
  })
})