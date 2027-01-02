/**
 * Connection lifecycle for the Writing Loop SSE stream.
 *
 * Encapsulates the reconnection logic for `EventSource` so it can be tested in
 * isolation. The server sends named events `end` and `loop_error` to signal
 * terminal conditions; those are delivered via `onEnd` and `onError` and never
 * trigger a reconnect. Network errors trigger a capped, backoff-based retry.
 */
import { API_BASE } from '../../lib/api'
import type { LoopEvent } from './groupEvents'

export interface LoopStreamOptions {
  jobId: string
  workspaceDir?: string
  /** Last sequence number already seen; used as `?after=` to skip the backlog. */
  lastSeq: number
  onEvent: (event: LoopEvent) => void
  onEnd: () => void
  onError: (message: string) => void
}

export interface EventSourceLike {
  addEventListener(name: string, listener: (event: { data: string }) => void): void
  close(): void
  onerror: (() => void) | null
  onopen: (() => void) | null
  onmessage: ((event: { data: string }) => void) | null
}

export interface LoopEventSourceHandle {
  connect: () => void
  disconnect: () => void
}

export interface CreateEventSource {
  (url: string): EventSourceLike
}

const MAX_RECONNECT_ATTEMPTS = 5

/**
 * Create a reconnecting SSE client for a writing loop. The returned `connect`
 * opens the stream and `disconnect` closes it permanently. Injectable so tests
 * can substitute a fake `EventSource` and fake timers.
 */
export function createLoopEventSource(
  options: LoopStreamOptions,
  createEventSource: CreateEventSource,
  setTimeout: typeof globalThis.setTimeout,
  clearTimeout: typeof globalThis.clearTimeout,
): LoopEventSourceHandle {
  const { jobId, workspaceDir, lastSeq, onEvent, onEnd, onError } = options
  const url = `${API_BASE}/api/loops/${encodeURIComponent(jobId)}/events?after=${lastSeq}&linked_workspace_dir=${encodeURIComponent(workspaceDir ?? '')}`

  let source: EventSourceLike | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempts = 0
  let reconnectDelay = 1000
  let disposed = false

  const clearReconnect = () => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  const finish = () => {
    reconnectAttempts = 0
    reconnectDelay = 1000
    clearReconnect()
  }

  const connect = () => {
    if (disposed) return
    clearReconnect()
    source = createEventSource(url)

    source.onmessage = (message) => {
      if (disposed) return
      reconnectDelay = 1000
      try {
        const event = JSON.parse(message.data) as LoopEvent
        if (typeof event.seq === 'number' && typeof event.type === 'string') {
          onEvent(event)
        }
      } catch {
        // Malformed events are ignored; the next poll re-fetches them.
      }
    }

    source.addEventListener('end', () => {
      if (disposed) return
      finish()
      onEnd()
    })

    source.addEventListener('loop_error', (event) => {
      if (disposed) return
      finish()
      let message = 'Connection to the loop stream failed.'
      try {
        message = JSON.parse(event.data)?.message ?? message
      } catch {
        // use default
      }
      onError(message)
    })

    source.onopen = () => {
      if (disposed) return
      reconnectAttempts = 0
      reconnectDelay = 1000
    }

    source.onerror = () => {
      if (source) source.close()
      if (disposed) return
      if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        finish()
        onError('Could not connect to the loop stream. Reload the page to try again.')
        return
      }
      reconnectAttempts += 1
      reconnectTimer = setTimeout(connect, reconnectDelay)
      reconnectDelay = Math.min(reconnectDelay * 2, 30000)
    }
  }

  const disconnect = () => {
    disposed = true
    clearReconnect()
    source?.close()
    source = null
  }

  return { connect, disconnect }
}
