/**
 * In-memory pub/sub for writing loop events.
 *
 * Replaces the 750 ms polling loop in the SSE route with push notifications.
 * Assumption: a single server instance. The ADR documents this and the
 * fallback (a 5 s safety poll in the route) for multi-instance deployments.
 *
 * Notifications are fire-and-forget: they carry only the loop ID. Subscribers
 * re-read from the database as the source of truth, so a missed notification
 * cannot lose an event.
 */
import { EventEmitter } from 'node:events'

const emitter = new EventEmitter()
// Expected concurrent streams: bounded by active browser tabs. Raise the
// limit to avoid MaxListenersExceededWarning under load.
emitter.setMaxListeners(1000)

const channel = (loopId: string) => `loop:${loopId}`

/** Called by the store after an event or status change is committed. */
export function notifyLoop(loopId: string): void {
  emitter.emit(channel(loopId), loopId)
}

/** Subscribe to notifications for a single loop. Returns an unsubscribe fn. */
export function subscribeLoop(loopId: string, callback: (loopId: string) => void): () => void {
  emitter.on(channel(loopId), callback)
  return () => {
    emitter.off(channel(loopId), callback)
  }
}

/** For tests / debugging: number of active listeners for a loop. */
export function listenerCount(loopId: string): number {
  return emitter.listenerCount(channel(loopId))
}
