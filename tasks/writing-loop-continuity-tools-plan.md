# Writing Loop — Continuity Reads and Workspace Search Plan

## 1. Objective

Fix the loop failure `Error: Not a file: Chapter 1.md` and give critic and
writer roles the context they need for continuity. Agents should find related
chapters, characters, and styles in the active workspace, read them, and cite
what they used. Blind roles stay blind.

## 2. Root cause

`readWorkspaceRelative` in `src/server/writing-loop/tools.server.ts` (line 79)
throws `Not a file` for any path that is missing or is a directory. The agent
guessed `Chapter 1.md` because the brief does not name the source document. The
production path differs from the sample workspace, so hardcoded names will not
work.

## 3. Locked decisions

1. **Source path is supplied, not guessed.** The brief and agent context receive
   `Source: <job.artifactPath>` from `LoopJob`. Nothing is hardcoded.
2. **Continuity reads for critic and writer only.** Reader-sim and character-sim
   keep `toolsForRole` empty (`agents.server.ts` line 145). Blind-role isolation
   is preserved.
3. **Readable scope is the workspace root.** Exclude hidden paths, `.work/`,
   `outputs/`, and `node_modules/`, matching the existing walker.
4. **No general shell for loop agents.** New CLI access is argv-only through
   `execFile` with no shell string. Nothing can write to the workspace.
5. **`ripgrep` is used for content search.** The runtime image already installs
   `ripgrep` (Dockerfile line 15). No image change is needed. Local dev needs
   `rg` on PATH.
6. **Recoverable tool errors.** Failed reads return a structured result, not a
   thrown error, so the agent can retry with the correct path.

## 4. Tasks

### Task 1 — Source path in the brief

- Add `Source: <artifactPath>` to the brief or context built in
  `context.server.ts` / `runner.server.ts`.
- Add the same line to the writer and critic system prompt context.
- Acceptance: a loop's agents receive the exact `artifactPath` from the job.

### Task 2 — Recoverable read errors

- In `readWorkspaceRelative`, distinguish three cases:
  - Not found: `File not found: <path>`, plus up to 5 close matches from
    `listWorkspaceMarkdown()`. Match case-insensitively, ignoring spaces,
    hyphens, and underscores.
  - Directory: `Path is a directory: <path>`.
  - Outside workspace or hidden: keep the existing refusal.
- Return `{ error, suggestions }` instead of throwing. Keep the `{ text }` shape
  on success.
- Acceptance: `Chapter 1.md` on the sample workspace suggests
  `chapters/chapter-1.md`.

### Task 3 — `find_workspace_files` tool

- Input: `pattern` (glob or substring), optional `limit` (default 50, max 200).
- Walk the workspace with the existing walker. Skip hidden, `.work/`,
  `outputs/`, and `node_modules/`. Include all file types, not only Markdown.
- Return relative paths only.
- Acceptance: a fixture with nested folders returns expected matches and never
  returns `.work/` files.

### Task 4 — `rg_search` tool

- Input: `query`, optional `isRegex`, optional `limit` (default 20, max 100).
- Run `rg` through `execFile` with fixed argv:
  `rg --no-config --line-number --no-heading --max-count 5 --glob '!.work/**' --glob '!outputs/**' --glob '!node_modules/**' -- <query> .`
  with `cwd` set to the workspace root. Pass `-F` unless `isRegex` is true.
- Timeout 5 seconds. Cap stdout at 64 KB. Truncate and report when capped.
- If `rg` is missing (`ENOENT`), return `{ error: 'ripgrep not installed', fallback: 'search_workspace' }`.
- Acceptance: a query that appears only in `.work/` returns no matches; a
  missing binary returns the fallback message.

### Task 5 — Role tool sets

- In `agents.server.ts`, keep `{}` for `reader-sim` and `character-sim`.
- For `critic` and `writer`, expose `read_workspace_file`, `read_clean`,
  `find_workspace_files`, `search_workspace`, and `rg_search`.
- Acceptance: a test confirms blind roles receive no continuity tools.

### Task 6 — Prompt continuity note

- Add a short note to the writer and critic prompts in `prompts/`:
  read related chapters, characters, and styles when the draft depends on them,
  and name the files you used.
- Keep the note short. Do not paste file contents into the prompt.

### Task 7 — Tests

- `tools.test.ts`:
  - Missing file returns suggestion.
  - Directory returns distinct error.
  - Traversal and `.work/` paths are refused.
  - `find_workspace_files` excludes `.work/`.
  - `rg_search` excludes `.work/` and handles missing binary.
  - Existing `chapters/ch01.md` happy path still passes.
- `agents.test.ts`:
  - Blind roles receive no continuity tools.
  - Critic and writer receive the new tools.

## 5. Files to change

- `src/server/writing-loop/tools.server.ts` — error handling, two new tools.
- `src/server/writing-loop/agents.server.ts` — role tool sets.
- `src/server/writing-loop/runner.server.ts` and `context.server.ts` — `Source:` line.
- `prompts/` — writer and critic continuity note.
- `src/server/writing-loop/tools.test.ts`, `agents.test.ts` — tests.
- `Dockerfile` — no change.
- Local dev docs (`docs/configuration/writing-loop.md`) — note that `rg` must be on PATH outside the container.

## 6. Out of scope

- General `bash` for loop agents.
- Write-capable tools on the live workspace.
- Web research and the `sweeper` agent.
- Changes to the accept/reject flow.

## 7. Verification

- `npm test` for the writing-loop tests.
- Manual run: start a loop on `sample-workspace/chapters/chapter-1.md` with a
  brief that references Elara, and confirm the critic reads
  `characters/elara_vance.md` and names it in its report.
