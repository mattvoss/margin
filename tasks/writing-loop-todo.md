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

- [ ] Create `src/lib/skills/markdownComments.ts`:
  - [ ] Scanner/tokenizer for block and inline `<!-- ... -->` comments,
        multi-line allowed, closing at first `-->`.
  - [ ] Block-level `%% ... %%` comments (own-line delimiters).
  - [ ] Ignore content inside fenced code blocks and inline code spans.
  - [ ] Export `stripComments(text, mode)`, `findComments(text)`,
        `hasStrayCommentTokens(text)`.
- [ ] Fetch the upstream example corpus (`examples/we-killed-the-dragon/...`
      and representative `plugin/claude/skills/*` Markdown) into test fixtures
      with attribution and commit note.
- [ ] Create `src/components/Editor/InlineCommentExtension.ts`:
  - [ ] Atom node `htmlCommentBlock` (Tiptap node, exact raw source attr,
        `selectable`, no split; serializes verbatim via
        `storage.markdown.serialize`).
  - [ ] Atom node `htmlCommentInline` for comments embedded in a line.
  - [ ] Optional block node for `%% ... %%`.
  - [ ] markdown-it rule installed through `markdown.parse.setup(md)` (see
        `MarginImageExtension.ts` for the tiptap-markdown 0.9.0 constraints).
  - [ ] Placeholder DOM element with encoded payload (no raw DOM comment nodes,
        no `html: true`).
  - [ ] `parseHTML`/`renderHTML` for placeholder, copy/paste as Markdown text.
- [ ] Create `src/components/Editor/InlineCommentView.tsx`:
  - [ ] Collapsed marker rendered with shadcn `Badge`/button, not raw syntax.
  - [ ] `Popover` + `Textarea` + `Button` to view/edit/delete the note.
  - [ ] Empty comment deletes the node.
- [ ] Register the extension in `src/components/Editor/NovelEditor.tsx`
      (keep `Markdown.configure({ html: false, tightLists: true })`).
- [ ] Tests:
  - [ ] Load→serialize byte-identical for all corpus fixtures plus synthetic
        edge cases (multi-line, adjacent, first/last in file, inside
        list/blockquote, code fence with `<!--`, prose with literal `<!--` in
        code, both delimiter styles).
  - [ ] Editing before/after a comment, undo, delete node, cut/paste a
        neighbouring paragraph leaves comment bytes exact.
  - [ ] No partial-token states; deleting a comment cleanly removes it.
  - [ ] `cleanRead('prose')` removes exactly what the editor preserves on all
        fixtures.
  - [ ] Existing editor tests still pass.

**Gate:** extension tests green; round-trip corpus clean.

---

## Phase 1 — Port skill scripts to TypeScript libraries

### 1a. cleanRead

- [ ] Create `src/lib/skills/cleanRead.ts` porting `clean_read.py`:
  - [ ] `prose`: strip comments (HTML + `%%`), drop leading `[Notes](...)`
        line, unwrap internal relative Markdown links (not images), keep
        `http/https/mailto` links and images.
  - [ ] `focus`: strip comments only.
  - [ ] Fenced code untouched; match upstream whitespace/line-removal rules
        for lines that held only comments.
  - [ ] `checkClean(text)` equivalent to `--check` (exit-1 condition).
  - [ ] `cleanReadFile` helper.
- [ ] Parity tests mirroring `clean_read.py` behaviour and using the fixture
      corpus; include `%%`, multi-line comments, links with titles, nested
      brackets/parentheses where upstream regex handles them.
- [ ] Verify `markdownComments` grammar is the single implementation used by
      both the library and the editor extension.

### 1b. marginComments

