import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createLoopEventSource } from './useLoopEventSource'
import type { EventSourceLike, LoopStreamOptions } from './useLoopEventSource'

const fakeInstances: FakeEventSource[] = []

/** Minimal fake EventSource that mimics the browser API surface we use. */
class FakeEventSource implements EventSourceLike {
  onerror: (() => void) | null = null
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  private listeners = new Map<string, Array<(event: { data: string }) => void>>()

  constructor(public url: string) {
    fakeInstances.push(this)
  }

  addEventListener(name: string, listener: (event: { data: string }) => void) {
    const arr = this.listeners.get(name) ?? []
    arr.push(listener)
    this.listeners.set(name, arr)
  }

  close() {
    this.listeners.clear()
  }

  /** Helpers to dispatch events from tests. */
  emitMessage(data: string) {
    this.onmessage?.({ data })
  }

  emitNamed(name: string, data: string) {
    for (const listener of this.listeners.get(name) ?? []) listener({ data })
  }

  emitOpen() {
    this.onopen?.()
  }

  emitError() {
    this.onerror?.()
  }
}

function setup(options: Partial<LoopStreamOptions> = {}) {
  fakeInstances.length = 0
  const events: unknown[] = []
  const errors: string[] = []
  const ends: number[] = []
  const base: LoopStreamOptions = {
    jobId: 'loop-1',
    lastSeq: 0,
    onEvent: (event) => events.push(event),
    onEnd: () => ends.push(1),
    onError: (message) => errors.push(message),
    ...options,
  }
  // A fake setTimeout that immediately invokes the callback (synchronous reconnect).
  // This mirrors setTimeout(..., 0) behavior for testing reconnection logic.
  const fakeTimers = {
    setTimeout: vi.fn((cb: () => void) => {
      cb()
      return 0
    }) as unknown as typeof setTimeout,
    clearTimeout: vi.fn(),
  }
  const handle = createLoopEventSource(
    base,
    (url) => new FakeEventSource(url),
    fakeTimers.setTimeout,
    fakeTimers.clearTimeout,
  )
  handle.connect()
  return { handle, fakeTimers, events, errors, ends }
}

describe('createLoopEventSource', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    fakeInstances.length = 0
  })

  it('opens a stream to the correct URL', () => {
    setup()
    expect(fakeInstances).toHaveLength(1)
    expect(fakeInstances[0].url).toContain('/api/loops/loop-1/events?after=0')
  })

  it('delivers message events to onEvent', () => {
    const events: unknown[] = []
    setup({ onEvent: (e) => events.push(e) })
    fakeInstances[0].emitMessage(JSON.stringify({ seq: 5, type: 'status', at: 'now', payload: { ok: true } }))
    expect(events).toHaveLength(1)
    expect((events[0] as { seq: number }).seq).toBe(5)
  })

  it('closes without reconnecting on an end event', () => {
    const ends: number[] = []
    const { fakeTimers } = setup({ onEnd: () => ends.push(1) })
    const source = fakeInstances[0]
    source.emitNamed('end', JSON.stringify({ seq: 7 }))
    expect(ends).toHaveLength(1)
    expect(fakeTimers.setTimeout).not.toHaveBeenCalled()
  })

  it('shows an error and does not reconnect on loop_error', () => {
    const errors: string[] = []
    setup({ onError: (m) => errors.push(m) })
    const source = fakeInstances[0]
    source.emitNamed('loop_error', JSON.stringify({ message: 'Do not know how to serialize a BigInt' }))
    expect(errors).toContain('Do not know how to serialize a BigInt')
    // A second source should not be created (no reconnect).
    expect(fakeInstances).toHaveLength(1)
  })

  it('reconnects on network error with backoff, then stops at the cap', () => {
    const errors: string[] = []
    setup({ onError: (m) => errors.push(m) })

    // First two network errors: reconnect.
    fakeInstances[0].emitError()
    expect(fakeInstances).toHaveLength(2)
    fakeInstances[1].emitError()
    expect(fakeInstances).toHaveLength(3)

    // Continue until the cap is reached (5 attempts total).
    for (let i = 2; i < 5; i++) {
      const last = fakeInstances[fakeInstances.length - 1]
      last.emitError()
    }
    // The 5th reconnect attempt opens one more source.
    expect(fakeInstances).toHaveLength(6)

    // The next error hits the cap: should report error instead of reconnecting.
    const last = fakeInstances[fakeInstances.length - 1]
    last.emitError()
    expect(fakeInstances).toHaveLength(6)
    expect(errors).toContain('Could not connect to the loop stream. Reload the page to try again.')
  })

  it('resets the backoff window on a successful open', () => {
    setup()
    fakeInstances[0].emitError()
    // The first reconnect attempt opens a new source immediately.
    expect(fakeInstances).toHaveLength(2)
    fakeInstances[1].emitOpen()
    // A subsequent error starts fresh backoff.
    fakeInstances[1].emitError()
    expect(fakeInstances).toHaveLength(3)
  })

  it('disconnect stops the source and prevents reconnects', () => {
    const closed = vi.fn()
    const { handle } = setup()
    fakeInstances[0].close = closed
    handle.disconnect()
    expect(closed).toHaveBeenCalled()

    // An error after disconnect does not create a new source.
    const before = fakeInstances.length
    fakeInstances[0].emitError()
    expect(fakeInstances.length).toBe(before)
  })
})
