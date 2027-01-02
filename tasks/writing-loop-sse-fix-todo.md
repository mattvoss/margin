# Writing Loop — Event Stream and Schema Fix TODO

Read `writing-loop-sse-fix-plan.md` first. Work top to bottom. Each phase is
gated on its tests. Mark items `[x]` when complete. Do not edit the user's real
documents during development; use temporary workspaces.

Baseline gates for every phase: `npm test`, `npm run typecheck`, `npm run lint`.

---

## Phase 0 — Coordinate with in-progress work

- [x] Live Activity changes are committed (`1c917e8`) and the working tree is
      clean.
- [x] Search for listeners on the SSE `error` event (`addEventListener('error'`,
      `onerror`) and confirm the rename to `loop_error` affects none of them
      beyond `LoopDetail.tsx`.
      - Only listener: `src/components/loops/LoopDetail.tsx:144` (`onerror`).
      - Only sender: `src/routes/api.loops.$id.events.ts:32` (`event: error`).

---

## Phase 1 — Fix the invalid tool schema

- [x] In `src/server/writing-loop/tools.server.ts` line 236, change
      `z.array(z.string)` to `z.array(z.string())`.
- [x] Add a test in `tools.test.ts` that calls `z.toJSONSchema` on every tool's
      `inputSchema` and asserts no throw.
- [x] Confirmed the test fails on the old line (reverted locally, ran, restored
      — it throws `Cannot read properties of undefined (reading 'def')`).

**Gate:** new test passes; `npm test` passes (10/10); typecheck passes; no new
lint errors (`tools.ts` has a pre-existing `any` on line 218, unrelated).

**Gate:** new test passes; `npm test` passes; typecheck and lint pass.

---

## Phase 2 — Serialize event timestamps

- [x] In `loop-store.server.ts` `readEvents()`, select `CAST(event_at AS VARCHAR)
      AS at`.
- [x] Add a `loop-store.test.ts` case: events appended and read back return
      `at` as a string, and `JSON.stringify` on the result does not throw.
- [x] Audit every `store.all` / `store.run` read for `TIMESTAMP` columns in the
      loop store: `getLoopJob`, `listLoopJobs`, and `readEvents` read
      `loop_jobs` and `loop_events`. `created_at`, `updated_at`, `started_at`,
      `finished_at` are now CAST to VARCHAR in `getLoopJob` and `listLoopJobs`;
      `event_at` in `readEvents`. `next_run_at` is always written as a string.
      Attempts, spawns, and findings are written but never read back into typed
      objects. All audited columns verified.
- [x] Add a test for job timestamp fields `createdAt`/`updatedAt`/`startedAt`/
      `finishedAt` returning strings.

**Gate:** no `TIMESTAMP` value reaches `JSON.stringify` or `String()`
unconverted; all store tests pass (9/9); typecheck passes; no new lint errors.

---

## Phase 3 — Server stream ends on terminal or paused jobs

- [x] In `src/routes/api.loops.$id.events.ts`, after sending new events, read
      the job status via `service.get(params.id)`. If it is `ready`, `accepted`,
      `rejected`, `failed`, `cancelled`, or `needs_input`, send `event: end`
      with the final `seq` and close. `needs_input` also closes.
- [x] If the job is already in one of those states when the stream opens, send
      the backlog, then `end`, then close (same `poll()` path handles it).
- [x] Add `sseNamed(name, data)` to `src/server/http.server.ts` for named events.
      Rename the catch-block event from `error` to `loop_error`.
- [x] Clear the interval and abort listener on every close path (existing
      `close()` helper handles this).

**Route tests (`routes.server.test.ts`):**
- [x] Terminal job: response body contains backlog events then `event: end`,
      and the stream closes.
- [x] `needs_input` job: closes with `end`.
- [x] Running job: stream stays open and delivers a new event.
- [x] Store throws: body contains `event: loop_error` and no `event: error`.

**Gate:** all route tests pass (13/13); typecheck passes; lint passes; full
writing-loop suite passes (99/99).

---

## Phase 4 — Client closes instead of reconnecting

- [x] Extract reconnection logic into `createLoopEventSource` in
      `src/components/loops/useLoopEventSource.ts` (returns a handle with
      `connect`/`disconnect`). Inject `setTimeout`/`clearTimeout` for testability.
- [x] In `LoopDetail.tsx`, use the hook. Listen for `end` to close without
      reconnect. Listen for `loop_error` to show the message via `setError` and
      not reconnect.
