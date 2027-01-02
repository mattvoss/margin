# ADR-0005: Single Connection with Serialized Transactions for the Writing Loop Store

## Context

While a writing loop runs, the UI hung: the loop list, the loop page, and the
Activity stream received no database responses. Root cause:
`WritingLoopService.run()` opened a DuckDB connection and held the per-file
promise queue across the entire run, including every LLM role call, reviewer
spawn, and writer retry. Every other read waited behind that queue. Each call
also reopened the connection and replayed the schema, adding overhead to every
SSE poll.

## Decision

One DuckDB instance and connection per resolved database path, cached for the
life of the process. All access goes through `withTx(path, fn)`, which:

1. Opens (or reuses) the connection for `path` — inside the per-path promise
   queue, so concurrent first-time opens don't race on schema creation.
2. Runs `BEGIN`.
3. Calls `fn(tx)` where `tx` exposes `all`, `run`, and `notify`.
4. On success, runs `COMMIT`, then flushes any `notify` registrations to
   `notifyLoop`.
5. On throw, runs `ROLLBACK`. If `ROLLBACK` itself fails, discards the
   connection so the next call reopens it cleanly.

Key rules:

- **Runs never hold a transaction across LLM work.** `run()` opens one short
  transaction for the attempt record, commits, then starts the runner. Each
  runner store call (`appendEvent`, `transitionJob`, etc.) opens its own short
  `withTx`. LLM calls happen outside any transaction.
- **Notifications fire only after `COMMIT`.** `appendEvent` and the transition
  helpers call `tx.notify(loopId)`, and `withTx` emits those notifications
  only after a successful commit. Subscribers never observe uncommitted state,
  and rolled-back transactions emit nothing.
- **Reads use the same queue.** A read is a `withTx` with no writes, or a plain
  `openLoopStore` handle for single-statement seeding in tests. Reads do not
  get a separate connection.
- **Non-reentrant.** Calling `withTx` on a path from within an in-flight
  `withTx` callback deadlocks on the queue. The doc comment documents this;
  the service is structured to avoid it.
- **Shutdown.** `closeLoopDbs()` drains the transaction queues, then disconnects
  and closes each instance.

## Consequences

- Concurrent reads and writes no longer block each other for the duration of a
  model call. The SSE poll, the loop list, and the loop detail page all resolve
  immediately while a run is in progress.
- The `runStores` bypass and `pendingEventWrites` fire-and-forget queue in the
  service are removed; event writes are now awaited `withTx` calls, so ordering
  and shutdown are straightforward.
- One connection per file means a transaction failure that corrupts the
  connection (failed `ROLLBACK`) requires reopening. The `discardLoopDb`
  path handles this.
- A second read connection may be added later if a read is measured as slow
  under load; today all reads are fast point queries.