- [ ] Create `src/lib/skills/marginComments.ts` porting `comment.py`:
  - [ ] `.comments/<slug>.md` path derivation beside the target document.
  - [ ] YAML front-matter parse/serialize matching upstream keys and ordering;
        add a minimal `yaml` dependency if needed or constrain to upstream
        format.
  - [ ] Quote bounding (`QUOTE_MAX=400`, `QUOTE_EDGE=200`, `QUOTE_SEP`,
        `CONTEXT=32`), `quoteLength`, `On [Chapter](path):` line, replies as
        `> **Name** · date` blockquotes.
  - [ ] NFKC slug + base36 collision suffix algorithm.
  - [ ] Operations: `addComment` (with `--quote`, optional `--body`, author,
        context, tags, thread id), `listComments` (`open|resolved|all`, JSON
        output), `showComment`, `replyComment`, `resolveComment`,
        `reopenComment`.
  - [ ] Identifiers stable and deterministic; date from injected clock for
        tests.
- [ ] Round-trip tests against upstream `.comments` example files (fetch from
      the pinned repo if present; otherwise synthetic fixtures copied from the
      format) and upstream semantics for quote anchoring.

### 1c. styleStats, kbMetrics, aiCheck

- [ ] `src/lib/skills/styleStats.ts`: port deterministic stats and `--voices`
      comparison from `style_stats.py`; tests with fixed fixtures.
- [ ] `src/lib/skills/kbMetrics.ts`: port `kb_metrics.py`; tests with fixtures.
- [ ] `src/lib/skills/aiCheck.ts`:
  - [ ] Port Markdown prose extraction and deterministic checks from
        `ai_check.py`.
  - [ ] `ProseCheckBackend` interface; `unavailable` result with message when
        no backend configured.
  - [ ] Optional MELD adapter that calls a configured local sidecar/CLI; never
        installs packages or downloads weights; no Python import required for
        the default path.
  - [ ] Port the relevant cases from upstream `test_ai_check.py` for the
        deterministic parts.
- [ ] Confirm no new process spawning for cleanRead/marginComments/styleStats/
      kbMetrics; `child_process` only in the optional MELD adapter if approved.

**Gate:** all library tests green; no Python added to Dockerfile.

---

## Phase 2 — DuckDB loop store

- [ ] Add `src/server/loop-store.server.ts` using `@duckdb/node-api` and the
      `withRagStore` connection pattern:
  - [ ] Open `DATA_ROOT/novel_loops.duckdb` (`MARGIN_LOOPS_DB` override for
        tests), create/migrate `schema_version`.
  - [ ] Create tables from plan §6: `loop_jobs`, `loop_attempts`,
        `loop_rounds`, `loop_spawns`, `loop_events`, `loop_findings`,
        `draft_versions` (all with `workspace_id` where applicable).
  - [ ] Serialized access/locking per DB path; no long-held connections across
        model calls.
  - [ ] Typed API: create job, get/list jobs, conditional status transition,
        claim due job, record attempt/round/spawn/event/finding/version,
        append event with per-loop sequence, read events after seq,
        update handback summary/stop reason, delete/prune.
  - [ ] Transactional `UPDATE ... WHERE status = expected` transitions so
        scheduler/UI cannot double-claim.
- [ ] Tests with a temp DB per test:
  - [ ] schema creation and idempotent open/migration;
  - [ ] transitions, invalid transition rejection, concurrent claim yields one
        winner;
  - [ ] workspace scoping and listing filters;
  - [ ] event seq monotonic and replay after seq;
  - [ ] findings updates and resolution states.

**Gate:** store tests green.

---

## Phase 3 — Scheduler (node-cron)

- [ ] Add `node-cron` and its TypeScript types to `package.json`; lockfile
      updated.
- [ ] Create `src/server/loop-scheduler.server.ts`:
  - [ ] Injectable clock + cron adapter interface for tests.
  - [ ] Register/replace/destroy one task per loop id.
  - [ ] Convert one-shot local datetime + IANA timezone to a cron expression
        with explicit date; destroy task after first fire.
  - [ ] Fire callback: re-read DB, atomic claim `scheduled→queued`, enqueue to
        runner (never run model work in callback); respect concurrency guard
        (one active loop per workspace/artifact; workspace concurrency setting).
  - [ ] Boot rehydration: load `scheduled` rows, register tasks; overdue
        handling per policy (`run_once` default vs `mark_missed`); mark
        interrupted `running` jobs on startup, never silently resume partial
        work.
  - [ ] Cancel: persist cancelled, destroy task, abort active run if any.
  - [ ] Init hook wired from server startup location (find existing
        initialization pattern; keep idempotent in-process).
