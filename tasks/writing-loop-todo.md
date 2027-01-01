# Writing Loop — Implementation TODO

Read `writing-loop-plan.md` in this directory first. Work top to bottom; keep
each phase gated on its tests. Mark items `[x]` as completed. Do not edit the
user's real documents during development tests; use temporary workspaces.

Upstream reference (pinned commit `dfd44eca49768123d57190d44e20c26ec18f928f`,
Apache-2.0): `https://github.com/haowjy/creative-writing-skills`.
Raw files:
- `skills/writing-loop/SKILL.md`
- `skills/iceberg-theory/resources/clean_read.py`, `comment.py`
- `skills/style-creator/scripts/style_stats.py`
- `skills/kb-capture/scripts/kb_metrics.py`
- `plugin/claude/skills/ai-checker/scripts/ai_check.py` (+ `backends/meld.py`)
- `skills/{draft-separately,story-workflow,press,story-memory,creative-writing-craft,worldbuilding}/SKILL.md` and resources
- `plugin/claude/agents/*.md` (role descriptions)

Baseline gates for every phase: `npm test`, `npm run typecheck`, `npm run lint`.

---

## Phase 0 — Shared comment grammar and editor extension

- [x] Create `src/lib/skills/markdownComments.ts`:
  - [x] Scanner/tokenizer for block and inline `<!-- ... -->` comments,
        multi-line allowed, closing at first `-->`.
  - [x] Block-level `%% ... %%` comments (own-line delimiters).
  - [x] Ignore content inside fenced code blocks and inline code spans.
  - [x] Export `stripComments(text, mode)`, `findComments(text)`,
        `hasComments`/`hasInlineComments`.
- [~] Fetch the upstream example corpus as committed fixtures (deferred; parity
      verified via a one-off Python oracle run and inline corpus fixtures).
- [x] Create `src/components/Editor/InlineCommentExtension.ts`:
  - [x] Atom node `htmlCommentBlock` (Tiptap node, exact raw source attr,
        `selectable`, no split; serializes verbatim via
        `storage.markdown.serialize`).
  - [x] Atom node `htmlCommentInline` for comments embedded in a line.
  - [x] Block-level `%% ... %%` capture in the same markdown-it plugin.
  - [x] markdown-it rule installed through `markdown.parse.setup(md)`.
  - [x] Placeholder DOM element with encoded payload (no raw DOM comment nodes,
        no `html: true`).
  - [x] `parseHTML`/`renderHTML` for placeholder, copy/paste as Markdown text.
- [-] `InlineCommentView.tsx` NodeView deferred; using `renderHTML` placeholder
      so Phase 0 round-trip gate is met; marker/editing NodeView lands in Phase 7.
- [x] Register the extension in `src/components/Editor/NovelEditor.tsx`
      (keeps `Markdown.configure({ html: false, tightLists: true })`).
- [x] Tests:
  - [x] Load→serialize byte-identical for synthetic corpus + edge cases
        (multi-line, adjacent, first/last in file, inside list/blockquote,
        code fence with `<!--`, prose with literal `<!--` in code, both
        delimiter styles).
  - [x] Editing/deleting/surrounding a comment leaves comment bytes exact.
  - [x] `cleanRead('prose')` removes exactly what the editor preserves.
  - [x] Existing editor + skills tests pass.

**Gate:** extension tests green; round-trip corpus clean. (PASSED — 47 tests)

---

## Phase 1 — Port skill scripts to TypeScript libraries

### 1a. cleanRead
- [x] Create `src/lib/skills/cleanRead.ts` (`prose`/`focus` modes, prose strips
      comments, drops leading `[Notes](...)` line, unwraps internal links,
      keeps images/external URLs; focus strips comments only; fence-aware).
- [x] Parity tests mirroring `clean_read.py` behaviour (verified against the
      pinned upstream Python oracle).
- [x] `markdownComments` grammar is the single implementation used by both
      cleanRead and the editor extension.

### 1b. marginComments
- [x] Create `src/lib/skills/marginComments.ts` porting `comment.py` (minimal
      Flow-compatible YAML front matter, quote bounding, NFKC slug + base36
      collisions, add/list/show/reply/resolve/delete).
- [x] Lifecycle tests (add/list/resolve/reply/delete, slug collisions, locate).

### 1c. styleStats, kbMetrics, aiCheck
- [x] `src/lib/skills/styleStats.ts`: baseline metrics + `--voices`-style
      comparison; tests with fixed fixtures.
- [x] `src/lib/skills/kbMetrics.ts`: file/document metrics; tests.
- [x] `src/lib/skills/aiCheck.ts`: `extractProse` port, `ProseCheckBackend`
      interface, optional MELD backend, unavailable-safe path; tests.
