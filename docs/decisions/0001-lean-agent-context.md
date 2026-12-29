# ADR-001: Lean agent context via core state and on-demand retrieval

## Status

Proposed.

## Date

2026-12-28

## Context

Every AI Assist request (chat, edit, write, and scene-planner modes) currently ships a large, mostly-static context block. The chat-mode assembly in `src/server/assist-stream.server.ts` (`performChat`) is representative: the prompt is built from a system prompt, chat history, `@`-referenced/pinned files, a document anchor window, a character message, and a RAG recall, and several of those pieces are folded into an "expanded instruction" that is then appended again.

Two structural inefficiencies drive this decision:

1. **The whole tracked cast is injected every request.** `formatCharacterPrompt` (`src/lib/characters.ts`) serializes *every* tracked character (up to `MAX_TRACKED_CHARACTERS = 40`) as JSON on every turn, regardless of whether the character is relevant. It is also sent twice: once as its own `user` message and again inside the expanded-instruction context block (the RAG recall is duplicated the same way).
2. **Chat history is kept by recency only.** `buildChatHistoryMessages` (`src/server/assist.server.ts`) keeps the last `history_turns` (default 5) turns with no regard for topical relevance to the current request, so off-topic turns displace budget.

Meanwhile, the information we actually want in context is unevenly represented today:

| Requirement | Status today |
|---|---|
| Relevant chat history | Last N turns by recency only |
| Character clothing / appearance | Tracked (static); injected for the whole cast |
| Character **physical state** (injured, tired, disheveled, armed…) | Not tracked |
| Character **relationships** | Not tracked |
| Character **motivations** | Only the free-text `summary` field |
| Immediate story state | Tracked as `current_state.location` + `current_state.description` |

The workspace already owns the machinery to do better without shipping everything every time:

- A character state file `characters/ACTIVE_CHARACTERS.json` (`CHARACTER_STATE_PATH`), maintained by the `character-tracker` and `current-state-reviewer` prompts, including `first_seen` / `last_seen`.
- An embedding-backed RAG index (`src/server/rag-index.server.ts`, `rag-config.server.ts`) with three retrieval profiles: `continuity` (default), `drafting`, `lore`.
- A temporal evidence agent (`src/server/rag-search-agent.server.ts`, `temporal-search.server.ts`) with modes `current_state | at_chapter | historical | general`, exposed to agents as `search_workspace_memory` / `search_workspace` / `read_workspace_file`. Its `STATE_QUERY_PATTERN` already recognizes current-state probes such as "what is X wearing" / "where is X now".

The goal is to make context as lean as possible while still reliably providing relevant chat history, character attributes (including physical state and clothing), character relationships, motivations, and immediate story state — reusing tracked state where it exists and surfacing the rest through temporal search and RAG.

## Decision

Adopt a **small always-on core + on-demand retrieval** model across all four modes, with a **hybrid** sourcing strategy for character facts:

1. **Always-on core (every request, every mode).** Ship only:
   - Immediate story state: `current_state.location` + `current_state.description`.
   - An **active-cast roster** of names + aliases only (no full JSON), so the model knows who exists without paying for every field.
   - The immediate document window already in use.
   Drop the current behavior of injecting the full cast JSON on every turn, and remove the duplicate injection (character message and RAG recall must each appear exactly once, in a stable position for prefix-cache friendliness).

2. **Relevance-ranked chat history.** Keep the last `history_turns` turns as a *candidate pool*, embed each surviving turn against the same RAG embedder already required for workspace search, score cosine similarity to the current request, and keep the top-k turns above a threshold, re-ordered oldest-first to preserve prefix-cache stability. When embeddings/RAG are unavailable, fall back to the current recency window unchanged.

3. **Filter character attributes to "in play."** When full character detail is needed, inject only characters that are in play — defined as `active` **and** (named in the request/selected text/cursor paragraph **or** `last_seen` within a recent chapter window). This replaces "all 40" with the working cast of the current scene.

