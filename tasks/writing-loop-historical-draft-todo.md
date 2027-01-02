# Writing Loop — Historical Draft in the Draft Tab TODO

Read `writing-loop-historical-draft-plan.md` first.

Baseline gates: `npm test`, `npm run typecheck`, `npm run lint`.

## Phase 1 — Handback schema + persistence

- [x] Add `proposedDraft?: string` to `HandbackSchema`.
- [x] Populate it in `writeHandback` from `draftText`.
- [x] Test: handback.json for a finished loop contains `proposedDraft`.

**Gate:** schema tests green.

## Phase 2 — Draft fallback

- [x] `draft()` falls back to `handback.json`'s `proposedDraft` when the draft
      tree is gone, setting `historical: true`; returns `null` when no handback.
- [x] Add `historical: boolean` to the return type.
- [x] Test: finished-accepted job returns historical proposed text.
- [x] Test: existing reject-returns-null case still passes.

**Gate:** service tests green.

## Phase 3 — UI read-only historical view

- [x] Add `historical?: boolean` prop to `DiffPane`.
- [x] `LoopDetail` Draft tab passes it and forces read-only + hides actions.
- [x] Add banner in `DiffPane` for the historical case.
- [x] Test: render snapshot for historical draft.

**Gate:** DiffPane tests green.

## Phase 4 — Verification

- [x] `npm test`, `npm run typecheck`, `npm run lint` all green.
- [x] Manual notes recorded.

**Gate:** all green.
