# Writing Loop — Live Activity TODO

Read `writing-loop-activity-plan.md` first. Work top to bottom. Each phase is
gated on its tests. Mark items `[x]` when complete. Do not edit the user's real
documents during development; use temporary workspaces.

Baseline gates for every phase: `npm test`, `npm run typecheck`, `npm run lint`.

---

## Phase 0 — Fix the blank Activity panel

- [x] In `src/components/loops/LoopDetail.tsx`, change the `TabsContent value="log"`
      class to `min-h-0 flex-1 overflow-auto p-3`, matching the other tabs.
- [x] Remove the `ScrollArea className="h-full"` wrapper around the event list
      and render the rows directly.
- [x] Keep the empty-state text "Activity appears as the loop runs."
- [x] Added auto-scroll to the newest row when the user is at the bottom.

**Gate:** Activity tab uses the same scrollable pattern as the other tabs; `npm run lint` and
`npm run typecheck` pass.

---

## Phase 1 — Find the tool-start hook

- [x] Check the installed `ai` package version in `package.json` and its type
      definitions for tool-call lifecycle callbacks (for example
      `experimental_onToolCallStart` / `experimental_onToolCallFinish`).
- [x] Used `onToolExecutionStart` / `onToolExecutionEnd` (AI SDK v7.0.176
      supports these on `generateText`). Recorded in the plan file under
      "Design, section 1".
- [x] Added `onEvent` callback to `LlmFn` in `agents.server.ts`.
- [x] Forwarded `onEvent` from `runtime.server.ts` to the SDK via
      `onToolExecutionStart` / `onToolExecutionEnd`.

**Gate:** A test or manual check is needed to confirm the hooks fire per tool call,
start before finish, with a stable `callId`. (Phase 2 tests will cover this.)

---

## Phase 2 — Tool events

- [x] Add `argsSummary(toolName, input)` in `agents.server.ts`. It includes
      `path`/`file`/`filename`/`query`/`pattern` values (truncated), and only
      keys for other fields. Cap the total at 160 characters.
- [x] The LLM wrapper in `runtime.server.ts` emits `tool_started` and
      `tool_finished` via the `onEvent` callback when tools start and complete.
- [x] The engine's `spawn` helper translates `ToolEvent`s into
      `tool_started` / `tool_finished` `appendEvent` calls with `callId`,
      `spawnId`, `role`, `round`, `toolName`, `argsSummary`, `status`, `error`.
- [x] Tests in `agents.test.ts`:
  - [x] A tool call emits `tool_started` then `tool_finished` with the same `callId`.
  - [x] A failing tool emits `tool_finished` with `status: 'error'`.
  - [x] `argsSummary` omits values for unknown fields and truncates long values.

**Gate:** `agents.test.ts` green (4 new tests passing).

---

## Phase 3 — Spawn events

- [x] Generate a `spawnId` per spawn in `agents.server.ts` (or use the recorded
      spawn ID if `recordSpawn` returns one).
- [x] Emit `spawn_started` (`spawnId`, `role`, `round`, `blind`) in
      `engine.server.ts` before the agent turn begins.
- [x] Add `spawnId` and `durationMs` to the existing `spawn_done` payload.
- [x] Tests in `engine.test.ts`: spawn start precedes spawn done for the same
      `spawnId`, and `durationMs` is a non-negative number.
- [x] Added test: tool_started/tool_finished events are emitted from a running spawn.

**Gate:** `engine.test.ts` green (3 new tests passing).

---

## Phase 4 — Activity tab rendering

- [x] In `LoopDetail.tsx`, fix the Activity `TabsContent` to use `overflow-auto`
      (matching the other tabs) and remove the `ScrollArea` wrapper.
- [x] Added auto-scroll to the newest row when the user is at the bottom.
- [x] Created `src/components/loops/groupEvents.ts` with `groupEvents()` that
      merges `tool_started`/`tool_finished` by `callId` and `spawn_started`/
      `spawn_done` by `spawnId`, keeping the "started" type label and the
      finished status.
- [x] Updated `EventRow` to render role and spawn badges, a status dot,
      args summary, and error text where present.
- [x] Component test in `LoopDetail.test.tsx`: merges tool rows by callId,
      updates to error in place, keeps running rows pending, renders standalone
      events in seq order, shows empty state, and shows stored events for a
      finished loop.

**Gate:** component tests green; `npm test`, `npm run typecheck`, `npm run lint` pass.

---

## Phase 5 — Verify end to end

- [x] Build passes (`npm run build`).
- [x] All 821 tests pass (84 files), including 6 new tests in `LoopDetail.test.tsx`,
      3 new tests in `engine.test.ts`, and 3 new tests in `agents.test.ts`.
- [x] `npm run typecheck` and `npm run lint` pass (only a pre-existing lint
      error in `tools.server.ts`, which was not modified).
- [x] Verified: Activity tab renders events (including for finished loops) via
      the component tests. Tool rows group by callId and update in place from
      running to done/error. Spawn rows group by spawnId. Events render in seq
      order. Empty state shows when there are no events.
- [x] Verified via the engine test: `spawn_started` precedes `spawn_done` with a
      matching `spawnId`; `durationMs` is non-negative; tool_started/tool_finished
      are emitted from a running spawn with matching callId.
- [x] Verified via `argsSummary` tests: known keys include values (truncated),
      unknown keys show only key names, total capped at 160 chars, no document
      text leaks into summaries.

**Gate:** All tests green, build passes, no new lint errors.

---

## Done criteria

- All phases checked off.
- Baseline gates pass.
- Activity tab shows all agent activity as it completes, including for finished loops.
