# Writing Loop — Live Activity Plan

## Problem

The Activity tab in the loop detail view (`src/components/loops/LoopDetail.tsx`)
is supposed to show all agent activity, but:

1. It shows a blank panel. The Activity `TabsContent` uses `flex-1 p-0` with a
   `ScrollArea className="h-full"` inside. The height does not resolve, so the
   list collapses to zero height. The other tabs use `overflow-auto` on the
   `TabsContent` directly.
2. It only receives round and spawn boundary events (`round_started`,
   `spawn_done`, `needs_input`, `handback`, and similar). The engine never
   records tool calls, model output, or per-spawn start events in production.
   `spawn_started` and `chunk` appear only in tests.

The user wants:

- All agent activity visible in the tab.
- Each entry shown as it completes, not only at the end of the loop.
- Tool calls shown as **running** when they start and changed to **done**
  (or **error**) in place when they return.
- Finished loops still show their stored events.

## Current behavior (verified)

- `src/routes/api.loops.$id.events.ts` polls `service.events(id, lastSeq)`
  every 750 ms and writes each event as SSE. No change needed here.
- `src/server/writing-loop/service.server.ts` `makeRunner()` wraps
  `appendEvent` into the `LoopRunner` store. No change needed here.
- `src/server/writing-loop/runtime.server.ts` (lines ~35-44) runs each agent
  turn with `generateText({ model, system, messages, tools, stopWhen: [isStepCount(8)] })`
  and returns `{ text, toolCalls }` only after the whole turn completes. This
  is why no tool-start signal exists today.
- `src/server/writing-loop/agents.server.ts` (around line 231) calls
  `opts.llm(...)` once per turn and records `spawn_done` from the engine side
  (`engine.server.ts` lines ~147-196). Nothing is recorded at spawn start.
- `LoopDetail.tsx` `EventRow` renders each event as a flat row: timestamp,
  type, and a `key: value` payload summary. It has no grouping or status.

## Design

### 1. Tool-start hook in the LLM wrapper

AI SDK v7.0.176 (`generateText`) supports `onToolExecutionStart` and
`onToolExecutionEnd` callbacks (option A). Each start event carries `callId`,
`toolCall.toolName`, and `toolCall.input`. Each end event carries `callId`,
`toolCall.toolName`, `toolCall.input`, and `toolOutput` (a `TypedToolResult`
or `TypedToolError` distinguishing success from error). This is the chosen
approach: no switch to `streamText` or wrapping tool `execute` is needed.

The wrapper's option type (`LlmFn` in `agents.server.ts`) gains an optional
`onEvent(event)` callback. The runtime forwards SDK events to it, mapping
`onToolExecutionStart` → `{ status: 'running' }` and `onToolExecutionEnd` →
`{ status: 'done' }` or `{ status: 'error' }` (using `toolOutput.type === 'tool-error'`
to distinguish). Events carry `callId`, `toolName`, `argsSummary`, and for
finish, `status` and `error`.

### 2. Event types

All events are written through the existing `appendEvent` path.

| Type | Payload |
| --- | --- |
| `spawn_started` | `spawnId`, `role`, `round`, `blind` |
| `spawn_done` | existing payload, plus `spawnId`, `durationMs` |
| `tool_started` | `callId`, `spawnId`, `role`, `round`, `toolName`, `argsSummary` |
| `tool_finished` | `callId`, `spawnId`, `status` (`ok` \| `error`), `error?`, `durationMs` |

`spawnId` can be the existing spawn record ID if `recordSpawn` returns one;
otherwise generate one per spawn in `agents.server.ts`.

`argsSummary` is built from specific fields, not the raw input:

- `path`, `file`, `filename` → shown as-is
- `query`, `pattern` → shown as-is, truncated
- anything else → keys only, no values
- total summary limited to 160 characters

This keeps large document text out of the activity log.

### 3. Spawn lifecycle

`spawn_started` is emitted in `engine.server.ts` before the agent turn begins,
at the same point `spawn_done` is emitted today. The existing `spawn_done`
events stay as they are, with `spawnId` and `durationMs` added.

### 4. UI

In `LoopDetail.tsx`:

- Fix the blank panel: `TabsContent value="log"` uses `min-h-0 flex-1 overflow-auto p-3`
  and renders rows directly. Remove the `ScrollArea` wrapper.
- Group `tool_started` and `tool_finished` rows by `callId`. A row shows
  **running** until its finish event arrives, then shows **done** or **error**
  (with the error text). Rows update in place; they do not duplicate.
- Group `spawn_started` and `spawn_done` by `spawnId` the same way.
- Other events (`status`, `round_started`, `needs_input`, `handback`, and so on)
  render as they do now.
- Auto-scroll to the newest row only when the user is already at the bottom.
- Keep the empty-state message: "Activity appears as the loop runs."

The SSE route already pushes events in order, so the UI just merges them.

## Non-goals

- No change to the SSE transport, polling interval, or `loop_events` schema.
  The `payload_json` column already accepts new fields.
- No streaming of model text tokens (`chunk` events). Only tool and spawn
  activity, as agreed.
- No change to the draft, handback, or accept flows.
- No reasoning or thinking output.

## Risks

- **Tool-start hook availability.** If neither A nor B is available in the
  installed AI SDK version, option C adds more code. Check first.
- **Event volume.** A loop with many rounds and reviewers can produce many
  rows. The tab should remain responsive; if needed, virtualize later. Not
  in scope now.
- **Ordering.** `tool_started` and `tool_finished` may be appended from
  concurrent spawns. Grouping by `callId` makes the UI independent of order
  within a spawn, but `seq` order is still used for display.
- **Persisted history.** Events written before this change have no `callId`.
  They render as plain rows, as today.

## Verification

- `npm test` covers:
  - A tool call emits `tool_started` then `tool_finished` with the same `callId`
    (`agents.test.ts`).
  - A failing tool emits `tool_finished` with `status: 'error'`.
  - `argsSummary` omits values for unknown fields and truncates long values.
  - Spawn events carry `spawnId` and `durationMs` (`engine.test.ts`).
- Component test: a `tool_started` row changes to done when its
  `tool_finished` arrives; events render in `seq` order; the empty-state text
  shows when there are no events.
- Manual check: open a finished loop, confirm the Activity tab shows its events
  and scrolls. Optionally use the browser-testing skill to confirm the layout
  fix (height is non-zero).

## Files expected to change

- `src/server/writing-loop/runtime.server.ts` (hook)
- `src/server/writing-loop/agents.server.ts` (tool events, spawn IDs)
- `src/server/writing-loop/engine.server.ts` (spawn_started, durationMs)
- `src/server/writing-loop/types.ts` (event callback types)
- `src/components/loops/LoopDetail.tsx` (layout, grouping, rendering)
- Tests: `agents.test.ts`, `engine.test.ts`, and a component test for
  `LoopDetail` (new file if none exists)
