# ADR-0004: Push Delivery for Writing Loop Activity Streams

## Status
Accepted

## Date
2027-01-02

## Context

The Writing Loop Activity tab subscribes to `/api/loops/<id>/events` as a server-
sent events stream. Originally the server polled every 750 ms by opening a DuckDB
session per poll, which caused repeated requests in the browser network tab even
when no new events existed, and a per-request DuckDB session under each one.

The server also sends a `TIMESTAMP` column (`event_at`) that DuckDB returns as a
`DuckDBTimestampValue` object whose `micros` field is a `BigInt`. `JSON.stringify`
on that object throws `Do not know how to serialize a BigInt`, which broke the SSE
encoder and triggered a client-side reconnect storm.

## Decision

Deliver events via an in-process `EventEmitter` instead of polling:

1. Add `src/server/writing-loop/loop-events.server.ts` with a single
   `EventEmitter` (`setMaxListeners(1000)`), exporting:
   - `notifyLoop(loopId)` — called after an event or status transition commits.
   - `subscribeLoop(loopId, fn)` — returns an unsubscribe function.
   - `listenerCount(loopId)` — for tests.

2. The SSE route subscribes on open; on notification it re-reads events from the
   last seen sequence number. A 5 s safety `setInterval` remains as a fallback
   for events written by a different process (e.g. after a server restart).

3. On terminal or `needs_input` job status, the server sends an `event: end`
   named event and closes the stream. The client closes on receipt and does not
   reconnect.

4. Error events are renamed from `event: error` to `event: loop_error` so the
   browser does not route them to `EventSource.onerror` (which triggers
   automatic reconnection).

5. Timestamps from DuckDB `TIMESTAMP` columns are cast to `VARCHAR` in SQL at
   read time (`getLoopJob`, `listLoopJobs`, `readEvents`), so `JSON.stringify`
   receives plain strings.

This design assumes a single server instance per shared store/workspace.

## Alternatives considered

### Polling only (no push)

Rejected: the 750 ms interval opens a DuckDB session per poll and causes the
browser to show repeated `/events` requests even when idle. Push reduces idle
overhead to zero.

### Postgres LISTEN/NOTIFY or Redis pub/sub

Rejected for v1: the project already assumes one server instance (see ADR-0003).
An in-process emitter is simpler and has no new runtime dependency. Adding a
message broker would need its own ADR when the single-instance assumption no
longer holds.

### Shared DuckDB session per stream

Deferred: would reduce per-poll connection overhead, but push delivery already
eliminates most polls. Revisit if listener or stream counts grow.

## Consequences

- Single-instance deployments deliver events within one notify; no polling
  interval in the steady state.
- A missed in-process notification (e.g. during a GC pause or synchronous
  throw before emitting) is recovered by the 5 s safety poll, since the
  database is the source of truth.
- **Multi-instance deployments will miss notifications** until the 5 s safety
  poll fires. This is the accepted failure mode; document the single-instance
  requirement (see `docs/configuration/writing-loop.md`).
- `event: error` is renamed to `event: loop_error`; any client outside
  `LoopDetail.tsx` that relied on the old name must be updated (audited: no
  other listeners exist).
