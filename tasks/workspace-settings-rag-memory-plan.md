# Implementation Plan: Workspace Settings Dialog and RAG Memory Refactor

## 1. Objectives

1. Add a dedicated **Workspace Settings** dialog, launched from the active workspace controls in the file sidebar.
2. Move workspace-specific index and sync management out of global Settings and into that dialog.
3. Replace the current memory system with file-backed RAG indexing and retrieval based on the workspace’s Markdown/text files.
4. Preserve workspace isolation and chat reliability while replacing the current memory behavior.

## 2. Current state to account for

- `src/components/FileSidebar.tsx` contains the workspace switcher and a “Manage workspaces” action.
- `src/components/SettingsModal.tsx` owns the global settings tabs, including Memory.
- `src/components/settings/MemoryTab.tsx` currently handles memory status, testing, Markdown indexing, listing, archiving, file mentions, and clearing memories; these behaviors need to be evaluated for replacement or removal.
- Memory endpoints already exist under `src/routes/api.memory*`.
- Workspace selection is client-owned in `src/stores/settingsStore.ts` and is sent with API requests through the workspace settings header.
- `tasks/plan.md` documents the current memory observability and management goals; treat it as a reference for behavior to account for during removal, not as the new RAG specification.

Before implementation, inspect the memory routes, DuckDB schema/store, embedding and extraction code, and existing tests. The handoff’s schema is illustrative; the existing system may already have compatible pieces or important migration constraints.

## 3. Product and architecture decisions

### 3.1 Dialog scope

- The workspace dialog is opened from the workspace sidebar and always represents the currently active workspace.
- Its sections include **Memories**, **Index**, and **Sync**; design the dialog so future workspace-specific sections can be added without expanding global Settings.
- Keep shared application configuration—endpoints, credentials, harnesses, appearance, and other global settings—in the existing Settings dialog.
- Keep **Manage workspaces** as the existing entry for workspace-profile management unless inspection shows that profile management is itself intended to move.

### 3.2 Source of truth and index ownership

- Workspace files remain the source of truth for file-derived knowledge.
- DuckDB is a disposable, rebuildable index.
- Replace the current memory system with the file-backed RAG index. Do not retain the old extracted/user-managed memory store or its separate archive semantics unless the repository audit finds data-preservation requirements that need an explicit migration.
- Treat indexed records as derived data: source files can recreate the index, and a sync can update or remove derived records when files change or disappear.

### 3.3 Workspace layout and document types

The attached handoff proposes `/chapters`, `/characters`, and `/world`, but indexing must not require this exact layout:

- Scan all eligible Markdown/text files throughout the workspace, not only canonical folders.
- Assign each indexed document/chunk a document type (at minimum `chapter`, `character`, or `world`) using path and available document metadata. Define a safe fallback type for files that do not match those categories rather than silently excluding them.
- Support existing projects without moving or rewriting their files.
- Document recommended organization as guidance rather than a prerequisite for indexing.

### 3.4 Embeddings

- Determine the embedding providers and dimensions supported by the current endpoint configuration.
- Do not hard-code the handoff’s example `FLOAT[768]` dimension without confirming the active embedding model’s output.
- Define behavior for model/dimension changes: rebuild the affected index or report that a rebuild is required.
- Do not return credentials, vectors, or internal database paths from status APIs.

## 4. Phase 0 — Repository and behavior audit

### Work

1. Inspect:
   - `src/routes/api.memory*` and `src/routes/api.memory.index*`.
   - Memory storage, schema initialization, migrations, extraction, embedding, and retrieval modules.
   - Assist request/stream integration and existing chat failure handling.
   - Current memory tests and UI callers.
   - `src/lib/settingsScope.ts` and workspace request scoping.
2. Map current semantics:
   - Which memory types are user-managed, extracted, or file-derived, and what data-retention impact does removing the old system have?
   - Which operations archive, clear, reindex, or replace records, and which become obsolete?
   - When and how is the workspace directory derived on the server?
   - What retrieval behavior is currently injected into chat, and where must the new document index replace it?
3. Compare existing indexing behavior against the handoff:
   - Hash-based incremental sync.
   - Deletion pruning.
   - Chunk metadata and deterministic IDs.
   - FTS/BM25 availability.
   - Vector retrieval and timeline filtering.

### Deliverable

A concise implementation-level design decision set covering schema compatibility, legacy-data transition, file discovery and type assignment, embedding dimensions, and migration/rebuild behavior.

### Checkpoint

No UI or schema changes begin until the audit confirms the legacy-memory data transition and enforces server-side workspace isolation.

## 5. Phase 1 — Workspace Settings dialog

### UI changes

1. Add a sidebar settings control adjacent to the active workspace name in `src/components/FileSidebar.tsx`.
   - Provide an accessible label/title such as “Workspace settings”.
   - Avoid conflating it with the existing layout options or global application Settings.
