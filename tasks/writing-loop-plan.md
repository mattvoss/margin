# Writing Loop — Implementation Plan

## 1. Objective

Add a native, schedulable **Writing Loop** to Margin: the user picks a Markdown
document in the active workspace, supplies a brief, optionally schedules a start
time, and Margin runs the `writing-loop` skill from
`haowjy/creative-writing-skills` autonomously as a background job. The loop
writes only to a hidden scratch area, produces a handback with review history
and open decisions, and lets the user accept the draft into the real document
(preserving concurrent edits) or reject it.

The upstream skill is pinned at commit
`dfd44eca49768123d57190d44e20c26ec18f928f` (2026-12-31), Apache-2.0.

## 2. Evaluation summary (why this design)

`writing-loop` is a mode skill for an agent host with subagents, skills, file
tools, and model choice per role. It loads `iceberg-theory`, and may use
`draft-separately`, `story-workflow`, `press`, `story-memory`,
`creative-writing-craft`, `worldbuilding`, which transitively reference the
rest of the package (story-planning, style-creator, creative-research,
writing-principles, story-review, rethink, brainstorm, grill, atlas, correct,
llm-writing, research-web, ai-checker, kb-capture, knowledge-layers, qi-layer,
md-validation). It expects subagents: writer, critic, reader-sim, character-sim,
cold-reader, web-researcher, sweeper.

Key behaviours that must be preserved:

- Invocation is the go-ahead: no approval pauses between rounds.
- Pause before launch only if the target/direction is missing or contradictory.
- Pause after pre-flight only if a canon/direction change is needed.
- Pre-flight runs once, outside the round cap.
- Each review round: every reviewer reads the exact same version; no edits
  while reviews are out.
- Round cap default 2; stop when only taste/voice/direction/canon remain, cap is
  spent, or another pass stops improving.
- Drafts stay separate from settled pages; settled `kb/` canon changes only
  after author acceptance (list proposed changes in handback).
- Blind reads use a clean copy with inline comments and internal links stripped.
- State note logs every spawn and its reason.
- Handback: draft, per-round changes, open defects with consequence + options,
  author decisions.

Upstream Python scripts are treated as a specification to port to TypeScript;
none are executed.

## 3. Locked decisions

1. **Native AI SDK engine, not harness delegation.** The loop runs as
   server-side AI SDK (`ai` package, `ToolLoopAgent`/`generateText`) role agents
   orchestrated by a deterministic state machine. No OpenCode/Claude Code/Pi
   invocation, no installed skills in the user's workspace, no Python or `uv`
   in the Docker image.
2. **Subagents are fresh-context agent invocations.** The orchestrator, not the
   model, decides which role runs, with which context and tools. Blindness/POV
   isolation is enforced by what the orchestrator sends and which tools it
   exposes.
3. **Ported script libraries + AI SDK tools.** `clean_read.py`, `comment.py`,
   `style_stats.py`, `kb_metrics.py`, and the deterministic side of
   `ai_check.py` become TypeScript libraries in `src/lib/skills/`, exposed to
   loop agents as tools. MELD stays an optional external local backend; if
   absent, `ai_check` reports unavailable and the loop continues.
4. **Durable state in DuckDB.** A single `DATA_ROOT/novel_loops.duckdb` stores
   jobs, schedules, attempts, rounds, spawns, events, findings, and draft
   versions. Prose and agent-readable artifacts stay as files.
5. **Hidden working directory `.work/`.** All loop-generated working files live
   under `<workspace>/.work/`:
   - `.work/drafts/<loopId>/<original-relative-path>` — the draft tree.
   - `.work/loops/<loopId>/{brief.md,state.md,handback.json,reports/...}`.
   - `.work/` is excluded from RAG indexing, mentions, search tools, file tree,
     and stats; add it to the workspace `.gitignore` once.
   - The real document is never modified by the loop; acceptance is a separate
     user action.
