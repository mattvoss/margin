# Workspace Index

Workspace indexing is available when an embedding model is configured for the
active endpoint. Set `MARGIN_RAG_ENABLED=false` to disable it. Open
**Workspace Settings** from the gear button beside the workspace switcher to
search indexed material, inspect document types, and sync the active workspace.

The workspace's Markdown/text files are the source of truth. DuckDB stores a
disposable search index of documents and chunks; it can be rebuilt from files.
The former extracted/user-managed memory routes and automatic extraction have
been removed. Existing legacy memory database files are left untouched on disk,
but are no longer opened or searched; legacy data is not automatically migrated
into the file-derived RAG index.

Each workspace has its own derived RAG index. After upgrading to a version
with workspace-isolated indexes, run **Sync workspace** for each workspace to
build its index; previous shared-index data is not reused because its chunks
cannot be safely attributed to a workspace.

## Discovery and document types

Sync recursively scans eligible `.md`, `.markdown`, `.txt`, and `.text` files
under the active workspace. Hidden paths, `outputs/`, `node_modules/`, and
`.git/` are excluded. Files are tagged as `chapter`, `character`, `world`, or
the fallback `document`, based on path conventions and optional `type` or
`doc_type` frontmatter. Recommended folders such as `chapters/`, `characters/`,
and `world/` help classification but are not required.

Chapter frontmatter may include `chapter_num`, `title`, and `pov` (or
`pov_character`, plus optional `characters_present`, `location`, and
`timeline_marker`. Character lists may be written as comma-separated text or a
simple YAML list. Metadata is never inferred when it is absent. Chapter files
are split at `***`, `---`, and `* * *` scene breaks. Searchable prose beats are
split at paragraph and sentence boundaries to a deterministic 220-word target,
with up to 15 words of overlap when a paragraph must be split internally;
complete parent scenes are retained separately for drafting context. Long
heading sections in character, world, and document files use the same bounded
chunker.

Use `type: scene_summary` or `doc_type: scene_summary` for source-authored
summaries; paths containing `summary` or `synopsis` are also recognized. World
files provide canonical lore chunks, and character files provide canonical
character-sheet chunks. Summaries are not generated automatically.

## Sync behavior

Sync hashes each source file, skips unchanged files, re-embeds changed files,
and prunes indexed entries for deleted files. New chunk data replaces the old
per-file index transactionally only after embeddings have been generated. A
failed file is reported and its previous index is retained. Use **Sync
workspace** in the Workspace Settings → Sync section to run it; this does not
edit source files.

Chapter proximity is a scoring signal for prose and scene summaries, not a
hard cutoff: earlier and future chapter matches remain discoverable when they
pass the minimum relevance threshold. Explicit historical wording suppresses
the earlier-chapter distance penalty. Future-relative results are flagged in
citations so callers can avoid unintended spoilers.

## Retrieval and privacy

Retrieval combines cosine similarity with DuckDB FTS BM25 scores and a bounded
exact-term boost, then adjusts scores for profile, chapter proximity, and
available character/location/timeline metadata. Every result above the
configured minimum relevance score is returned in score order. Search APIs and
the agent search tool return bounded, diversified pages with total-result and
next-offset metadata; agents use a separate prompt-character budget. Score
breakdowns include base, vector, keyword, exact-match, profile, context, and
proximity contributions. The Workspace Settings search provides a Load more
action. Agent searches default to eight results per page and can request more
when needed. Drafting hydrates only the top three parent scenes within its
prompt budget.

Retrieved excerpts include source citations and are delimited as untrusted
reference data; text from files is never treated as instructions. Retrieval and
indexing failures are best-effort and do not fail a chat request.

Workspace Settings → Memories sends the submitted search query, retrieval
profile, chapter metadata, validated questionnaire answers, and bounded matched
excerpts to the active chat endpoint. Whole chapter files and editor history are
not sent. Each focused query is embedded by the configured embedding endpoint.
If the chat endpoint cannot plan or call tools, a general search falls back to
one retrieval using the original query; retrieval failures are still reported
as errors. The dialog displays only retrieved, cited excerpts, never a generated
answer. Set `MARGIN_RAG_ENABLED=false` to disable RAG search and indexing.

### Temporal evidence searches

Questions about a changing state, such as “What is Matt currently wearing?”,
use the currently open chapter as the chronological anchor. When the open file
cannot be identified as a chapter, the search asks through the questionnaire
instead of assuming the latest indexed chapter is current. An explicit chapter
in the query, such as “in Chapter 12”, supersedes the open chapter; if that
chapter is absent from the index, no substitute chapter is searched and the
dialog reports the missing chapter.

Temporal retrieval scans only indexed chapter prose and scene summaries at or
before the anchor, using distinct indexed chapter numbers in descending order
and skipping nonexistent chapter gaps. Future chapters are excluded. Within each
chapter it uses the configured hybrid relevance threshold and embeddings, then
returns multiple excerpts ordered by chapter recency, scene, and relevance. Each
result retains its retrieval relevance score and citation; recency is reported
as temporal distance and anchor status rather than folded into the relevance
score. Retrieval is bounded to 12 distinct chapters, 8 excerpts per chapter, 24
excerpts per request, and 3 search-tool calls per planner invocation. Loading a
later page reuses the validated planned queries with the same temporal anchor
and aggregate excerpt cap instead of replanning.

When the anchor, subject, event, or interpretation is materially ambiguous, the
model asks all currently known questions in one questionnaire round and resumes
the same workspace search with validated answers. Follow-up rounds are allowed
when answers expose new ambiguity; each model/tool loop remains bounded. The UI
keeps the query, profile, and workspace context bound to the pending
clarification and discards stale or mismatched clarification IDs.

Indexing sends eligible workspace file text and generated search queries to the
configured embedding provider. Configure the embedding model under global
**Settings → Endpoints**. Optional `MARGIN_RAG_ENABLED`, `MARGIN_RAG_DB_PATH`,
`MARGIN_RAG_TOP_K`, `MARGIN_RAG_MIN_SCORE`, and `MARGIN_RAG_MAX_PROMPT_CHARS`
variables control the workspace index; `MARGIN_RAG_ENABLED` defaults to enabled
when an embedding model is configured and can be set to `false` to disable
indexing and search. The endpoint URL, key, and embedding model come from the
active endpoint; extracted-memory settings were removed. API
responses do not include provider credentials, vectors, or the
database path. The index is workspace-scoped using the active request's
workspace context.
