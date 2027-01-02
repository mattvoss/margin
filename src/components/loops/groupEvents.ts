/** Grouping helper for the loop activity tab. Kept in a separate file so the
 * component file only exports components (fast-refresh constraint). */

export interface LoopEvent {
  seq: number
  at: string
  type: string
  payload: Record<string, unknown>
}

/** Group events into rows, merging tool_started/tool_finished by callId and
 * spawn_started/spawn_done by spawnId. The newest event in each group wins.
 * Standalone events (round_started, status, handback, etc.) pass through. */
export function groupEvents(events: LoopEvent[]): LoopEvent[] {
  const groups = new Map<string, LoopEvent[]>()
  const standalone: LoopEvent[] = []
  for (const event of events) {
    const key = event.payload.callId || event.payload.spawnId
    if (typeof key === 'string' && key.length > 0) {
      const arr = groups.get(key) ?? []
      arr.push(event)
      groups.set(key, arr)
    } else {
      standalone.push(event)
    }
  }

  const rows: LoopEvent[] = []
  for (const group of groups.values()) {
    const latest = group.reduce((max, event) => (event.seq > max.seq ? event : max))
    const earliest = group.reduce((min, event) => (event.seq < min.seq ? event : min))
    // Keep the "started" type label so the row reads naturally, updating in
    // place with the finished status.
    const baseType = earliest.type
    rows.push({ ...latest, type: baseType, at: earliest.at, seq: earliest.seq })
  }
  for (const event of standalone) {
    rows.push(event)
  }
  rows.sort((a, b) => a.seq - b.seq)
  return rows
}
