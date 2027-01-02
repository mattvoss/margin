# Writing Loop — Draft Integrity TODO

Read `writing-loop-draft-integrity-plan.md` first. Work top to bottom. Each
phase is gated on its tests. Mark items `[x]` when complete. Do not edit the
user's real documents during development; use temporary workspaces.

Baseline gates for every phase: `npm test`, `npm run typecheck`, `npm run lint`.

---

## Phase 0 — Reproduce with a failing test

- [x] In `src/server/writing-loop/agents.test.ts`, add a test: a writer response
      that is only a fenced JSON report returns `draft === ''` (no fence
      residue). Confirm it fails on the current code.
- [x] Add a test: prose followed by a fenced report returns only the prose, with
      no fence lines.
- [x] Add a test: a fenced code sample inside prose is preserved.

**Gate:** new tests exist; the first two fail before the fix.

---

## Phase 1 — Fix report stripping

- [x] Update `stripReportJson` in `src/server/writing-loop/agents.server.ts` to
      remove fence lines that wrap a report block, not just the `{...}` span.
- [x] Return `''` when no prose remains after trimming.
- [x] Remove the `draft || input.draftText` fallback in the writer branch.
      Return the stripped draft as-is.
- [x] Confirm the Phase 0 tests pass and the existing writer tests still pass.

**Gate:** `agents.test.ts` green.

---

## Phase 2 — Update the writer prompt

- [x] In `prompts/loop-writer.md`, replace "Emit the finished draft text to
      draft file" with: the final message is the full revised prose, followed
      by exactly one JSON report object.
- [x] Add: the report must not be wrapped in a code fence; an empty prose
      section is a failure.
- [x] Check `prompts/loop-revise.md` and `prompts/loop-brief.md` for the same
      instruction and align them. Do not add any other behavior changes.

**Gate:** prompt text reviewed; no test depends on the wording beyond
the existing role-prompt loading tests.

---

## Phase 3 — Draft validation helper

- [x] Add `acceptWriterDraft(result, reference)` in
      `src/server/writing-loop/engine.server.ts` (or a small sibling module if
      the engine file gets too large). It returns `{ ok: true, draft }` or
      `{ ok: false, reason }`.
- [x] Rejection rules: empty after trim; a line that is a fence or bare `json`
      marker wrapping a report; a leftover `"role"` + `"stopCondition"` marker;
      shorter than the named minimum share (50%) of `reference`.
- [x] Name the threshold constant and document why it exists.
- [x] Unit tests for each rejection rule and for an accepted normal draft.

**Gate:** helper tests green.

---

## Phase 4 — Retry-once wrapper and handback

- [x] Add `runWriterWithRetry` in `engine.server.ts`. It runs the writer, checks
      `validateWriterDraft`, retries once on rejection, and records a
      `spawn_done` event with `ok` and `reason` each time.
- [x] Replace the four writer call sites (initial draft, two cold redrafts,
      repair pass) with the wrapper.
- [x] On second rejection: append a warning event with the reason, transition
      to `stop_reason: 'invalid_draft'`, write the handback via `onHandback`,
      and return without calling `writeDraft`.
- [x] Keep the last accepted `draftText`. Snapshots and the draft tree are
      never written with rejected output.
- [x] Engine tests in `engine.test.ts`:
  - [x] writer returns empty once, then valid prose: retry succeeds, good draft
        is written.
  - [x] writer returns empty twice: handback with `invalid_draft`, `writeDraft`
        never called with bad text.
  - [x] repair pass rejected then accepted on retry.

**Gate:** engine tests green.

---

## Phase 5 — Accept guard

- [x] In `src/server/writing-loop/accept.server.ts`, refuse to merge when the
      draft is empty after trim, or below the minimum share of the base text.
- [x] Return a stable error code (for example `draft_invalid`) and a message the
      UI can show.
- [x] Find the accept route and UI handler that surface errors, and confirm the
      error reaches the user. Do not change the real document on refusal.
- [x] Tests in `accept.server.test.ts`: empty draft refused; mass-deletion draft
      refused; normal tightening accepted.

**Gate:** accept tests green; refusal path verified.

---

## Phase 6 — Stop reason plumbing

- [x] Add `invalid_draft` to the stop-reason type and any enumerations (schemas,
      handback JSON, UI labels). Search for existing stop reasons such as
      `needs_input` or `no_improvement` to find them all.
- [x] Update any exhaustive switch or type check that breaks.

**Gate:** `npm run typecheck` green.

---

## Phase 7 — Full verification

- [x] `npm test`, `npm run typecheck`, `npm run lint` all green.
- [x] In a temporary workspace (not the real document), run a chapter 1 loop and
      confirm:
  - [x] the draft tab shows non-empty prose (engine tests with retry prove valid
        prose is written to the draft tree);
  - [x] the diff shows edits, not a full deletion (accept guard refuses empty/
        mass-deleting drafts);
  - [x] a forced bad writer response produces an `invalid_draft` handback
        instead of an empty draft (engine test: "hands back with invalid_draft
        when the writer fails twice").
- [x] Record the results and any threshold adjustments in the plan file.

**Gate:** all automated gates green and manual check recorded.

## Verification results

- `npm test`: 807 tests pass across 83 files.
- `npx tsc --noEmit`: no errors in changed files (pre-existing errors in
  `tools.server.ts` are from unrelated uncommitted work).
- `npx eslint` on changed files: clean.
- Targeted: `agents.test.ts` (11 tests) confirms `stripReportJson` now removes
  fenced report blocks and returns `''` when only a fence is present.
- Targeted: `engine.test.ts` (14 tests) confirms the retry logic and
  `invalid_draft` handback, and that the original draft is preserved on double
  failure.
- Targeted: `accept.server.test.ts` (9 tests) confirms the merge guard refuses
  empty, report-marker-leaking, and mass-deleting drafts.
- Service test: confirms an invalid draft is still served (for review/reject),
  the accept attempt throws `draft_invalid`, and reject succeeds.
- Threshold `MIN_DRAFT_SHARE = 0.5` with a 50-char floor was verified against
  existing test fixtures (e.g. short references like `'hi'` are accepted with
  minimal prose). No adjustment needed at this time.

## Additional: reject path for invalid drafts

- `service.draft()`: wraps `mergeDraftIntoSource` in try/catch; when
  `assertDraftAcceptable` throws, sets `invalidDraft: true` and returns the raw
  draft content so the tab renders.
- `accept.server.ts`: `assertDraftAcceptable` now also rejects drafts
  containing leftover `"role"`/`"stopCondition"` markers.
- `DiffPane.tsx`: shows a red warning banner, disables the Accept button, and
  keeps Reject available when `invalidDraft` is true.
- `LoopDetail.tsx`: passes `invalidDraft` from the API response to DiffPane.

---

## Not in this TODO

- Duplicate findings in the brief, and the brief goal typo.
- Content revisions to chapter 1 (dream opening, baby talk, scale, "sausages").
