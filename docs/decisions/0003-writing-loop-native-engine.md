# ADR-003: Run Writing Loops with Margin's AI SDK engine

## Status
Accepted

## Date
2027-01-01

## Context

Writing Loop needs durable scheduling, specialized review roles, and an explicit
accept/reject boundary around a live Markdown document. Existing Margin
harnesses run external agent CLIs with broader workspace authority; delegating a
loop to them would make per-role blindness and the no-write-before-accept rule
prompt-dependent. The pinned upstream writing-loop material includes Python
utilities, but the application does not require a Python runtime.

## Decision

Implement a deterministic server-side state machine with fresh AI SDK role calls.
DuckDB is the durable source of job/event state, node-cron supplies timers, and
drafts/reports live under the workspace's hidden `.work/` tree. The runner only
reads the source document. A user action is required to merge an accepted draft
into the source. Workspace reads, draft writes, and role context are scoped by
code rather than relying on instructions to the model.

If the source changes during a run, return a merge preview without writing.
Confirmation includes the hash of the source shown with that preview. If the
source changes again, require another preview/confirmation. Overlapping edits
remain unwritten; manual hunk resolution is not part of v1.

Only one active run per workspace-relative artifact is allowed. The guard is
kept in the service's serialized DuckDB create path and is covered by concurrent
create tests.

## Alternatives considered

### Execute an installed CLI harness

Rejected: harnesses may read/write the workspace under their own execution
model, do not give the loop a reliable per-role tool boundary, and would make
`no real-file edits` a prompt convention rather than an application invariant.

### Execute the upstream Python scripts

Rejected: this adds a runtime/deployment requirement and duplicates the
TypeScript app's existing filesystem and AI integration. Deterministic utilities
needed by the loop are ported to TypeScript instead.

### Write generated drafts directly to the source and rely on undo

Rejected: intermediate work would be visible and could overwrite concurrent
author edits. Separate drafts plus a guarded three-way merge keep the author in
control.

## Consequences

- AI SDK role calls can use configured endpoints/models and be tested with fake
  model responses.
- `.work/` is implementation state and must remain excluded from normal file
  discovery, RAG, and mentions.
- Scheduled work requires the Margin server process to be running. Scheduling is
  designed for one active server instance per shared store/workspace.
- v1 does not perform web research, automatically apply canon changes, expose
  recurring schedules in the UI, or offer a manual hunk-conflict editor.
- The DuckDB schema and merge behavior require regression tests, particularly
  for workspace ownership, interrupted runs, and source changes between preview
  and confirmation.