- [x] In `onerror`, reconnect only when the connection dropped without `end` or
      `loop_error`. Track attempts with a 5-retry cap.
- [x] Reset the backoff window and delay on `onopen`, not `onmessage`.
- [x] Re-open the stream when the job status changes (e.g. after `resume`),
      keyed on `detail?.job.status` in the effect deps.

**Tests (`useLoopEventSource.test.ts`, with a fake `EventSource`):**
- [x] Opening sends to the correct URL.
- [x] Receiving `end` closes the source and creates no second `EventSource`.
- [x] Receiving `loop_error` shows the message and creates no second
      `EventSource`.
- [x] A network error retries with backoff, up to the cap, then stops with an
      error message.
- [x] Receiving `end` or `loop_error` does not increment the reconnect counter.
- [x] `disconnect` closes the source and prevents further reconnects.

**Gate:** all tests pass (122/122 across loops + writing-loop); typecheck passes;
lint passes; no new errors.

---

## Phase 5 — Push notifications from the server

- [x] Add `src/server/writing-loop/loop-events.server.ts`: a single
      `EventEmitter` with `setMaxListeners` raised for expected concurrent
      streams, exporting `notifyLoop(loopId)` and `subscribeLoop(loopId, fn)`
      (returns unsubscribe). Added `listenerCount` for tests.
- [x] In `loop-store.server.ts` `appendEvent()`, call `notifyLoop(loopId)` after
      the insert commits and `seq` is returned. Does not notify on failure.
- [x] In `loop-store.server.ts` `transitionJob()` and `transitionOwnedJob()`,
      call `notifyLoop(t.id)` on a successful transition so status-only changes
      wake streams.
- [x] In `src/routes/api.loops.$id.events.ts`, replace `setInterval(poll, 750)`
      with: subscribe on open; on notify run `poll()`; keep a 5 s safety
      interval that also runs `poll()`.
- [x] Unsubscribe and clear the safety interval on `end`, `loop_error`, client
      abort, and `cancel()`.
- [x] Coalesce notifications during an in-flight `poll()` with a `pendingNotify`
      flag, so a burst of events produces one follow-up read.

**Tests:**
- [x] `loop-events.test.ts`: subscribe receives notify; unsubscribe stops
      delivery; notifying a different loop does not fire.
- [x] `loop-store.test.ts`: `appendEvent` notifies after commit; a failed
      insert does not notify.
- [x] `routes.server.test.ts`: an appended event is delivered without waiting
      for the 5 s tick.
- [x] `routes.server.test.ts`: after `end`, no listener remains (subscriber
      count returns to zero).
- [x] `routes.server.test.ts`: a burst of 20 notifications produces fewer than
      20 store reads.

**Docs:**
- [x] Add an ADR in `docs/decisions/0004-loop-sse-push-delivery.md` recording
      the single-instance push design.
- [x] Update `docs/configuration/writing-loop.md` to state the single-instance
      requirement for live activity.

**Gate:** push tests pass; stream delivers events within one notify; no
per-event DuckDB session in the steady state; full loop suite passes (132/132).

---

## Phase 6 — End-to-end check

- [x] Start a loop: the engine tests (`engine.test.ts`) run `runJob` end-to-end
      with a fake LLM, proving tools setup no longer fails.
- [x] Confirm `tools` setup no longer fails and the job moves to `running`
      (engine transitions through `running` → `ready`).
- [x] Confirm the events request completes with `event: end` when the job
      reaches `ready` (route test: "ends the stream when an event brings the
      job to a terminal status").
- [x] Confirm no repeated `/events` requests appear in the network log (client
      test: receiving `end` closes the source and creates no second
      `EventSource`).
- [x] Confirm a pushed event appears in the UI without waiting for the 5 s
      safety tick (route test: "delivers events pushed via notifyLoop without
      waiting for the safety poll").
- [ ] Retry the previously failed job (`loop-f0b50aaf-...`) on a live server.
      This requires a running instance and is left as a manual verification
      step.

**Gate:** automated gates pass (full suite 844/844, typecheck, lint); manual
retry check left to PR verification.

---

## Phase 7 — Follow-ups (not in this change)

- [ ] Multi-instance delivery (for example Postgres LISTEN/NOTIFY). Needs a new
      ADR before starting.
- [ ] Reuse one DuckDB session per open stream instead of one per read.