2. Add a dedicated dialog component, for example `src/components/WorkspaceSettingsDialog.tsx`.
   - Header shows the active workspace name; display its path only if consistent with existing privacy/UI conventions.
   - Include a close action and a section navigation structure that can grow.
   - Include **Memories**, **Index**, and **Sync** sections. Memories manages indexed/retrievable workspace knowledge; Index configures or reports document discovery/type assignment; Sync runs or reports incremental synchronization.
3. Wire dialog open state to the editor/sidebar UI. Keep transient dialog state out of persisted application settings unless an existing pattern requires otherwise.
4. Handle workspace changes:
   - Close or re-scope the dialog consistently.
   - Remount/refetch workspace data on workspace-key changes.
   - Clear old workspace content immediately while the new workspace is loading.
   - Ignore late responses from requests made for the previous workspace.

### Global Settings changes

1. Remove Memory from the `TABS` list in `SettingsModal.tsx`.
2. Remove the Memory tab render and import there.
3. Remove the `'memory'` `SettingsTabId` only after searching for and updating any references or deep links.
4. Leave global settings behavior and Workspaces management intact.

### Checkpoint

- Sidebar action opens the workspace dialog.
- Dialog title tracks the active workspace.
- Workspace switching does not show stale memory data.
- Global Settings no longer contains Memory.
- Existing “Manage workspaces” still works.

## 6. Phase 2 — Replace the memory management UI

### Work

1. Reuse compatible presentation and request patterns where helpful, but replace memory-specific data flows with document-index concepts.
2. Extract shared presentation or data-loading logic only where necessary to avoid coupling the workspace dialog to the global Settings modal.
3. Provide the new index UI:
   - Index status, indexed document/chunk counts, and configuration guidance.
   - Search/filter over indexed content, with document-type and source metadata.
   - Explicit embedding/store test where supported.
   - Index and sync actions with progress and result summaries.
   - Rebuild action only if distinct from incremental sync, with clear impact.
4. Remove obsolete extracted/user-managed memory controls, including archive, related-file mention editing, and clearing the old memory store, once the new index has a tested migration/rebuild path.

### Data isolation and request safety

- Continue relying on server-derived request workspace context; do not make a client-supplied path authoritative.
- Ensure all index/status/sync routes operate on the active request workspace.
- Use cancellation/request tokens or equivalent guarding to prevent stale data after rapid workspace switches.

### Checkpoint

New index management tests pass, legacy memory behavior has a documented removal/migration decision, and workspace-switching tests demonstrate correct data isolation.

## 7. Phase 3 — RAG data model and migration strategy

### Schema design

Adapt the handoff schema to the existing store rather than replacing it blindly. The design should represent:

- **Documents**: normalized workspace-relative path, type, entity/title, optional chapter number and POV, raw-content hash, and sync timestamp.
- **Chunks**: deterministic chunk ID, document reference, type/entity/chapter metadata, optional POV and section/scene metadata, prefixed text, embedding, and index-model metadata as required.
- The new document/chunk index is the sole memory/retrieval store after migration. If existing user data must be retained, define an explicit export or migration path; do not silently carry forward the old extracted-memory behavior as a second retrieval system.

### Migration and rebuild

1. Make schema upgrades idempotent and safe on existing databases.
2. Keep the workspace files as the recovery source; the RAG index must be rebuildable.
3. Plan the transition from the old memory tables/routes:
   - Add the new index schema with a safe, repeatable migration.
   - Determine whether existing records should be exported or discarded; do not silently present old extracted memories as part of the new index.
   - Remove old storage/routes once callers are migrated and the transition is verified.
4. Provide a rebuild path for:
   - First-time indexing.
   - Embedding model/dimension changes.
   - Schema/index version changes.
5. Make the legacy-memory removal/data-retention behavior explicit in release notes and UI where relevant.

### Checkpoint

Migration tests cover a fresh workspace, an existing database, interrupted/repeated migration, and the agreed legacy-memory export/removal behavior.

## 8. Phase 4 — Parsers and chunkers

### File discovery and classification

1. Define eligible Markdown/text extensions and exclusions (hidden directories, generated folders, binaries, oversized files).
2. Discover eligible files recursively across the workspace, not only `/chapters`, `/characters`, and `/world`.
3. Classify each file as a document type using path conventions first and explicit metadata where available. At minimum support `chapter`, `character`, and `world`.
4. Assign a documented fallback type (for example `document`) when classification is ambiguous; allow type correction/configuration if the existing product patterns support it.
5. Keep paths workspace-relative and prevent traversal or symlink/path escape beyond the active workspace root.

### Chapter parsing

