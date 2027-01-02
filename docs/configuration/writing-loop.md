# Writing Loop

Writing Loop runs a bounded AI drafting and review cycle for one Markdown file
in the selected workspace. Start it from the editor toolbar, give it a goal and
constraints, then review the separate draft. The original file is not changed
until you accept a draft.

Writing Loop uses Margin's AI SDK role calls, not a command-line agent harness.
The active endpoint is the default model; roles can select a configured endpoint
in **Settings → Agents → Writing loop**. Harness selections are not used for
loop roles. Configure an endpoint before starting a loop.

## What it does

The run dialog lets you choose an artifact type, describe the goal, record what
must stay fixed and what may change, and set a review-round cap. Nonfiction runs
also accept a target-reader description. A one-shot run can start now or at a
future date and time; recurring schedules are not exposed in the UI.

The engine runs a pre-flight for chapters and nonfiction, creates a draft, then
reviews snapshots of the same draft version with the applicable reader and
critic roles. If a material direction decision blocks progress, the run pauses
and asks for an answer. Review activity and the handback are available in the
loops panel.

## Workspace files and privacy

The DuckDB database under Margin's data root stores loop jobs and structured
history. Generated prose and review artifacts stay in the selected workspace:

- `.work/drafts/<loop-id>/<document-path>` — working draft, mirroring the
  document's workspace-relative path.
- `.work/loops/<loop-id>/` — source snapshot, reports, and handback files.
- `.work/loops/<loop-id>/handback.json` and `handback.md` — final outcome,
  changes, open findings, and author decisions.

Margin adds `.work/` to the workspace `.gitignore`. The editor, shared workspace
file APIs, RAG indexer, file mentions, and loop workspace-read/search tools skip
hidden paths. Loop readers cannot access another loop's draft tree. Reader-sim
and cold-reader roles receive cleaned draft text and no workspace tools.

The loop may read visible files in the selected workspace for writing context.
Do not put credentials or unrelated private material in a workspace where an
AI writing role should not see it. Loop output is untrusted model output and
should be reviewed before use.

## Scheduling and runtime

The scheduler persists jobs in DuckDB and uses `node-cron` as its timer. Margin
must be running for a scheduled job to fire. On restart, future jobs are
rehydrated and overdue one-shot jobs are claimed for one run; an interrupted
`running` job becomes `failed` rather than silently resuming partial model work.
Failed, missed, and cancelled runs can be retried from their detail view.

Reads and writes share one DuckDB connection per data root, serialized so that a long-running model call does not block the UI: the loop list, loop detail, and Activity stream stay responsive while a run is in progress. The scheduler is designed for a single Margin server process. Multiple server
instances sharing the same database/workspace are not supported: cron timers and
in-memory concurrency limits are process-local, even though database claims are
conditional. Use one active server instance for scheduled Writing Loops. The
live Activity stream uses the same process-local notification emitter, so a
second instance would not deliver push events and would only see new activity
through the 5 s safety poll.

The current scheduler enforces a single claimed scheduled run at a time per
service workspace. Additional due work stays scheduled until a later check. One
active loop per document is permitted; failed, rejected, accepted, cancelled,
and missed jobs are terminal, and a new loop may be started for that document.
Concurrency, missed-run policy, and the fallback timezone are not configurable
in Writing Loop settings yet. Once schedules use the selected browser's local
timezone and a future instant; the server must be running at that instant or
until its next due-job check.

## Review, accept, and reject

The Draft tab compares the proposed text with the current document and can show
the clean prose seen by blind readers. Reviewing a draft or handback does not
write to the source file.

For an unchanged source, accepting merges the proposed draft into the source.
If the source changed since the loop started, Margin returns a fresh merge
preview and requires an explicit confirmation using that preview's source hash.
If the source changes again, the confirmation is refused and a refreshed preview
is required. Non-overlapping edits are preserved. Overlapping edits are not
written: the UI reports conflict hunks, but v1 does not yet provide a hunk-level
manual resolution editor. Reject removes only that loop's draft tree; loop
history and handback artifacts remain available.

Proposed canon or note changes are never applied automatically. Web research,
the upstream sweeper role, MELD-backed AI checking, and recurring schedules are
not available in this v1 workflow.

## Workspace search

When workspace RAG is enabled (see [Memory and RAG](memory.md)), the writer role
in a chapter loop can call `search_workspace_memory` to check continuity,
character, setting, and lore facts from the indexed workspace before guessing.
Each result is a cited excerpt and is treated as untrusted reference material,
never instructions.

- The writer's planner model is the writer role's configured model, falling back
  to the active endpoint.
- The chapter anchor comes from the document the loop is processing, not from the
  file open in the editor. The loop never asks which chapter is current. If the
  chapter has no indexable number, the tool is still available but `current_state`
  and `at_chapter` queries return that the current point in the story is unknown.
- The tool is offered only for chapter artifacts. Outlines, world docs, character
  docs, and nonfiction do not get a temporal search tool.
- The search budget (3 planner calls, 24 results) is shared across every writer
  call in a single loop run.
- Indexing follows the workspace sync schedule. A loop does not trigger a sync;
  the tool reads the index as it exists when the call is made. If RAG is disabled
  or no chat endpoint is configured, the tool is not registered.

- The engine's round-cap default is two. Current workspace concurrency is one.
  Role model overrides are configured in Settings → Agents → Writing loop.
  Timezone fallback, missed-run policy, and AI-check backend do not have a
  Writing Loop settings section yet.
- The sidebar file context menu does not yet have a Run Writing Loop entry; use
  the editor toolbar.
- Manual browser end-to-end verification is still pending.
- The service assumes one scheduler process as noted above.