6. **Scheduling with `node-cron`.** Add `node-cron` + types. node-cron is only
   the timer; the DB is the source of truth. Tasks are registered from DB rows
   at boot and on create/update/cancel, destroyed on completion/cancel.
7. **shadcn UI primitives.** Build on existing `src/components/ui` components
   (`base-nova`, lucide icons). Add missing primitives via the shadcn CLI
   (`sheet`, `table`, `alert`; possibly `calendar`) — no bespoke design system.
8. **Editor must preserve inline comments.** Create a Tiptap extension that
   round-trips `<!-- ... -->` (block + inline, multi-line) and, where
   block-level, `%% ... %%`, byte-exactly, sharing its grammar with the
   clean-read library.
9. **Role models:** default all loop roles to the active endpoint; allow
   per-role endpoint/model override through the existing agent-settings
   mechanism (`AgentSettingsByMode`) and Agents settings tab.
10. **v1 scope:** fiction and nonfiction document loops; one-shot schedules
    (now or future datetime) with cron plumbing; report/handback review and
    accept/reject. Out of scope for v1: `arc-loop`, web-researcher/network
    tools, sweeper/canon auto-apply, full margin-comment editing UI, recurring
    schedules in the UI (plumbing may exist), harness-based execution.

## 4. Reuse map (existing code)

| Need | Existing module | Action |
|---|---|---|
| Role agents, tools, streaming steps | `src/server/assist-agents.server.ts`, `scene-agents.server.ts` | Follow pattern; new loop agents in `src/server/writing-loop/agents.server.ts` |
| Per-role endpoint/model/thinking | `src/lib/agents.ts` (`AgentSettingsByMode`, `agentSettingsFor`) | Add loop agent ids; extend types/defaults |
| Endpoint client/fetch options | `src/server/llm.server.ts` | Reuse endpoint resolution |
| Ordered context assembly / frozen head | `assembleContext`, `ContextPiece` in `src/server/assist.server.ts` (ADR-002) | Reuse for role prompt building |
| Prompt files | `loadSimplePrompt`, `prompts/` + Settings > Context | Add loop role prompt files |
| Read-only workspace tools | `read_workspace_file` (scene-agents), `createSearchWorkspaceTool`, `createSearchRagTool` | Reuse for critic/writer; exclude `.work/` and other loops |
| Clarification / questions | `ask_user` tool, clarification persistence, `AgentQuestionnaire` | Pattern for persisted `needs_input` + UI |
| Review/evaluation | `src/server/writing-evaluation.server.ts`, `WritingEvaluationReport` | Reuse deterministic checks + predictable-pattern diagnostics as `ai_check`/critic helpers; keep separate loop critic |
| Draft accept merge | `threeWayMerge`, `applyHarnessResult.ts`, `textDiff.ts` | Extract/reuse generic merge into draft-accept flow |
| Storage/path safety | `storage.server.ts` (`resolveWorkspacePath`, read/write helpers) | Reuse for real document; add scoped `.work/` accessor (generic API rejects hidden paths) |
| Character state/cast | `characters.server.ts` | Reuse for writer brief / POV scope |
| DuckDB store pattern | `openRagStore`/`withRagStore` in `rag-index.server.ts` | Follow connection/serialization pattern in new loop store |
| Background scheduling pattern | `current-state-review.server.ts` | Only as a pattern; new durable store + node-cron replaces its in-memory queue |
| UI shell/SSE | settings tabs, `DialogHost`, `Toaster`, `AssistActivity`, `stream-sse.ts` | Reuse |
| Editor custom Markdown node | `MarginImageExtension.ts` | Follow its `markdown.parse.setup`/`storage.markdown.serialize` workarounds for the comment extension |

## 5. File and module layout

### New libraries

- `src/lib/skills/markdownComments.ts`
  - Shared grammar for inline HTML comments and `%%` block comments; fence- and
    inline-code-aware scanner; `stripComments(text, mode)`, `findComments`,
    `hasStrayCommentTokens`.