- [x] No `child_process` used by any library (MELD omitted in v1).

**Gate:** all library tests green; no Python added to Dockerfile. (PASSED — 57 tests)

---

## Phase 2 — DuckDB loop store

- [x] Add `src/server/writing-loop/loop-store.server.ts` using `@duckdb/node-api`
      and the `withRagStore` connection pattern:
  - [x] Open `DATA_ROOT/novel_loops.duckdb` (`loopsDbPath`), create/migrate
        `schema_version`; persist the base snapshot path.
  - [x] Create tables: `loop_jobs`, `loop_attempts`, `loop_rounds`,
        `loop_spawns`, `loop_events`, `loop_findings`, `draft_versions`.
  - [x] Serialized access/locking per DB path via `withLoopStore`.
  - [x] Typed API: createJob, get/list jobs, `transitionJob` (conditional),
        `claimDueJob` (atomic), record attempt/spawn/finding, events with
        per-loop `seq`, readEvents.
  - [x] Conditional transitions / claim via `UPDATE … RETURNING`.
- [x] Tests with a temp DB per test (schema, transitions, claim, events,
      isolation, findings).
- [x] Sequence event appends under concurrent writes and verify persisted
      event replay from an independent reader.

**Gate:** store tests green. (PASSED — 6 tests)

---

## Phase 3 — Scheduler (node-cron)

- [x] Add `node-cron` (and its TypeScript types) to `package.json`; lockfile
      updated.
- [x] Create `src/server/writing-loop/loop-scheduler.server.ts`:
  - [x] Injectable cron adapter + clock for tests.
  - [x] Register/replace/destroy one task per loop id.
  - [x] `dateTimeToCron(atIso, timezone)` for one-shot jobs.
  - [x] Fire callback: atomic `claimDueJob`; respects concurrency; one-shot
        tasks destroyed after firing.
  - [x] Boot rehydration via `start()`; due one-shot tasks run once on restart.
  - [x] Cancel/stopAll.
- [x] Tests with a fake adapter (registration, one-shot destroy-on-fire,
      in-flight skip, concurrency guard, timezone conversion).
- [x] Restart service test verifies overdue one-shot execution and interrupted
      `running` jobs are marked failed with a recovery reason.

**Gate:** scheduler tests green. (PASSED — 4 tests)

---

## Phase 4 — Skills packaging, prompts, role schemas

- [x] Add prompt files in `prompts/`:
  - [x] `loop-brief.md` (contract: work dir, draft root, no real-file edits,
        state note/spawn log, structured result requirements, stop rules).
  - [x] `loop-writer.md`, `loop-revise.md`, `loop-critic.md`,
        `loop-reader-sim.md`, `loop-character-sim.md`, `loop-cold-reader.md`,
        `loop-preflight.md`.
- [x] Adapt upstream instructions: replace script commands with tool names,
      replace `work/` paths with `.work/...`, map agent names to loop roles,
      note web-researcher/sweeper unavailable.
- [x] Define zod schemas + TS types in `src/server/writing-loop/schemas.ts`:
  reviewer report, character-sim result, `handback.json`, `needs_input`.
- [-] Agent-settings id integration deferred to Phase 7 (loop roles store
      modelRefs in the job; per-role endpoint/model UI lands with the settings
      tab).

**Gate:** schemas validate samples; engine tests green. (PASSED)

---

## Phase 5 — Loop engine, role agents, tools

- [x] Add `src/server/writing-loop/tools.server.ts`:
  - [x] AI SDK `tool()` wrappers for ported libraries.
  - [x] `read_clean`, `read_workspace_file`, `search_workspace` (read-only,
        `.work/` excluded by the walker).
  - [x] `write_draft`/`read_draft` restricted to `.work/drafts/<loopId>/...`;
        path-traversal rejected.
  - [x] `write_work_note` restricted to `.work/loops/<loopId>/...`.
  - [x] Comment tools scoped to the document `chapterPath`; `style_stats`,
        `ai_check`.
- [x] Add `src/server/writing-loop/types.ts` (injectable interfaces)...
- [x] ...and `src/server/writing-loop/accept.server.ts` (merge/reject).

**Gate (engine):** engine tests green with fake models. (PASSED)

---

## Phase 6 — Accepted draft handling and API routes

- [x] Add `src/server/writing-loop/accept.server.ts`:
  - [x] Reuse `threeWayMerge`/`splitParas`/`opcodes` from
        `src/lib/applyHarnessResult.ts`.
  - [x] `mergeDraftIntoSource(base, draft, current)` returns merged, conflicts,
        and hunks; `applyAccept` (with conflict marker) and `applyReject`.
