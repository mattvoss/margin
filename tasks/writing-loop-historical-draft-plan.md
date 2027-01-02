# Writing Loop — Historical Draft in the Draft Tab Plan

## 1. Objective

After a loop is accepted or rejected, the working draft tree
(`.work/drafts/<loopId>/`) is deleted. The Draft tab therefore returned "unavailable"
for finished jobs. Persist the proposed draft text in the handback so the Draft tab
can show what was produced for accepted and rejected jobs, read-only, with a banner
explaining the historical context.

## 2. Current state

- `LoopService.accept()`, `confirmAccept()`, `reject()`: each deletes
  `.work/drafts/<id>/` after writing to the source file (or on reject).
- `LoopService.draft()` reads the draft file from `.work/drafts/<id>/`; returns
  `null` when the file is gone, so the Draft tab shows the unavailable message.
- `writeHandback()` (runner) writes `handback.json` with a `draftPath` string but
  does not embed the draft text.
- `LoopDetail.tsx` Draft tab: shows a `DiffPane` when `draft` is present, otherwise
  an unavailable notice. `canReject`, `canAccept` are derived from `job.status`.

## 3. Locked decisions

1. **Persist proposed draft text in the handback.** Add `proposedDraft?: string` to
   `HandbackSchema`. `writeHandback` populates it from the final draft text.
2. **Fallback in `draft()`.** When the working draft file is missing, read
   `handback.json` and use its `proposedDraft` as the content. Set
   `historical: true` on the returned object. This only triggers for accepted or
   rejected jobs, because those are the only statuses that delete the draft tree
   AND were preceded by a handback write.
3. **No new data for not-yet-finalized jobs.** Jobs that never ran or were
   cancelled mid-flight have no `proposedDraft` in `handback.json`; `draft()`
   still returns `null` for those. The existing reject test (which deletes the
   draft tree without a handback) still expects `null`.
4. **Read-only historical view.** The Draft tab forces `readOnly` when
   `draft.historical` is true, and hides accept/reject/confirm actions. A banner
   explains that the working draft was removed and the text is captured from the
   handback.
5. **Anchor unchanged for the RAG search.** Non-related. This change is
   independent of chapter anchoring.

## 4. Tasks

### Task 1 — Handback schema + persistence

- Add `proposedDraft: z.string().optional()` to `HandbackSchema` in
  `schemas.ts`.
- In `writeHandback()` in `runner.server.ts`, set
  `handbackValue.proposedDraft = draftText` when `draftText` is non-empty.
- Acceptance: `handback.json` for a finished loop contains `proposedDraft`.

### Task 2 — Draft fallback

- In `service.draft()`, when the draft file (and base) is absent, read
  `handback.json` from `.work/loops/<id>/handback.json`. If it has
  `proposedDraft`, use it as `content` and set `historical: true`.
  Otherwise return `null`.
- Add `historical: boolean` to the return type.
- Acceptance: after accept/reject removes the draft tree, `draft()` returns the
  proposed text with `historical: true` when `proposedDraft` was persisted;
  returns `null` when no handback exists.

### Task 3 — UI read-only historical view

- Add `historical?: boolean` to `DiffPaneProps` and destructure it.
- `LoopDetail.tsx` Draft tab: pass `historical={draft.historical}`, force
  `readOnly` when historical, and suppress accept/reject/confirm actions when
  historical.
- Add a banner in `DiffPane` for the historical case.
- Acceptance: render snapshot shows the banner and no action buttons for a
  historical draft.

### Task 4 — Tests

- `service.server.test.ts`: simulate a finished loop (handback.json with
  `proposedDraft`, draft tree removed) and assert `draft()` returns
  `historical: true` with the proposed content.
- `DiffPane.test.tsx`: snapshot test for the historical banner.
- Existing reject-returns-null test still passes.

## 5. Files to change

- `src/server/writing-loop/schemas.ts`
- `src/server/writing-loop/runner.server.ts` (`writeHandback`)
- `src/server/writing-loop/service.server.ts` (`draft()`)
- `src/components/loops/LoopDetail.tsx`
- `src/components/loops/DiffPane.tsx`
- `src/server/writing-loop/service.server.test.ts`
- `src/components/loops/DiffPane.test.tsx`

## 6. Out of scope

- Recovering a draft that was never finalized (no handback written).
- Showing a diff for historical drafts differently from live drafts.
- Changing the accept/reject side effects on the draft tree.

## 7. Verification

- `npm test` for writing-loop service and DiffPane tests.
- `npm run typecheck` and `npm run lint`.
- Manual: accept a loop, then reopen its detail; the Draft tab shows the proposed
  text read-only with a "Historical draft" banner. Then reject a loop that ran to
  completion; the Draft tab shows the proposed text too.
