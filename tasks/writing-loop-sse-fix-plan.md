# Writing Loop — Event Stream and Schema Fix Plan

## Problem

Starting a writing loop fails immediately, and the Loop page keeps calling
`/api/loops/<id>/events` in a loop. Three separate defects combine:

1. **Invalid tool schema fails the run before any LLM call.**
   `src/server/writing-loop/tools.server.ts` line 236 (`add_comment`) uses
   `z.array(z.string)` without the call `()`. Zod 4.6.5 fails when the AI SDK
   converts tool schemas to JSON Schema: `Cannot read properties of undefined
   (reading 'def')`. `LoopService.run()` catches it and marks the job `failed`
   with that text as `stop_reason`.

2. **Event timestamps are not JSON-serializable.**
   `readEvents()` in `src/server/writing-loop/loop-store.server.ts` (around
   line 510) returns `event_at` as a raw DuckDB `TIMESTAMP` value. DuckDB gives
   an object (`DuckDBTimestampValue`) whose `micros` field is a BigInt.
   `sse()` then throws `Do not know how to serialize a BigInt`.

3. **The event stream never ends, and errors trigger reconnects.**
   - `src/routes/api.loops.$id.events.ts` polls every 750 ms until the client
     disconnects. It never checks for a terminal or paused job, so every open
     Loop page holds a connection and a DuckDB session open indefinitely.
   - The catch block sends `event: error`. The browser routes named `error`
     events to `EventSource.onerror`.
   - `src/components/loops/LoopDetail.tsx` (`connect()`, lines ~131–156)
     reopens the stream on every `onerror`. The backoff only resets on
     `onmessage`, so a failing job produces repeated requests up to a 30 s
     interval. A clean server close also reconnects, because `EventSource`
     retries by default.

## Decisions

- **Schema:** fix the typo in place. Add a regression test that converts every
  tool's `inputSchema` with `z.toJSONSchema`. Do not change the tool contract.
- **Timestamps:** cast `event_at` to text in SQL (`CAST(event_at AS VARCHAR)`),
  matching how other columns are returned as strings. Audit the other
  `TIMESTAMP` reads in the loop store; `String()` on a DuckDB timestamp
  produces `[object Object]`.
- **Stream end:** the server sends a named `end` event and closes. Terminal
  statuses are `ready`, `accepted`, `rejected`, `failed`, and `cancelled`.
  `needs_input` also closes, because the user must act and `resume` opens a
  new stream.
- **Error event:** rename the server error event to `loop_error`. Named
  `error` events must not reach `EventSource.onerror`.
- **Client:** close on `end` and on `loop_error`. Retry only on network
  failures, with a capped number of attempts and the existing backoff.
- **Push delivery:** replace the 750 ms poll with in-process notification.
  The project assumes a single server instance, so an in-memory emitter is
  sufficient.
  - `appendEvent` emits `loop:<loopId>` only after the insert commits, never
    before.
  - The SSE route subscribes for the lifetime of the stream and reads
    `events(id, lastSeq)` when notified. Notifications carry no payload, so the
    database stays the source of truth and a missed notification cannot drop
    an event.
  - A slow safety poll (5 s) remains as a fallback for events written by a
    different process, for example after a restart. It is not the primary
    delivery path.
  - Status changes that do not append an event (for example a cancel that only
    transitions the job) must also notify. Emit from `transitionOwnedJob` on
    success.
- **Stream termination** is checked on every wake-up, using the job status read
  in the same session as the events.
- **Single instance is documented, not enforced.** The ADR and
  `docs/configuration/writing-loop.md` state the requirement. The server does
  not detect or reject a second instance.

## Design

```
appendEvent() ──commit──► loopEvents.emit(`loop:${loopId}`)
                                │
SSE route (per stream) ◄────────┘  on notify or 5 s safety tick:
    lastSeq = max(lastSeq, …)        events(id, lastSeq) → send each
    status terminal/needs_input?  → send `end`, unsubscribe, close
```

- New module `src/server/writing-loop/loop-events.server.ts` holds a single
  `EventEmitter` with `setMaxListeners` raised to cover expected concurrent
  streams. It exports `notifyLoop(loopId)` and `subscribe(loopId, fn)`, where
  `subscribe` returns an unsubscribe function.
- Unsubscribe on every close path: client abort, `end`, `loop_error`, and
  `cancel()`.
- Under a store error, the route must still unsubscribe and close.

## Scope

In scope:
- `src/server/writing-loop/tools.server.ts`
- `src/server/writing-loop/loop-store.server.ts`
- `src/server/writing-loop/loop-events.server.ts` (new)
- `src/routes/api.loops.$id.events.ts`
- `src/components/loops/LoopDetail.tsx`
- `docs/decisions/` (new ADR for the single-instance push design)
- `docs/configuration/writing-loop.md` (single-instance requirement for live
  activity)
- Tests next to each file

Out of scope:
- Multi-instance delivery (for example Postgres LISTEN/NOTIFY or Redis). This
  would need a new ADR before starting.
- Sharing one DuckDB session across streams. Revisit after push delivery
  reduces read volume.
- Retrying the stuck `failed` job. Use the existing retry action after the fix.

## Coordination

The Live Activity work (`tasks/writing-loop-activity-*.md`) is committed, and
the working tree is clean. Start from the current `HEAD` (`1c917e8`). Keep the
`LoopDetail.tsx` edit to the `connect()` effect and the `onerror` handling.

## Risks

- A stream closed on `needs_input` must reopen correctly after `resume`.
  The client needs to reconnect when the job status changes, not only on
  `onerror`.
- Changing the error event name affects any client code that listens for
  `error`. Search for listeners before renaming.
- Terminal detection must read job status from the same store session as
  the event read, or a status change between the two reads can end the stream
  early.
- Multi-instance deployments miss pushes until the 5 s safety poll. The ADR
  records this as the accepted failure mode.

## Verification

- `npm test`, `npm run typecheck`, `npm run lint` for every phase.
- Manual: start a loop on a temporary workspace copy, confirm the job reaches
  `ready` or `needs_input`, confirm the network tab shows one events request
  that ends with `event: end`.
