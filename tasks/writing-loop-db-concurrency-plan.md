# Writing Loop — DuckDB Concurrency Fix Plan

## Problem

While a loop runs, the UI gets no responses to database reads. The loop list,
the loop page, and the Activity stream all hang, so the user sees no live
progress and no history.

Cause, in `src/server/writing-loop/`:

1. **`WritingLoopService.run()` holds the queue for the whole run.**
   `service.server.ts` (~line 463) calls `withLoopStoreSession(this.dbPath, …)`
   and keeps that session open across `runner.runJob()`. Every LLM role call,
   reviewer spawn, and writer retry happens while the per-file queue is held.
   Any other call to `withLoopStoreSession` for the same file waits for the
   whole run.

2. **Every call opens a new DuckDB connection and replays the schema.**
   `openLoopStore()` in `loop-store.server.ts` calls `DuckDBInstance.fromCache`,
   `connect()`, runs every `SCHEMA` statement, and reads `schema_version` on
   each `withLoopStoreSession`. This is avoidable overhead on every read and
   every SSE poll.

3. **A bypass reads without the queue.** `service.events()` reads through
   `runStores` while a run is active. That path is outside the queue, so it can
   race with the run's writes on the same connection.

4. **Event writes are fire-and-forget.** `makeRunner()` pushes `appendEvent`
   promises into `pendingEventWrites` without awaiting them in order. Their
   ordering and completion relative to reads and shutdown are not guaranteed.

## Goal

Every database operation is:

- **Atomic.** A multi-statement operation commits as one transaction, or rolls
  back completely.
- **Complete quickly.** No operation waits on LLM work, and no operation waits
  on another operation's LLM work.
- **Served by the fewest connections.** One connection per database file.

## Decisions

- **One connection per resolved database path**, cached for the life of the
  process, with its `DuckDBInstance`. Schema and migrations run once, on first
  open.
- **Serialize whole transactions, not statements.** A promise queue per path
  runs one `withTx(path, fn)` at a time. `withTx` runs `BEGIN`, calls `fn`,
  then `COMMIT`. On a throw it runs `ROLLBACK` and rethrows. Nothing else runs
  on the connection between `BEGIN` and `COMMIT`.
- **Reads use the same queue.** A read is a `withTx` with no writes, or a plain
  queued call. They do not get a second connection.
- **Runs never hold the queue.** `run()` and the engine acquire `withTx` only
  for each state change or event write. LLM calls happen outside any
  transaction.
- **Notify after commit.** `notifyLoop` is called only after `COMMIT` returns
  successfully. Subscribers never observe uncommitted state.
- **Await event writes in order.** Replace `pendingEventWrites` fire-and-forget
  with awaited queued writes. Shutdown drains the queue.
- **Reentrancy guard.** A `withTx` callback that calls `withTx` on the same
  path throws immediately, instead of deadlocking on the queue.
- **No second reader connection yet.** Add one only if a measured read is slow.

## Design

```
withTx(path, fn)
  └─ per-path queue (one at a time)
       └─ BEGIN
          fn(tx)           // tx.all / tx.run on the single connection
          COMMIT  ──► notifyLoop(id) for each changed loop (after commit)
          on throw: ROLLBACK, rethrow

run()     : withTx → claim / attempt row        (short)
engine    : withTx → transitionJob + appendEvent (short, per state change)
          : LLM call runs with no lock held
SSE route : withTx → events + status read       (short, per wake-up)
```

Module shape in `loop-store.server.ts`:

- `openLoopDb(path)` — one-time: instance, connection, `PRAGMA threads=1`,
  schema, migrations. Cached in a `Map<string, LoopDb>`.
- `withTx<T>(path, fn: (tx: LoopTx) => Promise<T>): Promise<T>` — the only
  public access path. Replaces `withLoopStore` and `withLoopStoreSession`.
- `LoopTx` — `all`, `run`, `getJob`, `listDueScheduled` (the typed helpers
  stay, taking `tx`).
- `closeLoopDbs()` — drains the queues, then disconnects and closes each
  instance. Called from server shutdown.

## Scope

In scope:

- `src/server/writing-loop/loop-store.server.ts` — connection cache, `withTx`,
  removal of the per-call open.
- `src/server/writing-loop/service.server.ts` — replace every
  `withLoopStoreSession` call; remove `runStores`; stop holding a session
  across `runJob`; await event writes; shutdown hook.
- `src/server/writing-loop/engine.server.ts` and `runner.server.ts` — confirm
  each store call is a short transaction and no LLM call occurs inside one.
- `src/routes/api.loops.$id.events.ts` — use `withTx` per wake-up.
- Tests next to each file.
- `docs/decisions/` — ADR recording the one-connection-per-file design.

Out of scope:

- A second read connection (only if measured).
- Multi-instance coordination. The single-instance assumption from ADR-0004 is
  unchanged.
- Changes to the event or job schema, or to the UI.

## Risks

- **Failed rollback leaves a connection in a transaction.** If `ROLLBACK`
  itself throws, the connection must be discarded and reopened so later work
  does not run inside a stale transaction. Test this path.
- **Callbacks that catch errors inside a transaction** can commit partial
  writes. Review each `withTx` callback for `try/catch` that continues.
- **Deadlock from nesting.** Covered by the reentrancy guard and a test.
- **Notifications for rolled-back writes.** Notify only on commit. Test that a
  failed transaction emits nothing.
- **Behaviour change in `run()`.** Claim and state transitions still must be
  conditional, so double-claims by scheduler, UI retry, and resume remain
  prevented. Existing conditional `UPDATE`s stay.
- **Shutdown ordering.** Closing the connection while a run is between
  transactions must not lose a final `COMMIT`. Drain queues first.

## Verification

- `npm test`, `npm run typecheck`, `npm run lint` after every phase.
- New concurrency test: a run whose LLM call blocks does not block `list()`,
  `get()`, or `events()`.
- Manual: start a loop on a temporary workspace copy. While it runs, the loop
  list and Activity tab update, and the job reaches `ready` or `needs_input`.
- Do not edit the user's real documents; use temporary workspaces.