- [x] Tests: clean accept, concurrent-edit merge, conflict detection, reject
      cleanup, `contentHash`. (4 tests)
- [x] Align LoopStore/LoopRunner/LoopService contracts; serialize full store
      sessions and keep a run connection open through engine work.
- [x] Add workspace-scoped service: create/list/get, schedule/reschedule,
      cancel, resume, retry, draft, accept/reject; `.work/` gitignore and
      workspace ownership checks.
- [x] Add `api.loops`, `api.loops.$id`, SSE events, cancel, resume, draft,
      accept, stale-merge confirmation, and reject routes. Route tree generated.
- [x] Service tests (8 behaviors) and route contract tests (7 scenarios).
- [x] Source snapshots are persisted; stale accepts return a merge preview
      without writing. Conflict previews are also never written automatically.
- [ ] Add a hunk-level author resolution payload for overlapping conflicts;
      current behavior returns conflict hunks and keeps live source untouched.

---

## Phase 7 — UI (shadcn)

- [ ] Add missing shadcn components via CLI if needed (`sheet`, `alert`,
      possibly `table`); do not add a custom design system.
- [ ] Implement `RunLoopDialog.tsx`:
  - [ ] Artifact display + type selector; brief/fixed/open/target reader;
        coverage summary by type; round cap; schedule field (Start now /
        Schedule for datetime with timezone); role model overrides display;
        destination `.work/drafts/…` preview; validation warnings; submit
        states/errors.
- [ ] Implement schedule field with native datetime or shadcn controls; show
      next run/timezone; no recurrence UI in v1.
- [ ] Add "Run writing loop…" entry in editor header and sidebar context menu.
- [ ] Implement `LoopsPanel.tsx` (Sheet) + status badge/list:
  - [ ] Fetch list; live updates via SSE hook; statuses/empty/loading/error
        states; click opens detail; filter by document/status if cheap.
- [ ] Implement `useLoopEvents.ts` SSE hook with reconnect from last seq.
- [ ] Implement `LoopDetail.tsx`:
  - [ ] Tabs Overview / Rounds / Draft / Handback / Log using shadcn Tabs,
        Collapsible, Progress, Tabs content, ScrollArea.
  - [ ] Needs-input card with answer textarea/options and Resume + Cancel
        (`AlertDialog`).
  - [ ] Draft diff view and clean-read preview ("what the blind reader saw").
  - [ ] Handback: changes by round, open defects with consequence/options,
        author decisions, proposed notes/canon checkboxes; Accept / Accept
        selected / Reject; conflict resolution UI reusing existing diff merge
        controls.
  - [ ] Cancel scheduled/running; live log rendering with tool/spawn lines.
- [ ] Toasts for ready/needs_input/failed via existing sonner; header badge.
- [ ] Settings: loop defaults section (round cap, concurrency, timezone,
      missed-run policy, ai-check backend); loop roles appear in Agents settings
      for per-role endpoint/model.
- [ ] Component tests for dialog validation, panel states, needs-input resume,
      accept/reject actions; reuse existing test utilities.

**Gate:** UI component tests + typecheck/lint; manual smoke.

---

## Phase 8 — Docs, hardening, verification

- [ ] Add `docs/configuration/writing-loop.md` (or appropriate docs section)
      covering: what the loop does, `.work/` layout and gitignore, schedule
      behaviour and server-must-be-running caveat, role models, accept/merge
      behaviour, limitations (no web research, no auto canon, ai-check backend
      optional), permissions.
- [ ] Update `docs/ai-assist.md` or README feature list briefly; link docs.
- [ ] Verify no Python/uv requirement anywhere; Dockerfile unchanged except
      normal npm deps.
- [ ] Verify `.work/` never appears in sidebar, RAG, mentions, search, stats;
      verify hidden-path guard still rejects other dot paths.
- [ ] Verify single-instance assumption documented; multi-instance not
      supported for scheduling.
- [ ] Run full gates: `npm test`, `npm run typecheck`, `npm run lint`,
      `npm run build`.
- [ ] Manual end-to-end smoke in a temporary/sample workspace:
  - [ ] schedule a loop for a future time (1–2 min), verify firing;
  - [ ] observe live events/round timeline;
  - [ ] trigger (or force with a fixture) a needs_input pause and resume;
  - [ ] accept a draft into a real file edited concurrently → merge preserves
        user edits; conflict path shown;
  - [ ] reject a loop and confirm only `.work/drafts/<id>` removed;
  - [ ] restart server with a scheduled job → task rehydrated; overdue policy
        behaves;
  - [ ] no real document changed before accept; kb not changed automatically.