4. **Hybrid sourcing for the three missing fact classes:**
   - **Relationships — track (authoritative).** Add a minimal `relationships` structure to `TrackedCharacter`, extend the `character-tracker.md` prompt and the merge logic in `characters.server.ts`, and inject these (for in-play characters) as part of the lean character message. Relationships are stable, high-leverage continuity facts that retrieval alone gets wrong, so they warrant an authoritative field.
   - **Motivations — retrieve.** Do **not** add schema. Surface motivations from character profile files (`characters/*.md`) and the manuscript through the temporal/RAG tools (profile `lore`/`continuity`). Optionally seed profile markdown with a short "Motivations" section to improve retrieval quality — data, not schema.
   - **Physical state — retrieve.** Do **not** add always-present schema. Surface current physical state via a `current_state` temporal search; the existing `STATE_QUERY_PATTERN` already routes "wearing / carrying / where is X now" queries to the current chapter. Specialists and the chat agent call the workspace-evidence tool when a physical-state fact is continuity-critical.

5. **Apply per mode, reusing existing seams:**
   - **Chat:** relevance-ranked history; core state + in-play roster; the RAG recall that already runs on the request supplies motivations/relationships/physical state.
   - **Edit (planner + writer):** planner keeps manifests + `RECENT_EDITS` and gains the core state + in-play roster; the stateless writer keeps its three-paragraph window with a *filtered* character message; the bubble-menu Rewrite path (which already skips the planner) also skips broad character injection.
   - **Write pipeline:** give each enabled stage the core state + in-play roster instead of the full cast, and let specialists retrieve detail via RAG; avoid shipping the full cast to all nine stages.
   - **Scene planner:** switch from full-cast JSON to core state + in-play roster and lean on its existing `search_workspace_memory` / `read_workspace_file` tools.

## Alternatives Considered

### A. Keep full cast + full history always (status quo)
- Pros: simplest; no retrieval dependency; nothing can be "missing."
- Cons: prompt bloat and cost on every turn; dilutes smaller-model output with irrelevant characters; duplicates the character message and RAG recall. Rejected as the source of the problem.

### B. Fully retrieve everything, no always-on character state
- Pros: leanest possible always-on payload.
- Cons: every fact costs a tool round-trip with real failure modes (RAG disabled, embedder unavailable, no tool call); the model loses a stable roster and immediate story state when it needs them most. Rejected: a stable core beats a pure-retrieval design for reliability.

### C. Track everything in structured schema (relationships, motivations, physical state, emotions, …)
- Pros: authoritative, instantly available, no retrieval needed.
- Cons: tracker prompt drift, staleness, UI and merge complexity, and a growing JSON file on every write. Rejected in favor of the hybrid: track only relationships, retrieve the rest.

### D. Core state + in-play roster always-on; relevance-ranked history; hybrid track/retrieve (chosen)
Balances reliability (a stable core), leanness (filtered roster, ranked history), and effort (reuse existing RAG/temporal/tracker machinery).

## Consequences

- **Benefits:** materially smaller prompts and lower cost/latency per turn; better behavior on smaller local models that are sensitive to irrelevant context; reuses the existing RAG index, temporal agent, and character tracker rather than building new subsystems; history stays oldest-first for prefix-cache reuse.
- **Risks / required work:**
  - Relevance ranking depends on an embedder; must degrade gracefully to the recency window when RAG is off (already the code path that returns `history_turns` unchanged).
  - The `relationships` field touches four surfaces: `TrackedCharacter` schema (`src/lib/characters.ts`), the `character-tracker.md` prompt, merge/update logic (`src/server/characters.server.ts`), and the character dialog/store. Each needs a test.
  - "In play" needs a precise, tested heuristic (active + mentioned or recently seen) so a needed character is never dropped.
  - Retrieval failure must never silently drop continuity-critical facts: tracked relationships and immediate story state remain authoritative and always present.
- **Follow-ups (not in this ADR):** user-facing settings for history relevance threshold / top-k; the `relationships` schema shape and UI; whether to seed profile markdown with a "Motivations" section; metrics on prompt-size reduction.

## Open Questions

- Exact `relationships` schema shape (e.g. `{ name, nature, status }[]` vs. a compact map) and how the tracker prompt phrases it.
- The recency window (in chapters) that qualifies a character as "in play."
- Whether physical-state retrieval should also seed a tiny tracked hint when the writer explicitly states one (still retrieved, but pinned).