- `src/lib/skills/cleanRead.ts`
  - `cleanRead(text, { mode: 'prose' | 'focus' })` matching `clean_read.py`:
    prose strips HTML/`%%` comments, drops leading `[Notes](...)` line, unwraps
    internal relative Markdown links, preserves images and `http/https/mailto`
    links; focus strips comments only; fenced code untouched.
- `src/lib/skills/marginComments.ts`
  - Port of `comment.py`: `.comments/<slug>.md` front-matter format (`status`,
    `author`, `created`, `quote`, optional `quoteLength`, context fields, tags),
    quote bounding (`QUOTE_MAX 400`, `QUOTE_EDGE 200`, `QUOTE_SEP`,
    `CONTEXT 32`), NFKC slug + base36 collision suffixes, add/list/show/reply/
    resolve/reopen, JSON output variant.
- `src/lib/skills/styleStats.ts`
  - Port of `style_stats.py` (baseline stats and `--voices` comparison).
- `src/lib/skills/kbMetrics.ts`
  - Port of `kb_metrics.py`.
- `src/lib/skills/aiCheck.ts`
  - Port of `ai_check.py` Markdown-prose extraction and deterministic checks;
    `ProseCheckBackend` interface; optional MELD sidecar adapter; returns
    `unavailable` with a message when no backend is configured.

### Editor extension

- `src/components/Editor/InlineCommentExtension.ts`
  - Tiptap atom nodes `htmlCommentBlock`, `htmlCommentInline` (and `%%` block
    style); parse via markdown-it plugin installed from `markdown.parse.setup`;
    serialize via `storage.markdown.serialize`; placeholder DOM element with
    encoded payload; no `html: true`.
- `src/components/Editor/InlineCommentView.tsx`
  - NodeView: collapsed note marker; shadcn `Popover` + `Textarea` + `Button`
    to view/edit/delete; invisible-or-marker presentation.
- `src/components/Editor/NovelEditor.tsx`
  - Register the extension; keep `Markdown.configure({ html: false })`.

### Loop server

- `src/server/loop-store.server.ts`
  - DuckDB open/migrate, typed queries, transactional state transitions,
    per-workspace filtering, event append/read, store serialization lock.
- `src/server/loop-scheduler.server.ts`
  - node-cron wrapper: register/replace/destroy tasks keyed by loop id;
    convert one-shot datetime + timezone to cron expression; boot rehydration;
    missed-run reconciliation; injectable clock/scheduler for tests.
- `src/server/writing-loop/engine.server.ts`
  - Deterministic orchestrator state machine, stage transitions, round loop,
    stop logic, `needs_input` handling, cancellation.
- `src/server/writing-loop/agents.server.ts`
  - Role agent factories: `writer`, `critic`, `readerSim`, `characterSim`,
    `coldReader`; schemas for structured reviewer/handback outputs.
- `src/server/writing-loop/context.server.ts`
  - Brief builder, artifact type detection, role context/tool scoping,
    draft-tree resolution, `.work/` accessor, snapshot/version hashing.
- `src/server/writing-loop/tools.server.ts`
  - AI SDK `tool()` wrappers for ported libraries, scoped file read/write,
    comment operations; plus resource budget/step caps.
- `src/server/writing-loop/runner.server.ts`
  - Starts/queues runs, aborts on cancel, persists attempts/spawns/events,
    drives engine, ingests `handback.json`, handles startup recovery.
- `src/server/writing-loop/accept.server.ts`
  - Validates draft vs source, performs three-way merge (reuse
    `threeWayMerge`/merge helpers), reports conflicts, applies accepted draft
    and selected working-note/kb proposals.

### Prompts

- `prompts/loop-brief.md` — contract appended to writer/critic prompts: work
  directory, draft root, no real-file edits, spawn/state log, structured result
  schemas, stop conditions.
- Role prompt files (working names):
  `prompts/loop-writer.md`, `prompts/loop-revise.md`,
  `prompts/loop-critic.md`, `prompts/loop-reader-sim.md`,
  `prompts/loop-character-sim.md`, `prompts/loop-cold-reader.md`,
  `prompts/loop-preflight.md`.