- [ ] Tests with fake clock/adapter:
  - [ ] create/schedule/reschedule/cancel register and destroy expected tasks;
  - [ ] firing transitions once and only once;
  - [ ] duplicate fire/cancel race safe;
  - [ ] boot rehydration and overdue policies;
  - [ ] timezone conversion space; DST-safe via node-cron timezone option;
  - [ ] concurrency guard skips when active loop exists.

**Gate:** scheduler tests green.

---

## Phase 4 — Skills packaging, prompts, role schemas

- [ ] Vendor pinned upstream skill Markdown and needed resources under
      `resources/writing-skills/` (or `src/server/writing-loop/skills/`) with
      commit + Apache-2.0 notice; exclude Python files.
- [ ] Add prompt files in `prompts/`:
  - [ ] `loop-brief.md` (contract: work dir, draft root, no real-file edits,
        state note/spawn log, structured result requirements, stop rules).
  - [ ] `loop-writer.md`, `loop-revise.md`, `loop-critic.md`,
        `loop-reader-sim.md`, `loop-character-sim.md`, `loop-cold-reader.md`,
        `loop-preflight.md`.
- [ ] Adapt upstream instructions: replace script commands with tool names
      (`read_clean`, `list_comments`, `add_comment`, `reply_comment`,
      `resolve_comment`, `style_stats`, `kb_metrics`, `ai_check`); replace
      `work/`/`work/drafts/` paths with `.work/loops/<loopId>/` and
      `.work/drafts/<loopId>/`; map agent names to loop roles; state that web
      research and sweeper/canon application are unavailable.
- [ ] Define zod schemas + TS types in `src/server/writing-loop/schemas.ts`:
  - [ ] reviewer report (role, verdict, findings with quote/defect/
        consequence/options, notes);
  - [ ] character-sim question/observation result;
  - [ ] `handback.json` matching plan §8.2;
  - [ ] `needs_input` result (question, options, blocking reason).
- [ ] Add loop agent ids/defaults to `src/lib/agents.ts` (`AgentSettingsByMode`)
      and expose them in the Agents settings tab; defaults inherit active
      endpoint/model, enabled, sensible temperatures.
- [ ] Snapshot/validation tests for prompt files and schemas.

**Gate:** prompt adaptation review done; schemas validate samples.

---

## Phase 5 — Loop engine, role agents, tools

- [ ] Add `src/server/writing-loop/tools.server.ts`:
  - [ ] AI SDK `tool()` wrappers for ported libraries.
  - [ ] `read_clean`, `read_workspace_file`, `search_workspace` (read-only,
        `.work/` excluded except the current loop), `search_workspace_memory`
        where allowed.
  - [ ] `write_draft`/`read_draft` restricted to
        `.work/drafts/<loopId>/...`; reject path traversal; create parent dirs.
  - [ ] `write_work_note` restricted to `.work/loops/<loopId>/...`.
  - [ ] Comment tools scoped to the document/draft `.comments/`; `style_stats`,
        `kb_metrics`, `ai_check`.
  - [ ] Per-role allowlists; resource/step budgets; abort signal propagation.
- [ ] Add `src/server/writing-loop/context.server.ts`:
  - [ ] Artifact type detection (`chapter|outline|premise|world|nonfiction`) with
        override.
  - [ ] Brief assembly (`brief.md`) from dialog inputs; `.work` directory and
        gitignore preparation (add `.work/` to workspace `.gitignore` once,
        refuse/warn if tracked).
  - [ ] Snapshot draft per round; compute content hashes/version rows.
  - [ ] Role context builders enforcing isolation:
    - [ ] reader-sim: clean-read current version + clean earlier accepted
          chapters only; no tools except none/read supplied text.
    - [ ] character-sim: POV-known slice + clean text; no tools/RAG.
    - [ ] critic: full draft with inline comments + intent/style/prior
          chapters/canon via read/search/RAG; structured result.
    - [ ] writer: brief + full draft for revision/outline + workspace reads;
          write only draft/work-note tools.
    - [ ] cold-reader: focus clean text + target reader; comprehension only.
  - [ ] Overdue/missing outline handling for new prose: writer builds terse
    beats in draft work tree or raises needs_input for material choices.
