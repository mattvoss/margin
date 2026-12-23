# Workspace Index

Workspace indexing is optional and disabled until memory is enabled on the
server and an embedding model is configured for the active endpoint. Open
**Workspace Settings** from the gear button beside the workspace switcher to
search indexed material, inspect document types, and sync the active workspace.

The workspace's Markdown/text files are the source of truth. DuckDB stores a
disposable search index of documents and chunks; it can be rebuilt from files.
The former extracted/user-managed memory store and archive controls are no
longer used by chat retrieval.

## Discovery and document types

Sync recursively scans eligible `.md`, `.markdown`, `.txt`, and `.text` files
under the active workspace. Hidden paths, `outputs/`, `node_modules/`, and
`.git/` are excluded. Files are tagged as `chapter`, `character`, `world`, or
the fallback `document`, based on path conventions and optional `type` or
`doc_type` frontmatter. Recommended folders such as `chapters/`, `characters/`,
and `world/` help classification but are not required.

Chapter frontmatter may include `chapter_num`, `title`, and `pov` (or
`pov_character`). Chapter files are split at `***`, `---`, and `* * *` scene
breaks. Long scenes and long heading sections are chunked with bounded overlap.
Character/world/document files are split at Markdown headings.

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

Chat uses hybrid vector and lexical relevance with separate character/world and
chapter result lanes. Retrieved excerpts include source citations and are
delimited as untrusted reference data; text from files is never treated as
instructions. Retrieval and indexing failures are best-effort and do not fail a
chat request.

Indexing sends eligible workspace file text and search queries to the configured
embedding provider. Configure the embedding model under global **Settings →
Endpoints**. API responses do not include provider credentials, vectors, or the
database path. The index is workspace-scoped using the active request's
workspace context.