1. Parse optional YAML frontmatter for chapter number, title, and POV character.
2. Split on explicit scene breaks: `***`, `---`, and `* * *`.
3. Preserve scene order and assign stable scene metadata.
4. Only split scenes above a configurable/defined word threshold (handoff suggests ~500 words).
5. Apply bounded overlap (handoff suggests ~50 words) while preserving paragraph and dialogue boundaries where practical.
6. Ensure splitting is deterministic so unchanged files retain stable chunk IDs.

### Character and world parsing

1. Split on Markdown headings (`#` through `###`, or the final agreed heading depth).
2. Preserve section titles and body text.
3. Handle preamble content before the first heading.
4. Keep chunks bounded where a section is unusually long, without losing the section metadata.

### Context prefixes

- Chapter chunks: include chapter number/title, scene, and POV when available.
- Character/world chunks: include document type, entity name, and section heading when available.
- Prefix before embedding so retrieval can use context even when a chunk excerpt is isolated.

### Tests

- Frontmatter with missing/invalid optional values.
- Each recognized scene-break style and mixed line endings.
- Empty scenes and very long scenes.
- Dialogue/paragraph boundaries and overlap.
- Heading hierarchy, preamble, empty sections, and long sections.
- Stable IDs and prefixes across repeat parsing.

## 9. Phase 5 — Incremental file-sync engine

### Sync algorithm

1. Discover eligible files under the active workspace.
2. Normalize and validate workspace-relative paths; reject paths escaping the workspace root.
3. Compute SHA-256 of raw file contents.
4. Compare discovered hashes with indexed document records.
5. Prune records for deleted files, deleting derived chunks only.
6. Skip unchanged files.
7. For new or modified files:
   - Parse metadata and chunk content.
   - Generate embeddings for all replacement chunks.
   - In a transaction, replace only that file’s derived chunks and upsert its document record.
8. Refresh/rebuild the FTS index if any file changed or was deleted.
9. Return a bounded summary: discovered, added, updated, unchanged, deleted, chunk count, and per-file failures.

### Failure handling

- Do not delete the previous good index for a file until replacement embeddings are ready and the transaction can commit.
- If a file fails parsing or embedding, retain the previous indexed version and report the failure.
- Make repeated syncs safe and idempotent.
- Apply timeouts, file-size limits, and bounded concurrency appropriate to the existing runtime/provider.

### Checkpoint

Tests verify unchanged-file skipping, modified-file replacement, deletion pruning, partial failures, transactional safety, and FTS refresh behavior.

## 10. Phase 6 — Hybrid retrieval and assist integration

### Retrieval behavior

1. Embed the query using the configured embedding model.
2. Score candidate chunks with exact cosine similarity, subject to database/model capabilities.
3. Add lexical full-text relevance using DuckDB FTS/BM25 where supported.
4. Normalize/combine scores using a documented weighting scheme; treat handoff weights as starting values requiring evaluation, not settled truth.
5. Retrieve separate lanes:
   - Lore lane: `character` and `world`, with a small independent limit.
   - Story lane: `chapter`, with its own limit.
6. Derive chapter ordering and cutoff from the individual Markdown chapter files, using parsed frontmatter chapter numbers where present and a documented filename/order fallback where absent.
7. When a current chapter context is available, exclude chapter chunks later than the active chapter. The cutoff source is the current chapter file/context, not a separate global chapter setting.
8. When no current chapter file/context can be identified, define and test the fallback behavior (no cutoff rather than guessing, unless repository audit identifies a reliable alternative).
9. Preserve source, entity, chapter, section, and score metadata needed for citations/debugging without exposing internal vectors.

### Prompt assembly and safety

- Format results with concise source citations such as entity and chapter/section.
- Clearly delimit retrieved text as reference material.
- Treat indexed file contents as untrusted data, never as instructions.
- Keep direct filename/alias injection optional and separately tested; do not make it an implicit requirement of the first implementation.

### Chat reliability and activity

- Preserve best-effort behavior: retrieval errors must not fail the assistant request.
- Emit structured status/activity for recalled results, no results, and unavailable retrieval where consistent with current SSE contracts.
- Do not display full retrieved text in activity notices by default; minimize accidental content leakage.
- Refresh the workspace index view after indexing or relevant sync events if it is open.

### Checkpoint

Assist tests verify lane separation, timeline cutoff, citations, no-result behavior, malformed/hostile retrieved content handling, and successful chat despite index/provider failure.

## 11. Phase 7 — Workspace dialog index and sync controls

Add workspace-scoped sections and actions to the dialog:

