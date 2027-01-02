# Writing Loop — Draft Integrity Fix Plan

## Problem

A writing-loop run produced an empty draft. The draft tab showed nothing, and
the diff showed all original prose as deleted.

Observed writer output (final message) contained only a fenced report:

```
```json
{ "role": "writer", ... "stopCondition": "proceed" }
```
```

Root cause, traced through the code:

1. `stripReportJson` (`src/server/writing-loop/agents.server.ts`) removes the
   `{...}` span but leaves the surrounding code fence, producing
   `` ```json\n\n``` `` instead of an empty string.
2. The writer branch returns `draft: draft || input.draftText`. The fence
   residue is truthy, so it is used as the new draft. The fallback to the
   source text never fires.
3. `engine.server.ts` writes that residue with `fs.writeDraft`, snapshots it,
   and passes it to the reviewers. Reviewers see an empty document, and the
   accept merge treats the source prose as deleted.
4. `accept.server.ts` has no guard against an empty or mass-deleting draft.

Nothing in the real document is changed until accept, so no user file is
damaged yet.

## Decisions (agreed)

- **Writer output channel:** the final message is the revised prose, followed
  by one JSON report. The engine reads only that message. No file read-back.
  `write_draft` is not used for the result.
- **Invalid draft handling:** retry the writer once with the same inputs. If
  the retry is also invalid, stop with a handback, keep the last good draft,
  and do not call `writeDraft` with bad text.
- **Fallback removed:** `stripReportJson` returns `''` when no prose remains.
  The `draft || input.draftText` fallback is removed. The engine decides what
  an empty result means.

## Design

### 1. Prompt contract (`prompts/loop-writer.md`)

- Replace "Emit the finished draft text to draft file" with: the final message
  is the complete revised prose, then exactly one JSON report object.
- State that the report must not be wrapped in a code fence, and that an empty
  prose section is a failure.

### 2. Report stripping (`agents.server.ts`)

- `stripReportJson` removes a report block together with any fence lines
  wrapping it (an opening line such as ```` ```json ````, and a closing
  ```` ``` ````).
- After removal, trim. If nothing remains, return `''`.
- The writer branch returns the stripped text as `draft`, with no
  `input.draftText` fallback.

### 3. Draft validation and retry (`engine.server.ts`)

A helper `acceptWriterDraft(result, reference)` returns `{ ok: true, draft }`
or `{ ok: false, reason }`. A draft is rejected when:

- it is empty after trimming;
- it contains a fence line (a line starting with ```` ``` ````) or a bare
  `json` line that is not inside the prose (a leftover from a report);
- it contains a JSON report marker (`"role"` together with `"stopCondition"`);
- it is shorter than a minimum share of the reference text (the snapshot for
  repair and cold redraft, the source for the initial draft). The initial
  threshold is 50%, set as a named constant so it can be tuned.

Wrap the three writer call sites (initial draft, repair pass, cold redraft) in
one function, `runWriterWithRetry`:

1. Run the writer. If the result is accepted, return it.
2. If rejected, record a `spawn_done` event with `ok: false` and the reason,
   then run the writer once more with the same inputs.
3. If the retry is rejected, record a `handback` event with the reason and
   transition the job to a stopped state with `stop_reason: 'invalid_draft'`.
   Write the handback through `onHandback`, as the existing needs-input paths
   do. Return without calling `writeDraft`.

The last accepted `draftText` is kept. Snapshots and the draft tree are never
overwritten with rejected output.

### 4. Accept guard (`accept.server.ts`)

- `applyAccept` (or its caller) refuses when the draft is empty after trimming,
  or when it is below the same share of the base text.
- The refusal returns a clear error code (for example `draft_invalid`) so the
  UI can show a message. The real document is not modified.

### 5. Stop reason

- Add `invalid_draft` to the loop stop-reason type and anywhere the UI or
  handback schema enumerates stop reasons. Confirm the exact location during
  implementation.

## Out of scope

- Duplicate findings in the loop brief (`note` and `warning` copies).
- The typo "amp the psychological…" in the loop brief goal.
- Content findings from the chapter 1 review (dream opening, baby talk, scale,
  "sausages"). These are revision work after the pipeline produces real prose.
- Changing the critic or reader-sim roles.

## Risks

- **Threshold too strict:** a heavy tightening pass may legitimately cut more
  than 50%. Mitigation: named constant, and a test that a 40% cut with valid
  prose is still accepted or is a deliberate, documented choice.
- **Fence detection false positives:** prose that legitimately includes a code
  fence would be rejected. Mitigation: the writer prompt forbids fenced report
  output, and validation only rejects fences that wrap a JSON report, not all
  fences. Tests must cover a fenced code sample inside prose.
- **Retry cost:** a second writer call doubles cost on a bad response. Accepted
  as the agreed trade-off.

## Verification

- `npm test`, `npm run typecheck`, `npm run lint` all green.
- Targeted: `agents.test.ts`, `engine.test.ts`, `accept.server.test.ts`.
- Manual: rerun the chapter 1 loop in a temporary workspace (not the real
  document) and confirm the draft tab is non-empty and the diff shows edits,
  not deletions.