- [ ] Add `src/server/writing-loop/agents.server.ts`:
  - [ ] Role agent factories using LLM config and per-role model settings
    (`resolveAgentModel`/`agentSettingsFor` equivalents).
  - [ ] Structured output parsing with repair/fallback and recorded raw output;
        usage/tokens captured.
- [ ] Add `src/server/writing-loop/engine.server.ts`:
  - [ ] State machine statuses/transitions from plan §8.2; persist every step.
  - [ ] Coverage matrix per artifact type; pre-flight outside round cap.
  - [ ] Round execution: snapshot → run reviewers on same version (parallel
        where independent) → no writes during review → repair or cold redraft.
  - [ ] Stop rules: taste-only remainder, round cap, no improvement, recurring
        complaint/stuck-loop → cold redraft if rounds remain else handback.
  - [ ] `needs_input` pauses with persisted question/options; resume continues
        from logical position with answers.
  - [ ] Cancellation checks between stages and via abort signals.
  - [ ] Handback writing (`handback.json` + `handback.md`) and ingestion into
        `loop_findings`/summary; fallback for unstructured output.
- [ ] Add `src/server/writing-loop/runner.server.ts`:
  - [ ] Queue/claim/start attempts; attempts row per run; error capture;
        startup recovery hook; abort registry keyed by loop id.
- [ ] Tests using fake role agents (no real model calls):
  - [ ] coverage matrix, preflight out of cap, same-version guarantee;
  - [ ] stop reasons and round-cap behaviour;
  - [ ] needs_input pause/resume;
  - [ ] cold redraft threshold;
  - [ ] handback parse/fallback;
  - [ ] blind isolation assertions (no notes/plan/AGENTS/RAG/tools);
  - [ ] write-scope violation rejected; `.work` only;
  - [ ] cancellation/abort;
  - [ ] state/event persistence and no double claims.

**Gate:** engine tests green with fake models.

---

## Phase 6 — Accepted draft handling and API routes

- [ ] Add `src/server/writing-loop/accept.server.ts`:
  - [ ] Reuse/generalize `threeWayMerge` from `src/lib/applyHarnessResult.ts`
        and helpers from `src/lib/textDiff.ts`.
  - [ ] Accept validates `expectedSourceHash`, merges draft into current source,
        returns merged text or conflict hunks + bodies.
  - [ ] Optional application of selected `proposed_notes` / `proposed_canon_updates`
        only after explicit selection.
  - [ ] On accept: write real file, record accepted, retention behavior for
        `.work`; on reject: mark rejected and delete draft tree.
  - [ ] Never apply canon automatically; never touch real file before accept.
- [ ] Tests: clean accept, concurrent-edit merge, conflict response, stale hash,
      note/kb selection, reject cleanup, path safety.
- [ ] Add routes (pattern from `src/routes/api.assist.*.ts`):
  - [ ] `api.loops.ts` GET/POST with validation (artifact exists, Markdown,
        outside `.work`, brief required, round cap range, model resolvable, no
        duplicate active artifact loop).
  - [ ] `api.loops.$id.ts` GET detail/PATCH reschedule/DELETE terminal prune.
  - [ ] `api.loops.$id.events.ts` SSE from event store with `after` seq.
  - [ ] `api.loops.$id.cancel.ts`
  - [ ] `api.loops.$id.resume.ts`
  - [ ] `api.loops.$id.draft.ts`
  - [ ] `api.loops.$id.accept.ts`
  - [ ] `api.loops.$id.reject.ts`
- [ ] Route tests following `src/server/api-routes.test.ts` style, including
      workspace resolution and auth/validation errors.
- [ ] Confirm `.work/` exclusion from RAG index, mentions, workspace search,
      stats, and file tree; add test if missing.

**Gate:** route + accept tests green.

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
