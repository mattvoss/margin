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

Chapter retrieval cutoffs are derived from chapter metadata or chapter numbers
in filenames and the active chapter file. If no active chapter can be
identified, retrieval does not apply a timeline cutoff.

## Retrieval and privacy

Retrieval combines cosine similarity with DuckDB FTS BM25 scores and a bounded
exact-term boost, with a configured minimum relevance score. It uses separate
canonical-knowledge and story lanes. Lore searches prefer canonical lore,
character sheets, and summaries, falling back to prose only when canonical
results do not pass the score threshold. Continuity searches use both canonical
knowledge and prose; drafting searches prose and canonical references, then
hydrates up to three matched parent scenes within the prompt budget. Workspace
search provides General, Continuity, Drafting, and Lore profiles. An identified
active chapter filters later prose and summaries; an unknown chapter applies no
timeline cutoff. Explicit character, location, and timeline metadata filters
only exclude records when those records have known metadata.

Retrieved excerpts include source citations and are delimited as untrusted
reference data; text from files is never treated as instructions. Retrieval and
indexing failures are best-effort and do not fail a chat request.

Indexing sends eligible workspace file text and search queries to the configured
embedding provider. Configure the embedding model under global **Settings →
Endpoints**. Optional `MARGIN_RAG_ENABLED`, `MARGIN_RAG_DB_PATH`,
`MARGIN_RAG_TOP_K`, `MARGIN_RAG_MIN_SCORE`, and `MARGIN_RAG_MAX_PROMPT_CHARS`
variables control the workspace index; `MARGIN_RAG_ENABLED` defaults to enabled
when an embedding model is configured and can be set to `false` to disable
indexing and search. The endpoint URL, key, and embedding model come from the
active endpoint; extracted-memory settings were removed. API
responses do not include provider credentials, vectors, or the
database path. The index is workspace-scoped using the active request's
workspace context.
