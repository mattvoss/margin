import { describe, it, expect } from 'vitest'
import { groupEvents, type LoopEvent } from './groupEvents'

function ev(seq: number, type: string, payload: Record<string, unknown>): LoopEvent {
  return { seq, at: new Date(seq * 1000).toISOString(), type, payload }
}

describe('LoopDetail activity grouping', () => {
  it('merges tool_started and tool_finished into a single row showing the finished status', () => {
    const events = [
      ev(1, 'spawn_started', { spawnId: 'sp-1', role: 'writer', round: 1, blind: false }),
      ev(2, 'tool_started', { callId: 'c-1', spawnId: 'sp-1', role: 'writer', round: 1, toolName: 'rg_search', argsSummary: 'rg_search({ query: x })' }),
      ev(3, 'tool_finished', { callId: 'c-1', spawnId: 'sp-1', role: 'writer', round: 1, toolName: 'rg_search', status: 'done', argsSummary: 'rg_search({ query: x })' }),
      ev(4, 'spawn_done', { spawnId: 'sp-1', role: 'writer', ok: true, blind: false, durationMs: 42 }),
    ]
    const rows = groupEvents(events)
    expect(rows.map((r) => r.type)).toEqual(['spawn_started', 'tool_started'])
    // tool_started row should show done status (latest event wins)
    const toolRow = rows.find((r) => r.type === 'tool_started')
    expect(toolRow?.payload.status).toBe('done')
    // spawn_done is merged into spawn_started (same spawnId) and shows done/accepted
    const spawnRow = rows.find((r) => r.type === 'spawn_started')
    expect(spawnRow?.payload.ok).toBe(true)
  })

  it('updates a row in place to error when tool_finished has an error', () => {
    const events = [
      ev(1, 'tool_started', { callId: 'c-2', spawnId: 'sp-1', role: 'critic', round: 1, toolName: 'read_workspace_file', argsSummary: 'read({ path: x })' }),
      ev(2, 'tool_finished', { callId: 'c-2', spawnId: 'sp-1', role: 'critic', round: 1, toolName: 'read_workspace_file', status: 'error', error: 'not found' }),
    ]
    const rows = groupEvents(events)
    expect(rows.length).toBe(1)
    expect(rows[0].type).toBe('tool_started')
    expect(rows[0].payload.status).toBe('error')
    expect(rows[0].payload.error).toBe('not found')
  })

  it('keeps a running tool row when tool_finished has not arrived', () => {
    const events = [
      ev(1, 'tool_started', { callId: 'c-3', spawnId: 'sp-1', role: 'writer', round: 1, toolName: 'rg_search' }),
    ]
    const rows = groupEvents(events)
    expect(rows.length).toBe(1)
    expect(rows[0].payload.status).toBeUndefined()
  })

  it('renders standalone events in seq order', () => {
    const events = [
      ev(1, 'status', { from: 'queued', to: 'running' }),
      ev(2, 'round_started', { round: 1, reviewers: ['critic'] }),
      ev(3, 'handback', { stoppingReason: 'round_cap', roundsCompleted: 1 }),
    ]
    const rows = groupEvents(events)
    expect(rows.map((r) => r.type)).toEqual(['status', 'round_started', 'handback'])
  })

  it('renders an empty list when there are no events', () => {
    const rows = groupEvents([])
    expect(rows).toEqual([])
  })

  it('shows stored events for a finished loop', () => {
    const events = [
      ev(1, 'status', { from: 'queued', to: 'running' }),
      ev(2, 'spawn_started', { spawnId: 'sp', role: 'preflight', round: 0, blind: false }),
      ev(3, 'tool_started', { callId: 'c', spawnId: 'sp', role: 'preflight', toolName: 'rg_search' }),
      ev(4, 'tool_finished', { callId: 'c', spawnId: 'sp', role: 'preflight', toolName: 'rg_search', status: 'done' }),
      ev(5, 'spawn_done', { spawnId: 'sp', role: 'preflight', ok: true, blind: false, durationMs: 100 }),
      ev(6, 'handback', { stoppingReason: 'round_cap', roundsCompleted: 0 }),
    ]
    const rows = groupEvents(events)
    expect(rows.map((r) => r.type)).toEqual(['status', 'spawn_started', 'tool_started', 'handback'])
    // tool_started should reflect done status
    const toolRow = rows.find((r) => r.type === 'tool_started')
    expect(toolRow?.payload.status).toBe('done')
    // spawn_done merged into spawn_started (same spawnId), showing ok=true
    const spawnRow = rows.find((r) => r.type === 'spawn_started')
    expect(spawnRow?.payload.spawnId).toBe('sp')
  })
})