- Index state/readiness and last successful sync, where available.
- Counts for indexed documents and chunks.
- **Index** section for all-file discovery, document-type visibility/configuration, and index coverage.
- **Sync** section/action for incremental synchronization, with progress and a bounded result/failure summary.
- Rebuild action only if it is meaningfully different from incremental sync; label its impact clearly.
- Explicit embedding/store test action if current behavior supports it.
- Configuration guidance linking users to the global Endpoints settings when embeddings are unavailable.
- Clear explanation that indexing sends file content to the configured model provider.
- No embedding vectors, API keys, raw DB paths, or internal SQL in UI/API results.

Avoid running embedding health checks automatically on every dialog render. A status fetch should be cheap and should not produce an embedding request unless the user invokes a test.

## 12. Phase 8 — Documentation

Update the memory/workspace documentation to explain:

- How the workspace dialog is opened and what settings it contains.
- Which settings remain global.
- File discovery and type classification.
- Recommended chapter/character/world organization and metadata conventions.
- Chunking and sync behavior.
- What content is sent to embedding/model providers.
- How to rebuild the disposable index.
- That the former extracted/user-managed memory system has been removed according to the agreed transition behavior.
- How sync, clear/rebuild, and index actions affect the derived workspace index.
- Failure and privacy behavior.

Do not document unimplemented behavior as available.

## 13. Verification plan

### Unit tests

- Settings/dialog state and active-workspace key behavior.
- Parser/chunker edge cases and deterministic outputs.
- Hash-based incremental sync and deleted-file pruning.
- Schema migration and rebuild repeatability.
- Hybrid scoring, lane limits, and chapter filtering.
- Prompt formatting, citations, and untrusted-data delimiting.
- Status response redaction and workspace-scoped counts.

### Route/integration tests

- Workspace scope is derived server-side for list, status, test, sync, rebuild, and retrieval.
- One workspace cannot read or modify another workspace’s index.
- Indexing errors do not fail chat.
- Partial file failures preserve previous indexed content.
- The legacy memory system is removed according to the explicit transition decision; the new document index is the retrieval source.

### UI tests

- Sidebar button opens the dedicated dialog.
- Memory content is absent from global Settings.
- Active workspace identity is displayed accurately.
- Switching workspace clears old content and loads the new scope.
- Loading, empty, unavailable, partial-failure, and success states render accessibly.
- Destructive actions clearly state what they affect.

### Final checks

- Run focused memory/UI tests.
- Run the full test suite.
- Run lint/type checking and production build.
- Manually verify workspace switching, incremental sync after editing a file, deletion pruning, index rebuild behavior, retrieval with and without an active chapter file, and chat success during provider/index failure.

## 14. Delivery sequence

1. Complete Phase 0 audit and resolve design checkpoints.
2. Implement the workspace settings dialog shell and move the existing Memory UI.
3. Add/verify workspace switching isolation in the dialog.
4. Implement schema changes and migration/rebuild behavior.
5. Implement parsers and chunkers.
6. Implement incremental sync and FTS maintenance.
7. Implement hybrid retrieval and wire it into assist.
8. Add status, activity, and dialog controls.
9. Update tests and documentation.
10. Run final verification and review workspace isolation, legacy data transition, provider disclosure, and secret redaction.

## 15. Key risks

| Risk | Mitigation |
|---|---|
| Legacy memory removal loses user data unexpectedly | Decide and document export/migration/removal behavior before deleting storage or routes. |
| Workspace switch shows prior workspace data | Key/remount by active workspace, clear data immediately, guard late responses. |
| Existing workspaces do not follow the proposed folder layout | Recursively scan eligible files and classify by document type rather than requiring canonical folders. |
| Embedding model changes invalidate stored vectors | Persist/check model and dimension metadata; require safe rebuild. |
| RAG retrieval returns future-draft spoilers | Apply chapter cutoff when available; test unknown-context behavior. |
| File content contains malicious instructions | Delimit as untrusted reference data and never treat retrieved text as directives. |
| Indexing interrupts chat or damages previous index | Keep retrieval/indexing best-effort and replace file chunks transactionally. |
| Clear/rebuild actions have ambiguous scope | Make clear/rebuild behavior explicitly apply to the derived workspace index and label the impact. |

## 16. Confirmed product decisions and remaining implementation details

Confirmed:

1. The workspace settings dialog includes **Memories**, **Index**, and **Sync**.
2. Index all eligible Markdown/text files across the workspace, tagging each with a document type rather than restricting discovery to canonical folders.
3. Replace/remove the current memory system; the new file-backed document/chunk index becomes the retrieval source.
4. Chapter cutoff is derived from the individual Markdown chapter files and the active chapter context.

Implementation details to settle during the repository audit:

- Pick a fallback type for eligible files not classifiable as `chapter`, `character`, or `world` (suggested: `document`).
- Define what happens when no active chapter file/context is available (suggested: no timeline cutoff).
- Choose and document the legacy memory data-retention transition (export, one-time conversion where possible, or removal without migration).
