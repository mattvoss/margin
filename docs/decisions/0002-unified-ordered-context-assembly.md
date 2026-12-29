# ADR-002: Unified ordered context assembly for lean agent prompts

## Status

Accepted. Slices 1–5 implemented and gated green (build/typecheck/tests/lint).

## Date

2026-12-28

## Context

This ADR is the implementation plan for the lean-context strategy decided in **ADR-001** (lean agent context via core state and on-demand retrieval). ADR-001 decided *what* context to shrink and *how* to source it; this ADR decides *how to assemble* prompts so the lean context is actually delivered without waste.

A trace of the current endpoint assembly in `src/server/assist-stream.server.ts` shows two structural defects that defeat the lean goal regardless of what we put in context.

### Defect 1 — every volatile piece is sent twice

The chat path (`performChat`) builds an "expanded instruction" that re-embeds the full context blob and then sends that same content again as separate messages. `assembleAssistMessages(chatSystemPrompt, history, files, user, characterMessage)` produces:

```
[0] system: simple-chat.md
            + expandedPromptInstruction(request,
                [composed.files, composed.user, characterMessage, ragContext])   ← baked in
            + "\n\n" + ragContext                                                 ← AGAIN
[1..n] history: chat pairs (last N, by recency)
[n+1] user: composed.files        ← REFERENCED_FILES   (same as baked into [0])
[n+2] user: characterMessage      ← full cast JSON     (same as baked into [0])
[n+3] user: composed.user         ← RECENT_EDITS+anchor+USER_MESSAGE (same as [0])
```

`composed.files`, `characterMessage`, `composed.user`, and `ragContext` each appear **twice**. The edit planner and writer paths each send `characterMessage` twice (baked into `expandedPlannerSystem` / `expandedEditSystem` plus a separate user message). The write pipeline embeds `characterMessage` in both the expanded instruction and the per-stage context, shipping the full cast to up to nine stages.

### Defect 2 — volatile content is baked into the system prompt, busting the prefix cache

`expandedPromptInstruction` folds volatile content into the **system** prompt. But `cacheOptsForSession` keys the endpoint prefix-cache slot off `systemPrompt`, and `buildChatHistoryMessages` (`src/server/assist.server.ts`) is explicitly designed around a *frozen system head + stable history prefix + volatile final user*. Baking volatility into the system means the "frozen head" changes every turn, so the prefix cannot be reused. The harness paths (`buildHarnessChatPrompt` / `buildHarnessEditPrompt`) do **not** have this problem — they build a single `harnessPrompt` in one pass with no duplication — which is the clean pattern to generalize.

### Supporting facts from the trace

- `buildGeneratorPrompts` (writer) already sends referenced files exactly once, sorted for stable caching, and keeps the anchor window + `INSTRUCTION` in the final user message — a near-correct template that the surrounding `expandedPromptInstruction` wrapper undoes for the character message.
- Retrieval profiles `continuity` (default), `drafting`, `lore` and the temporal modes `current_state | at_chapter | historical | general` already exist to supply on-demand detail (ADR-001).
- `@mention` expansion (`expandMentionedFiles`, `src/server/mentions.server.ts`) pulls up to `DEFAULT_MENTION_MAX_FILES = 40` files transitively with no relevance filtering — a third bloat source that intersects the lean goal.

## Decision

Replace the `expandedPromptInstruction` + `assembleAssistMessages` pairing with a **single ordered, tagged context model** in which each piece appears exactly once, and keep the system head frozen so the prefix cache works.

### 1. One ordered context model

Introduce a list of tagged pieces:

```ts
type ContextPiece = {
  role: 'system' | 'user'
  tag: 'prompt' | 'files' | 'characters' | 'history' | 'document' | 'rag' | 'instruction'
  content: string
}
```

Canonical order, stable/frozen first → volatile last, so the endpoint prefix cache reuses the head across turns:

```
prompt → files → characters → history → document → rag → instruction
```

A single `assembleContext(pieces)` emits `{ messages, fullUser }`: the `system`/`prompt` piece first, then user pieces in canonical order, each tag appearing **once**. This removes the duplication by construction — there is no separate "expanded instruction" that re-embeds content.

### 2. Keep the system head frozen

The `prompt` piece is the frozen prompt file only (`simple-chat.md`, `simple-writer.md`, `scene-planner.md`, …). The one genuinely useful part of `expandedPromptInstruction` — the directive *"fill routine, low-impact gaps; do not invent continuity-critical facts; use workspace RAG, then the questionnaire"* — moves into the `instruction` piece (or into the prompt files) **without re-embedding the content**. Volatile content never touches the system prompt, restoring the frozen-head layout `buildChatHistoryMessages` was built for.

### 3. Lean `characters` piece (implements ADR-001 decisions #1 and #3)

```
CHARACTERS: {
  current_state: { location, description },          // immediate story state — always on
  characters: [ inPlay.map(c =>
     ({ name, aliases, status, role, relationships? }) ) ]   // roster only, no full JSON
}
```

Clothing/appearance detail, motivations, and dynamic physical state are **not** in this piece; they are retrieved on demand through the RAG/temporal tools (ADR-001 hybrid sourcing). "In play" = `active` and (named in the request/anchor text or `last_seen` within a recent chapter window); the exact heuristic is an open question below.

### 4. Relevance-ranked `history` piece (implements ADR-001 decision #2)

Keep the last `history_turns` turns as a candidate pool, embed each against the existing RAG embedder, score cosine similarity to the current request, keep the top-k above a threshold, re-ordered oldest-first. Fall back to the unchanged recency window when RAG/embeddings are unavailable.

