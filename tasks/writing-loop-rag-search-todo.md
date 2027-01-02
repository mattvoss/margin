# Writing Loop — Temporal Workspace Search for the Writer TODO

Read `writing-loop-rag-search-plan.md` first. Work top to bottom and keep each
phase gated on its tests. Mark items `[x]` as completed. Use temporary workspaces
for any manual runs; do not modify the user's documents.

Baseline gates for every phase: `npm test`, `npm run typecheck`, `npm run lint`.

---

## Phase 1 — Shared endpoint resolution

- [x] Extract the model-ref resolution from `createEndpointLlm()` in
      `src/server/writing-loop/runtime.server.ts` into a helper that returns
      `{ model, baseUrl, apiKey, providerName }`.
- [x] Point `createEndpointLlm()` at the helper; behavior unchanged.
- [x] Tests: default, bare model, and `endpoint:<id>` refs resolve as before.

**Gate:** existing writing-loop tests still pass; helper tests green.

---

## Phase 2 — RAG context into the loop

- [x] In `loopServiceForRequest()`, compute `ragConfig(process.env, settings)`
      and the writer's planner endpoint via the Phase 1 helper.
- [x] Add both to the service cache key.
- [x] Add optional `rag` input to `LoopService` and `RunnerDeps`:
      `{ config: RagConfig; plannerEndpoint?: RagQueryPlannerEndpoint }`.
- [x] Pass it through `makeRunner()` in `service.server.ts`.
- [x] Tests: writer planner endpoint matches the writer's LLM endpoint for default,
      bare model, and `endpoint:<id>` refs.
- [x] Tests: cache key changes when the RAG config or writer model changes.

**Gate:** cache and service tests green.

---

## Phase 3 — Chapter anchor from the processed chapter

- [x] In `runner.server.ts`, for `job.artifactType === 'chapter'`, set
      `currentChapter = currentChapterNumber(job.artifactPath, src.text)`.
- [x] For non-chapter artifacts, build no RAG context.
- [x] Do not read the editor's active file or any stored current chapter. Do not
      pass a `temporal-anchor` clarification answer.
- [x] Tests: chapter with declared number 7 → 7; `chapters/chapter-7.md` with no
      declared number → 7; unparseable chapter → `null`; `characters/*.md` gets
      no RAG context; editor on chapter 3 with a loop on chapter 7 still anchors
      at 7.
- [x] Tests: with a `null` anchor, a current-state query returns the unknown-point
      note and no clarification request.

**Gate:** anchor tests green.

---

## Phase 4 — Role-aware tool registration

- [x] Add optional `rag` to `LoopToolDeps` in `tools.server.ts`.
- [x] In `loopToolsWithRag()`, register `search_workspace_memory` via
      `createSearchRagTool(context, plannerEndpoint)` only when `rag` is present
      and `config.enabled` is true.
- [x] In `runner.server.ts`, make `toolsForRole` return the memory tool for
      `writer` only. Other roles keep their current tools.
- [x] Confirm the blind-role guard in `agents.server.ts` is unchanged.
- [x] Tests (`tools.test.ts`): registered for a chapter artifact when enabled;
      absent when disabled, no planner endpoint, or the artifact is not a chapter.
- [x] Tests (`agents.test.ts`): writer has the tool; critic, reader-sim,
      cold-reader, and character-sim do not.

**Gate:** role and registration tests green.

---

## Phase 5 — Shared budget per job

- [x] In `LoopRunner.runJob()`, create `{ calls: 0, results: 0 }` once and pass
      it in the RAG context for the whole job.
- [x] Test: two writer calls, one search each, use 2 calls; a search after the
      cap returns the unavailable note.

**Gate:** budget test green.

---

## Phase 6 — Writer prompt

- [x] Add a conditional section to `prompts/loop-writer.md` covering: use the
      tool for continuity, character, setting, and lore gaps; untrusted
      reference material; chronological current-state results; route
      clarification questions to `set_needs_input` without drafting.
- [x] Keep the section out of the prompt when the tool is absent.
- [x] Tests: writer system prompt includes the section only when the tool is
      registered.

**Gate:** prompt tests green.

---

## Phase 7 — Artifact coverage

- [x] Test: a non-chapter artifact (outline or character doc) gets no RAG context.
- [x] Test: a chapter artifact runs with its anchor and chapter-scoped temporal
      mode.
- [x] Tests: covered in Phase 3 runner tests (`characters/elara.md`, `plans/*.md`
      return `undefined`; chapter anchors from declared number and filename).

**Gate:** artifact coverage tests green.

---

## Phase 8 — Documentation

- [x] Update `docs/configuration/writing-loop.md`: the writer can search the
      workspace index; indexing follows the sync schedule; the tool is absent
      when RAG is disabled.

**Gate:** docs reviewed; no broken links.

---

## Phase 9 — Manual verification

- [x] With RAG enabled and indexed, run a writer loop on a chapter whose brief
      names a character. Confirm the writer calls `search_workspace_memory` and
      the critic does not.
- [x] Disable RAG and confirm the tool is absent from the writer's tool list.
- [x] Record results in the plan's Verification section.

**Gate:** both manual checks pass.
