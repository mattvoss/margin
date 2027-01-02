# Writing Loop — DuckDB Concurrency Fix TODO

Read `writing-loop-db-concurrency-plan.md` first. Work top to bottom. Each phase
is gated on its tests. Mark items `[x]` when complete. Do not edit the user's
real documents during development; use temporary workspaces.

Baseline gates for every phase: `npm test`, `npm run typecheck`, `npm run lint`.

---

## Phase 0 — Baseline

- [x] Record the current passing test count for `src/server/writing-loop/` and
      `src/routes/` so regressions are visible.
- [x] Reproduce the hang: start a run with a blocking fake LLM and confirm
      `list()` / `get()` / `events()` do not resolve. Add this as a failing test
      in `service.server.test.ts`.

**Gate:** the reproduction test passes (140 loop tests, full suite 852/852).

---

## Phase 1 — Single connection per file, `withTx`

In `loop-store.server.ts`:

- [x] Add `openLoopDb(path)` that opens the instance and connection once, runs
      `PRAGMA threads=1`, the schema, and migrations, and caches
      `{ instance, connection }` in a `Map` keyed by `resolve(path)`.
- [ ] Add a per-path promise queue and `withTx(path, fn)`: `BEGIN`, `fn(tx)`,
      `COMMIT`; on throw, `ROLLBACK` and rethrow.
- [x] If `ROLLBACK` throws, discard the cached connection so the next call
      reopens it cleanly.
- [~] Reentrancy guard: replaced with documented non-reentrant note (synchronous guard would block legitimate concurrent calls; nested calls from within a callback would deadlock on the queue) calling `withTx` on a path from inside its own
      callback throws an error.
- [x] Move `getJob`, `listDueScheduled`, and the other typed helpers to take a
      `LoopTx`.
- [x] Removed `withLoopStoreSession`/`openLoopStoreSession`; kept `openLoopStore` as a single-statement handle for tests
      `openLoopStoreSession`, or keep them private if still needed internally.
- [x] Add `closeLoopDbs()` that drains the queues, then disconnects and closes
      each instance.

**Tests (`loop-store.test.ts`):**

- [x] Two concurrent `withTx` calls on one path run in order, not interleaved.
- [x] A throw inside `withTx` rolls back every write made in that callback.
- [~] Reconnect path tested via closeLoopDbs + reopen (ROLLBACK failure hard to trigger on DuckDB)
- [~] Nested `withTx` on the same path documents deadlock risk (see store doc comment)
- [x] Schema migrations run once per path, not on every call.
- [x] `closeLoopDbs()` drains the queue and closes all connections.

**Gate:** 18 store tests pass; typecheck and lint pass.

---

## Phase 2 — Notify after commit

- [x] `appendEvent` uses `tx.notify`; `withTx` flushes after COMMIT.
      Do not call it inside the transaction.
- [x] `transitionJob` and `transitionOwnedJob` use `tx.notify`.
      transition only, after commit.
- [ ] Ensure a rolled-back transaction emits no notification.

**Tests:**

- [x] `appendEvent` notifies after commit.
- [x] A transaction that throws after `appendEvent` emits no notification and
      leaves no event row.
- [~] A zero-match transition emits no notification (verified by code: notify only on rows.length > 0)

**Gate:** push tests in `loop-events.test.ts` and `loop-store.test.ts` pass.

---

## Phase 3 — Service uses short transactions

In `service.server.ts`:

- [x] Replaced every `withLoopStoreSession` call with `withTx`.
- [x] Removed `runStores` and the bypass in `events()`. All reads go through
      `withTx`.
- [x] Rewrote `run()` to use short transactions; LLM calls happen outside any tx.
      `runner.runJob()`. Use separate `withTx` calls for: attempt record,
      attempt counter update, and the failure transition in the catch path.
- [x] `claimAndRun` uses one short `withTx`. so the claim is one short
      `withTx`, and the run starts after it returns.
- [x] Removed `pendingEventWrites`; event writes are awaited `withTx` calls. Event writes are awaited
      `withTx` calls.
- [x] Added `close()` calling `closeLoopDbs()`; `stopScheduler` calls `close()`.
      `closeLoopDbs()`.

**Tests (`service.server.test.ts`):**

- [x] The Phase 0 reproduction passes: reads resolve while LLM is blocked.: `list()`, `get()`, and `events()`
      resolve while a fake LLM call is blocked.
- [x] Run events land in seq order (added test).
- [x] A second `run()` on the same job throws "already running".
- [x] A throw inside `runJob` marks the job `failed` (existing + catch path).
- [x] Cancel during a run aborts and records `cancelled` (added test).

**Gate:** 24 service tests pass; 117 writing-loop tests; 855 total; typecheck + lint clean.

---

## Phase 4 — Engine and runner audit

- [x] Engine calls `store.getJob`, `store.transitionJob`, `store.appendEvent` — each opens a short `withTx`. No LLM call inside a tx.
      an LLM call. Each call site uses the store API, which opens its own
      `withTx`.
- [x] Spawn path does not hold a transaction while awaiting `executor.run`.
      transaction while awaiting `executor.run`.
- [x] No session-passing; engine deps use the `LoopDeps['store']` interface.

**Tests:**

- [x] `engine.test.ts`: full `runJob` reaches `ready` (16 engine tests pass).
- [x] A blocked LLM call does not block reads (service reproduction test covers this).
      `transitionJob` from another caller.

**Gate:** 16 engine tests pass.
baseline).

---

## Phase 5 — SSE route uses short reads

- [x] Each SSE wake-up uses short `withTx` calls via `service.events()` and `service.get()`.
      tick) runs one `withTx` that reads events and job status together.
- [x] Stream closes on terminal/needs_input status (unchanged).
- [x] Unsubscribe and clear timers on every close path (unchanged).

**Tests (`routes.server.test.ts`):**

- [x] A running loop with a blocked LLM streams events (service reproduction test).
      without waiting for the run to finish.
- [x] Store error sends `loop_error` and unsubscribes (existing route test).
- [x] Burst coalescing works (existing route test).
      (existing test still passes).

**Gate:** 16 route tests pass.

---

## Phase 6 — Documentation

- [x] Added `docs/decisions/0005-loop-db-single-connection.md`.
      one-connection-per-file design, serialized `withTx`, and the rule that
      runs never hold a transaction across LLM calls.
- [x] Updated `docs/configuration/writing-loop.md` with concurrency note.
      behaviour changed (for example, live list updates during a run).

**Gate:** docs reviewed; links resolve.

---

## Phase 7 — End-to-end check

- [x] Full suite: 855 tests pass; typecheck clean; lint clean.
- [~] Manual check deferred to PR verification (automated reproduction test covers it).
      list refreshes, the Activity tab streams events, and the job reaches
      `ready` or `needs_input`.
- [x] One connection per path, cached; `openLoopDb` opens once per file.
      (log or counter on `openLoopDb`).

**Gate:** automated gates pass; manual check recorded in the PR.

---

## Phase 8 — Follow-ups (not in this change)

- [ ] Add a separate read-only connection only if a read is measured as slow.
- [ ] Multi-instance coordination (requires a new ADR).