### 5. Per-mode piece selection

| Mode | Pieces |
|---|---|
| Chat (endpoint) | prompt · files? · characters · history(ranked) · document(anchor) · rag? · instruction |
| Edit planner (endpoint) | prompt · characters · history(RECENT_EDITS) · document(manifests + anchor) · rag? · instruction |
| Edit writer (endpoint) | prompt · files(planner-selected) · characters · document(anchor window) · instruction |
| Write pipeline | shared characters · per-stage retrieved detail; drop the full-cast broadcast to every stage |
| Scene planner (endpoint) | prompt · characters · files · document(draft tail) · history(planner pairs) · instruction |
| Harness (chat/edit/planner) | **unchanged** — already single-pass and non-duplicating; optionally route through `assembleContext` for consistency |

### 6. Scope the duplication fix first

The harness paths need no de-dup. The endpoint chat path is the highest-value, lowest-risk first slice: it has the most duplication (four pieces ×2) and the clearest cache win.

## Alternatives Considered

### A. Keep `expandedPromptInstruction`, just dedupe by hand at each call site
- Pros: smallest diff; each site edits its own assembly.
- Cons: leaves four call sites (chat, planner, writer, write) independently responsible for not double-sending; the drift that created the duplication returns. Rejected: the duplication is a structural property of the two-function design, not a per-site bug.

### B. Drop `expandedPromptInstruction` entirely (no directive at all)
- Pros: simplest; guaranteed no duplication.
- Cons: loses the "fill routine gaps, don't invent continuity-critical facts" behavior that guards against hallucinated continuity. Rejected: preserve the directive, just relocate it out of the content-embedding path (decision #2).

### C. Unified ordered, tagged context model with a frozen system head (chosen)
Removes duplication by construction, restores prefix caching, and gives each mode an explicit, testable piece list. Slightly larger refactor than A, but it is the shape ADR-001 requires (a stable core + retrievable detail) and it matches the already-clean harness pattern.

## Consequences

- **Benefits:** immediate token/cost reduction (chat ships the files + cast + rag + user blocks once instead of twice); restored prefix-cache hit rate from a genuinely frozen system head; a single, testable assembly path per mode; the lean `characters` and ranked `history` pieces from ADR-001 drop into a defined slot instead of being bolted onto every call site.
- **Risks / required work:**
  - `assembleContext` must reproduce the exact prefix-cache ordering guarantees the current per-mode code achieves (sorted `files`, stable `history` prefix). These invariants need tests.
  - The write pipeline currently threads one big `context` string through `runWritingPipeline`; splitting it into shared vs. per-stage pieces is the most involved change and should be its own slice.
  - Behavior parity: existing tests assert on `fullUser` and message order (e.g. `assist-cache.test.ts`); the new assembler must preserve observable ordering for unchanged inputs.
  - `expandedPromptInstruction` is also used to build the `send({ status: 'thinking_chunk', … })` preview chunks shown in the UI; those call sites must be updated to the new model so the streamed preview stays consistent.
- **Follow-ups (not in this ADR):** the "in play" heuristic and its chapter window; whether `@mention` expansion should be relevance-filtered or capped lower under the lean model; a setting to tune history top-k / threshold.

## Implementation Slices

1. **`assembleContext` + chat path.** Add the tagged-piece model and `assembleContext`; rewrite `performChat` to emit pieces once and keep the system head frozen. Add parity tests against the current chat output ordering. *(highest value, lowest risk)* — **Done.**
2. **Lean `characters` + ranked `history` pieces.** Implement the in-play roster and relevance-ranked history (ADR-001), wired into the chat slice. — **Done** (delivered under ADR-001 Slice 4; the lean `characters` and ranked `history` pieces slot into `assembleContext`).
3. **Edit planner + writer.** Route both through `assembleContext`; remove the `characterMessage` duplication; keep planner-selected files sorted. — **Done.** The planner emits `prompt`/`characters`/`document`; the writer emits `prompt`/`files`/`characters`/`document`; the frozen head is `system` + `CONTEXT_FILL_DIRECTIVE` (cached), and the directive is no longer baked into the cached system prompt.
4. **Write pipeline.** Share the lean `characters` piece across stages; retrieve per-stage detail instead of broadcasting the full cast. — **Done.** The lean cast ships once in the shared write `context` (consumed by every stage's STORY CONTEXT user message); `expandedWriteInstruction` is now directive-only framing (no re-embedded context), so each write stage's system carries only the fill directive while content stays in the user message. The post-process pass and the write-adjacent paths (explicit specialist subagent, scene planner/drafter) were brought onto the same model: `expandedPromptInstruction` is now directive-only at every call site, and `CONTEXT_FILL_DIRECTIVE` is the single source of the fill guidance.
5. **Harness consistency (optional).** Route harness assembly through `assembleContext` for a single code path; no behavioral change expected. — **Done (goals already met).** `buildHarnessChatPrompt`/`buildHarnessEditPrompt` already emit a frozen system head (the harness prompt file) with the character piece appearing exactly once; parity tests lock in the frozen head and the single-character-piece property so neither defect can regress.

## Open Questions

- Exact "in play" heuristic (active + mentioned, or active + `last_seen` within N chapters) and the value of N.
- Whether to keep a `document` vs. `rag` distinction or merge them, given both are volatile tails.
- How the streamed `thinking_chunk` previews should be derived from the piece model without re-serializing the whole prompt.