- Adapted from pinned upstream docs (see §7.1).

### Routes (`src/routes/`)

Follow existing `createFileRoute` + `server.handlers` pattern:

- `api.loops.ts` — `GET` list (filter workspace/artifact/status), `POST` create
  (immediate or scheduled).
- `api.loops.$id.ts` — `GET` detail (job, rounds, findings, latest handback
  summary), `PATCH` reschedule/cancel-request as appropriate, `DELETE` prune
  record only after terminal state.
- `api.loops.$id.events.ts` — `GET` SSE stream from `loop_events` by `after`
  seq; emits `round_started`, `spawn_started`, `spawn_done`, `tool`,
  `review_report`, `needs_input`, `handback`, `status`, `error`.
- `api.loops.$id.cancel.ts` — `POST` cancel (scheduled or running).
- `api.loops.$id.resume.ts` — `POST` answer a `needs_input` pause.
- `api.loops.$id.draft.ts` — `GET` draft content and metadata for the review
  view (reads only the loop's `.work/drafts/<id>/...`).
- `api.loops.$id.accept.ts` — `POST` accept (optional `apply` selections,
  `expectedSourceHash`); returns merged result or conflict detail.
- `api.loops.$id.reject.ts` — `POST` reject/discard draft files.

### UI

- `src/components/loops/RunLoopDialog.tsx`
- `src/components/loops/LoopsPanel.tsx` (sheet/sidebar list)
- `src/components/loops/LoopDetail.tsx` (tabs, timeline, log, review)
- `src/components/loops/LoopStatusBadge.tsx`
- `src/components/loops/LoopScheduleField.tsx`
- `src/components/loops/useLoopEvents.ts` (SSE hook)
- Entry points in `SimpleEditor` header and sidebar context menu.
- Settings: `src/components/settings/LoopsTab.tsx` (or a section inside
  Agents/Harness settings).

### Settings and env

- Extend `AgentSettingsByMode` ids (e.g. `loop_writer`, `loop_critic`,
  `loop_reader_sim`, `loop_character_sim`, `loop_cold_reader`). Defaults:
  enabled, temperature suggestions per role, inherit active endpoint/model.
- New settings block `loops`: `default_round_cap` (2), `concurrency` (1),
  `timezone` fallback, `ai_check_backend` (nullable), `missed_run_policy`
  (`run_once` | `mark_missed`, default `run_once`).
- No env var required for core operation; optional `MARGIN_LOOPS_DB` path
  override for tests.

## 6. Data model (DuckDB)

All tables carry `workspace_id` for workspace-scoped queries. Use a
`schema_version` table and idempotent migrations on open.

- `loop_jobs`
  - `id TEXT PK`, `workspace_id TEXT`, `artifact_path TEXT` (workspace-relative),
    `artifact_type TEXT` (`chapter|outline|premise|world|nonfiction`),
    `status TEXT`, `brief TEXT`, `fixed TEXT`, `open TEXT`, `target_reader TEXT`,
    `round_cap INTEGER`, `config_json TEXT` (coverage overrides, model refs,
    options), `schedule_kind TEXT` (`now|once|cron`), `cron_expr TEXT`,
    `timezone TEXT`, `next_run_at TIMESTAMP`, `source_hash TEXT`,
    `draft_root TEXT`, `stop_reason TEXT`, `created_at`, `updated_at`,
    `started_at`, `finished_at`, `attempt_count INTEGER`.
  - Statuses: `scheduled | queued | running | needs_input | ready | failed |
    cancelled | accepted | rejected | missed`.
- `loop_attempts`
  - `id TEXT PK`, `loop_id`, `attempt_no INTEGER`, `scheduled_for TIMESTAMP`,
    `started_at`, `ended_at`, `outcome TEXT`, `error TEXT`.
- `loop_rounds`
  - `id`, `loop_id`, `attempt_no`, `round_no INTEGER` (0 = pre-flight),
    `kind TEXT` (`preflight|draft|review|repair|cold_redraft`), `status`,
    `version_hash TEXT`, `snapshot_path TEXT`, `reviewers_json TEXT`,
    `stop_reason TEXT`, timestamps.
- `loop_spawns`
  - `id`, `loop_id`, `round_id`, `role TEXT`, `model TEXT`, `endpoint_id TEXT`,
    `reason TEXT`, `status`, `input_tokens INTEGER`, `output_tokens INTEGER`,
    `started_at`, `ended_at`, `error TEXT`.
- `loop_events`
  - `loop_id`, `seq INTEGER`, `at TIMESTAMP`, `type TEXT`, `payload_json TEXT`,
    PK (`loop_id`, `seq`), indexed by loop.
- `loop_findings`
  - `id`, `loop_id`, `round_id`, `round_no`, `source_role`, `severity`,
    `quote TEXT`, `body TEXT`, `consequence TEXT`, `options_json TEXT`,
    `status TEXT` (`open|fixed|author_decision|dismissed`),
    `resolved_round No NULL`, timestamps.
- `draft_versions`
  - `id`, `loop_id`, `version_no INTEGER`, `version_hash TEXT`,
    `draft_path TEXT`, `source_hash TEXT`, `path_hash TEXT`, created_at.

Rules:

- Content of drafts, briefs, state note, reports, handback JSON are **not**
  stored in DuckDB; DB stores paths, hashes, structured indexes and events.
- State transitions use a transaction with a conditional update
  (`UPDATE loop_jobs SET status=? WHERE id=? AND status=?`) to prevent
  double-claim by scheduler, UI retry, or resume.
- `.work/` reads/writes go through a loop-scoped accessor that resolves under
  `<workspace>/.work/`; other hidden paths remain blocked.

## 7. Skill packaging and prompt adaptation

1. Vendor the pinned upstream material needed by the loop under
   `resources/writing-skills/` (or `src/server/writing-loop/skills/`): the
   `writing-loop` SKILL.md, the directly named and transitively needed skill
   docs/resources, and the role agent descriptions that inform role
   responsibilities. Record commit hash and Apache-2.0 notice.
2. Do not ship executable Python. Port scripts (libraries above); keep
   non-script resource Markdown as reference data.
3. Compile role prompts so that:
   - references to `python3 …/clean_read.py` become instructions to call the
     `read_clean` tool (or the orchestrator supplies clean text directly for
     blind roles);
   - `comment.py` commands become `list_comments`/`add_comment`/… tools;
   - `ai_check.py` becomes the `ai_check` tool (optional);
   - `style_stats.py` / `kb_metrics.py` become tools;
   - `work/drafts/` references become `.work/drafts/<loopId>/`;
   - `work/` notes become `.work/loops/<loopId>/` plus `.work/drafts/<loopId>/`
     working notes;
   - upstream agent names map to loop roles; unsupported roles (web-researcher,
     sweeper) are called out: no network research in v1, no automatic canon
     edits.
4. Prompts are editable through Settings > Context like other prompt files.
5. An upgrade to the pinned package is a deliberate change: update pin, diff
   adapted prompts, rerun parity tests.

## 8. Loop engine

### 8.1 Artifact types and coverage

Detect type from path/frontmatter with user override in the dialog.

| Type | Pre-flight (outside cap) | Review round (all on one version) |
|---|---|---|
| Chapter / scene prose (new draft) | Ensure terse beat outline; blind `reader-sim` + `critic`; `character-sim` if voice/motive untested; pause if canon/direction change needed | blind `reader-sim` (clean read) + `critic` (full with inline comments); `character-sim` when reaction stiff or plot-forced |
| Chapter / scene prose (revise existing) | Same, skipping outline creation if out of scope | Same |
| Outline / beat sheet | None (first review does this job) | `reader-sim` + `critic` + `character-sim` when applicable |
| Premise / pitch | None | `reader-sim` + `critic` |
| World / character doc | None | `critic` (+ `character-sim` when voice/motive in question) |
| Nonfiction | Settle reader job + five levers from brief; pause if missing | `cold-reader` + blind `reader-sim` (target reader); `ai_check` optional |

### 8.2 State machine

```
scheduled → queued → running:
  preflight? → draft/revise → [round: snapshot → review (parallel roles) →
  repair or cold_redraft] × until stop → handback ready
  any stage → needs_input (persisted; resume appends answers and continues
               the same logical position) | cancelled | failed
ready → accepted | rejected
```

- Round cap: `round_cap` (default 2, UI 1–5). Pre-flight does not consume it.
- Same-version guarantee: before reviews, snapshot draft to
  `.work/loops/<id>/snapshots/round-<n>/…` and record hash; every reviewer gets
  snapshot paths/content; editing draft while reviews run is impossible because
  the orchestrator owns writes and waits for all reviewers.
- Stuck-loop rules: if a complaint recurs or the same blind miss repeats or
  changes oscillate, stop patching lines and run a `cold_redraft` (writer role
  briefed from scratch without failed prose) if a round remains; otherwise
  hand back with the defect named.
- Stop reasons: `taste_only`, `round_cap`, `no_improvement`, `author_decision`,
  `cancelled`, `error`.
- Completion writes `.work/loops/<id>/handback.json`:

```json
{
  "artifact_path": "chapters/03.md",
  "artifact_type": "chapter",
  "draft_path": ".work/drafts/<id>/chapters/03.md",
  "stopping_reason": "taste_only",
  "rounds_completed": 2,
  "coverage": [{"round": 1, "roles": ["reader-sim", "critic"], "models": {"critic": "…"}}],
  "changes_by_round": ["…"],
  "open_defects": [{"quote": "…", "defect": "…", "consequence": "…", "options": ["…"]}],
  "author_decisions": [{"question": "…", "options": ["…"]}],
  "proposed_canon_updates": [{"path": "kb/…", "change": "…"}],
  "proposed_notes": [{"path": ".context/…", "content": "…"}]
}
```

Also render `handback.md` for humans. Ingest structured fields into DB
(`loop_findings`, summary columns). If parsing fails, mark handback
`unstructured`, expose last message + diff, never silently accept.

### 8.3 Role isolation and tools

- **writer**: receives brief, artifact (with inline comments where revising),
  relevant style/KB context via read-only tools, prior accepted chapters as
  needed, and scoped draft write tool. May use workspace read/search/RAG tools
  except `.work/` of other loops. Must fill/spawn notes in `.work`.
- **critic**: receives full current draft snapshot with inline comments, intent,
  style, prior chapters, relevant canon via read/search/RAG; no network; result
  is structured findings (quote/defect/consequence/options). No draft writes.
- **reader-sim**: receives ONLY cleanRead output of the current version plus
  earlier accepted chapters (clean copies); no outline, plan, notes, reviews,
  RAG, workspace search, `AGENTS.md`, or state note. Labelled `blind: true`.
- **character-sim**: receives only the POV-scoped knowledge slice (character
  state, what they know) plus the clean scene text; no future-twist material.
- **cold-reader**: receives focus-clean text (internal links kept, comments
  stripped) and the target reader description; reports comprehension/stall
  points only.
- **ai_check** (nonfiction helper): deterministic predictable-pattern checks
  from TS port / existing evaluation helpers; optional MELD backend reports
  unavailable rather than failing.

Tool names exposed to loop agents: `read_clean`, `read_workspace_file`,
`search_workspace`, `search_workspace_memory` (writer/critic only),
`list_comments`, `add_comment`, `reply_comment`, `resolve_comment`,
`write_draft`, `read_draft`, `write_work_note`, `style_stats`, `kb_metrics`,
`ai_check`. Step/tool budget per role; abort signal wired to loop cancellation.

## 9. Scheduling

- `POST /api/loops` with `schedule: {kind:'now'} | {kind:'once', at, timezone}`
  (future: `{kind:'cron', expression, timezone}`).
- Persist job (`scheduled` if future, `queued` if now), then register node-cron
  task for scheduled jobs. For `once`, convert local datetime + timezone to a
  cron expression with explicit day/month and destroy the task after it fires.
- Fire callback: re-read DB, atomically claim (`scheduled → queued`), respecting
  concurrency guard (no active loop for the same workspace/artifact; global
  workspace concurrency default 1), then hand to runner. Never run work inside
  the cron callback.
- Boot rehydration: load scheduled jobs, register tasks; overdue `scheduled`
  jobs marked `missed` and either run once (policy `run_once`, default for
  dated runs) or stay `missed` (`mark_missed`). Running jobs found at boot
  become `failed`/`interrupted` with an explicit UI state (no silent resume of
  partial model work) and can be retried.
- Timezone stored as IANA name; UI shows it. Server must be running for jobs to
  fire; shown in dialog and docs.
- Cancel: mark cancelled in DB, destroy cron task, abort active run; callback
  re-check makes races harmless.

## 10. Draft acceptance

- Source hash recorded at loop start; accept submits `expectedSourceHash`.
- If real file changed since loop start, reuse paragraph-level
  `threeWayMerge(baseSnapshot, draft, currentSource)`; non-conflicting edits
  merge; conflicts return diff hunks for the user to resolve in the existing
  diff UI. Never overwrite user edits silently.
- On accept: write merged result to the real file; optionally copy approved
  `proposed_notes` (`.context/` notes) to their destinations and apply
  selected `kb/` proposals; record `accepted`; leave `.work/loops/<id>/` record
  according to retention; optionally remove draft tree.
- On reject: mark `rejected`; delete `.work/drafts/<loopId>/`; keep loop metadata
  record per retention.
- `.work/` support files in `work/` must not be picked up by RAG; verify
  existing hidden-path exclusions cover `.work/`.

## 11. API and event contract

- All endpoints resolve workspace from the same mechanism as existing routes
  (`requestWorkspaceDir` or explicit workspace id/path matching settings) and
  validate the artifact is a Markdown workspace file outside `.work/`.
- Create validation: artifact exists, not hidden, correct extension; brief
  required; round cap within range; active loop not already running on the same
  artifact; role models resolve to a configured endpoint; no Python/harness
  prerequisite.
- SSE event payloads include `seq`, `type`, `at`, and small JSON data; large
  report text referenced by path in `.work` and fetched via detail/draft route.
- Status codes and error shape follow existing routes (`err(400, …)` style).

## 12. UI design (shadcn)

Use primitives from `src/components/ui`: `Button`, `Dialog`, `DropdownMenu`,
`ContextMenu`, `Select`/`ThemedSelect`, `Input`, `Textarea`, `Label`, `Switch`,
`Badge`, `Tooltip`, `Tabs`, `Progress`, `Collapsible`, `ScrollArea`,
`Separator`, `Skeleton`, `AlertDialog`, `Popover`, `sonner` toasts. Add via
shadcn CLI: `sheet`, `alert`, `table` if needed.

- **Entry:** file sidebar context menu and editor header button "Run writing
  loop…" open `RunLoopDialog`.
- **RunLoopDialog:** artifact summary/type (override select); brief; fixed vs
  open; target reader (shown for nonfiction); coverage summary by type; round
  cap; schedule field (Start now / Schedule for date+time+timezone; recurrence
  hidden in v1); role model overrides link/expand; destination `.work/drafts/…`
  preview; warnings; primary `Start loop` / `Schedule`.
- **Loops panel:** Sheet/sidebar list across workspace with status badges,
  scheduled/next time, artifact, progress; live update through SSE; filters;
  click opens `LoopDetail`. Entry point indicator/badge in header.
- **LoopDetail:** Tabs:
  - Overview: brief, status, timeline of rounds/roles/models, stop reason,
    needs-input card with reply + Resume when blocked.
  - Rounds: per-round collapsible reports (critic findings, reader-sim notes,
    character-sim), findings table with status badges; same-version hash shown.
  - Draft: read-only draft content, diff vs real file (`textDiff`), clean-read
    preview toggle showing exactly what blind readers saw.
  - Handback: summary, changes by round, open defects (consequence/options),
    author decisions, proposed canon/notes with checkboxes; Accept / Accept with
    selected proposals / Reject actions with `AlertDialog` confirmations and
    conflict resolution view.
  - Log: live event stream in `ScrollArea` (collapsible tool/spawn lines).
- **Notifications:** `sonner` toast on ready/needs_input/failed; status badge.
- **Settings:** loop section (default round cap, concurrency, timezone,
  missed-run policy) plus loop role entries in Agents settings for per-role
  endpoint/model.
- **Editor comment node:** collapsed marker/chip; `Popover` with `Textarea`
  and `Button`s.

## 13. Testing strategy

- Unit: shared comment grammar; cleanRead parity fixtures (prose/focus/check,
  fences, links, notes line, `%%`); marginComments round-trip against upstream
  `.comments` examples; styleStats/kbMetrics fixture values; aiCheck
  unavailable/backend cases.
- Editor extension: byte-identical load→serialize over upstream example corpus
  (`examples/we-killed-the-dragon/...` fetched into test fixtures with
  attribution) and synthetic edge cases; editing/undo/delete tests; code-fence
  preservation; ensure `NovelEditor` still round-trips existing content.
- Store: schema creation/migration, transactional transitions, double-claim
  prevention, event sequence/replay, workspace scoping.
- Scheduler: fake clock/cron adapter tests for registration, destroy on cancel,
  boot rehydration, overdue/missed-run policies, timezone conversion.
- Engine: fake role-agents (deterministic outputs) covering artifact coverage
  matrix, preflight independent of cap, same-version enforcement, stop reasons,
  needs_input pause/resume, cold redraft trigger, handback parsing/fallback,
  cancellation and abort propagation, no writes outside scoped roots.
- Isolation: tests assert blind role request contexts contain no notes/plan/
  AGENTS/RAG and no workspace tools; draft writes outside draft root are
  rejected.
- Accept: three-way merge with concurrent edits, conflicts, source-hash stale
  response, kb/note application only when selected.
- Routes/UI: route handler tests following `api-routes.test.ts`; component tests
  for dialog validation, status rendering, needs-input submit, review actions
  following existing testing-library patterns.
- Gates: `npm test`, `npm run typecheck`, `npm run lint`, build.
- Manual smoke: schedule a one-round loop on a copy of a sample chapter,
  observe live events, answer a needs-input pause, accept into real file while
  editing it concurrently, reject another, verify `.work/` is gitignored and
  absent from RAG/sidebar.

## 14. Risks and mitigations

- **Prompt adaptation drift from upstream skills**: pin commit, document
  adaptations, prompt-diff on upgrade, keep behaviour tests for loop rules.
- **Native engine complexity**: deterministic state machine with fake-model
  tests; small role surface in v1; web/sweeper deferred.
- **Cost/latency of multi-agent loops**: step/tool budgets per role, round cap,
  cancellation, visible per-spawn usage; concurrency default 1.
- **Editor round-trip data loss**: extension + corpus tests before any loop UI
  ships; opening a doc without extension support is the fallback risk.
- **Hidden-path guard conflicts**: dedicated `.work` accessor and loop routes;
  do not weaken global path validation.
- **DuckDB concurrency with RAG**: separate DB file, existing
  `withRagStore`-style serialization/locking per database path.
- **Server restarts**: DB source of truth, node-cron rehydration, explicit
  missed/interrupted states.

## 15. Out of scope for this implementation

- Harness execution path.
- Python/`uv` runtime support.
- Web research tool for the loop (web-researcher role deferred).
- Sweeper applying canon updates automatically.
- Recurring loop schedules in the UI (API/cron expression storage may exist).
- Full margin-comment browsing/editing UI beyond loop-visible comment tools and
  handback listings.
- `arc-loop`, `muse`/`spark`/`press` as standalone modes.
