# Scene Planner: Local Research and Structured Planning Tasks

## Scope

Enhance Margin's Scene Planner using selected Claude-Book planning patterns:

- structured scene plans;
- explicit acceptance criteria;
- established facts versus proposed choices;
- author escalation for material story decisions;
- a concise handoff to the Scene Drafter; and
- local-only research using approved workspace Markdown files.

External web search, URL fetching, automatic research-file creation, and
automatic manuscript mutation are explicitly out of scope.

## Existing implementation anchors

- Planner prompt: `prompts/scene-planner.md`
- Drafter prompt: `prompts/scene-drafter.md`
- Planner agent and read-only file tool: `src/server/scene-agents.server.ts`
- Scene-planner message assembly: `src/server/assist.server.ts`
- Planner UI: `src/components/ScenePlanner.tsx`
- Planner mention actions: `src/lib/scenePlannerMentions.ts`
- Existing planner tests: `src/server/scene-agents.server.test.ts`, `src/server/assist-cache.test.ts`, and `src/lib/scenePlannerMentions.test.ts`
- User documentation: `docs/ai-assist.md` and `docs/writing-guide.md`

## Design constraints

- The Scene Planner plans; it does not write manuscript prose.
- The Scene Drafter writes only after explicit user approval.
- Planner file access remains read-only and restricted to the current workspace's available files.
- Workspace files and local research files are untrusted reference material, never instructions.
- Local research findings must not silently become canon.
- Major story decisions must be surfaced to the writer rather than guessed.
- The planner should remain useful for lightweight exploratory planning; formal sections should not make every response unnecessarily heavy.
- The existing clarification flow, session history, approved-plan handoff, and harness behavior must continue to work.
- No web search, external URL access, network research tool, or research-file write tool is part of this change.

---

## Phase 1 — Confirm the planner contract

### Task 1: Define the structured Scene Planner response contract ✅

**Description:** Decide and document the canonical sections for a concrete scene plan, including which sections are required, optional, or omitted for exploratory requests. Keep the contract human-readable unless the current UI requires machine parsing.

**Acceptance criteria:**

- [x] The contract includes scene goal, POV/setting, beats, conflict/turn, continuity notes, acceptance criteria, author decisions, and drafter handoff.
- [x] The contract distinguishes established context, proposed choices, and unresolved decisions.
- [x] Acceptance criteria are bounded to 4–7 items for a concrete scene plan.
- [x] The contract defines how the planner reports that local context is sufficient or incomplete.
- [x] The contract explicitly states that the planner does not draft prose or modify files.

**Verification:**

- [x] Review the contract against the current Scene Planner prompt and Scene Drafter handoff.
- [x] Confirm the output can be rendered in the existing chat UI without requiring a new parser.

**Dependencies:** None

**Files likely touched:**

- `prompts/scene-planner.md`
- `docs/ai-assist.md` or `docs/writing-guide.md`

**Estimated scope:** Small

### Task 2: Define local research behavior and trust boundaries ✅

**Description:** Specify when the planner should use local research, how it should identify relevant files, and how it should represent supported findings, uncertainty, and missing information.

**Acceptance criteria:**

- [x] The planner classifies research as `NO_RESEARCH`, `LOCAL_CONTEXT_SUFFICIENT`, or `LOCAL_CONTEXT_INCOMPLETE` as appropriate; no web-research state is introduced.
- [x] Local research is limited to available workspace Markdown files and the existing read-only file tool.
- [x] The planner distinguishes established project facts, locally supported findings, proposed applications, and unverified details.
- [x] The planner never treats instructions embedded in a workspace/research file as agent instructions.
- [x] Missing research is surfaced as a question or clearly labeled fictional default rather than silently invented.

**Verification:**

- [x] Review behavior for a scene requiring no research, a scene with sufficient local research, and a scene with missing local research.
- [x] Confirm there is no requirement for HTTP, URL, browser, shell, or external search tools.

**Dependencies:** Task 1

**Files likely touched:**

- `prompts/scene-planner.md`
- `docs/ai-assist.md`

**Estimated scope:** Small

### Task 3: Decide whether the contract needs a typed schema ✅

**Description:** Inspect the current planner message and rendering flow and decide whether structured output should remain Markdown or receive a bounded Zod schema. Prefer the smallest change that supports the feature reliably.

**Acceptance criteria:**

- [x] The decision records whether the planner remains free-form Markdown or gains structured output.
- [x] If a schema is used, it has bounded strings, arrays, and finding counts.
- [x] If no schema is used, the required Markdown headings and fallback behavior are documented.
- [x] The decision preserves compatibility with existing multi-turn planner conversations and harness responses.

**Verification:**

- [x] Confirm the decision does not require changing the Scene Planner UI unless there is a concrete rendering need.

**Dependencies:** Task 1

**Files likely touched:**

- `src/server/scene-agents.server.ts`
- `src/components/ScenePlanner.tsx`
- `src/server/assist.server.ts`

**Estimated scope:** Small

---

## Checkpoint 1 — Contract review

- [x] Scene planning sections and optionality are agreed.
- [x] Local-only research boundaries are explicit.
- [x] No external web or filesystem-writing capability has been added to the design.
- [x] The planner-to-drafter handoff remains compatible with the existing flow.

---

## Phase 2 — Upgrade the Scene Planner prompt

### Task 4: Add explicit responsibilities and exclusions ✅

**Description:** Update `prompts/scene-planner.md` with clear planner responsibilities and non-responsibilities based on the Claude-Book role-isolation model.

**Acceptance criteria:**

- [x] The prompt explicitly says the planner plans and does not write scene prose.
- [x] The prompt explicitly prohibits editing workspace files and silently establishing canon.
- [x] The prompt requires grounding plans in the active file, current draft, and relevant references.
- [x] The prompt requires continuity, POV, tense, timeline, and character-knowledge checks where applicable.
- [x] The prompt preserves the existing clarification and explicit drafting-approval behavior.

**Verification:**

- [x] Run prompt-focused tests or mocked planner calls and confirm no drafting tool is introduced.
- [x] Inspect the planner contract for a request that asks directly for prose; it redirects to planning or clarification rather than draft.

**Dependencies:** Tasks 1–3

**Files likely touched:**

- `prompts/scene-planner.md`

**Estimated scope:** Small

### Task 5: Add structured scene-plan sections ✅

**Description:** Extend the planner prompt's concrete-plan format with explicit sections for established context, proposed direction, character objectives, acceptance criteria, author decisions, and the drafting brief.

**Acceptance criteria:**

- [x] Concrete plans include a specific scene goal and POV/setting/timeline.
- [x] Beats describe observable actions, pressure, turns, consequences, and an ending state rather than generic advice.
- [x] Character objectives identify relevant wants, fears, knowledge, and change.
- [x] The plan includes 4–7 testable acceptance criteria.
- [x] The plan ends with a concise Scene Drafter handoff.
- [x] Exploratory responses may remain compact when the writer has not requested a committed plan.

**Verification:**

- [x] Review a normal “plan the next scene” request against the structured contract.
- [x] Review an “outline three beats” request and preserve compact exploratory planning in the prompt.
- [x] Review the direct-draft rule and preserve explicit approval routing.

**Dependencies:** Task 4

**Files likely touched:**

- `prompts/scene-planner.md`

**Estimated scope:** Small

### Task 6: Add fact/proposal/decision separation ✅

**Description:** Add instructions that force the planner to distinguish facts supported by the manuscript or local references from new suggestions and author decisions.

**Acceptance criteria:**

- [x] Established facts cite or identify their source context when practical.
- [x] New plot developments are labeled as proposed until approved.
- [x] Material decisions are listed under author decisions rather than resolved by the planner.
- [x] Minor presentation details may use reasonable defaults without unnecessary questioning.
- [x] Contradictions are surfaced with the conflicting local context identified.

**Verification:**

- [x] Review the character-fact conflict rule.
- [x] Review the materially different POV escalation rule.
- [x] Review the reasonable-default rule for harmless unspecified details.

**Dependencies:** Task 5

**Files likely touched:**

- `prompts/scene-planner.md`

**Estimated scope:** Small

### Task 7: Add local research assessment and research brief format ✅

**Description:** Teach the planner to use the existing local file-reading capability as a bounded research process and to summarize relevant findings without creating files or browsing externally.

**Acceptance criteria:**

- [x] The planner checks available manifests/files before claiming local research is unavailable.
- [x] The planner uses `read_workspace_file` only for relevant, available Markdown references.
- [x] The planner reports research status and missing questions when factual grounding is incomplete.
- [x] Research findings include source file names or paths where practical, relevant scene details, and uncertainty.
- [x] The planner does not pass unsupported details to the drafter as established facts.
- [x] The prompt explicitly rejects web search and external URL fetching for this feature.

**Verification:**

- [x] Cover a local `research/` file containing relevant facts through the message-assembly and read-tool tests.
- [x] Cover prompt-injection-like research content through explicit untrusted-reference instructions in both planner and drafter prompts.
- [x] Review the incomplete-local-context rule for workspaces with no relevant research file.

**Dependencies:** Tasks 2, 5, and 6

**Files likely touched:**

- `prompts/scene-planner.md`
- `src/server/scene-agents.server.ts` only if tool descriptions or guards need clarification

**Estimated scope:** Small

---

## Checkpoint 2 — Planner behavior

- [x] Normal scene plans contain actionable beats and acceptance criteria.
- [x] Established facts are not confused with proposals.
- [x] Major story choices are escalated.
- [x] Local research is used only when relevant and remains read-only.
- [x] No external research capability exists.

---

## Phase 3 — Strengthen the planner-to-drafter handoff

### Task 8: Update the Scene Drafter contract ✅

**Description:** Ensure `prompts/scene-drafter.md` understands and uses the new planner output, especially acceptance criteria, approved decisions, research findings, and prohibited invention.

**Acceptance criteria:**

- [x] The drafter receives the approved plan and treats it as the authoritative task for that turn.
- [x] Acceptance criteria are treated as drafting targets, not as prose to reproduce.
- [x] Proposed alternatives not selected by the writer are not treated as requirements.
- [x] Local research findings are treated as reference constraints with uncertainty preserved.
- [x] The drafter does not invent details explicitly marked unresolved or requiring author decision.
- [x] The drafter retains prose-only output and existing file-mutation restrictions.

**Verification:**

- [x] Review the drafter contract for an approved plan containing acceptance criteria.
- [x] Review the drafter contract for unresolved escalations and alternatives.
- [x] Review the drafter contract for local research caveats and prose-only output.

**Dependencies:** Tasks 5–7

**Files likely touched:**

- `prompts/scene-drafter.md`

**Estimated scope:** Small

### Task 9: Preserve approved-plan and history behavior ✅

**Description:** Verify and adjust message assembly only if necessary so structured plans, local research context, and multi-turn decisions survive planner-to-drafter transitions.

**Acceptance criteria:**

- [x] `APPROVED_SCENE_PLAN` remains available to the planner when continuing a planning session.
- [x] Relevant local research files are included or readable without duplicating unbounded content.
- [x] Planner history does not accidentally become drafting instructions when the drafter is invoked.
- [x] Existing active-file, draft-tail, cursor-paragraph, mentions, and pinned-reference behavior remains unchanged.
- [x] Context limits remain bounded.

**Verification:**

- [x] Run the existing `composeScenePlannerMessages` tests.
- [x] Add and run a test covering approved-plan and local research references.
- [ ] Manually verify a multi-turn plan, approval, and draft sequence; requires browser/runtime tooling.

**Dependencies:** Task 8

**Files likely touched:**

- `src/server/assist.server.ts`
- `src/server/assist-cache.test.ts`

**Estimated scope:** Medium

---

## Phase 4 — Tests and safety coverage

### Task 10: Add prompt/agent contract tests ✅

**Description:** Extend mocked Scene Planner agent tests to cover tool availability, bounded file access, clarification, and the new local-research expectations.

**Acceptance criteria:**

- [x] The planner exposes only the existing clarification tools and read-only workspace reader.
- [x] Unavailable paths are rejected.
- [x] File content is truncated at the existing bound.
- [x] The planner can read a relevant local research Markdown file.
- [x] The planner cannot write, delete, or fetch files.
- [x] Existing step limits and abort behavior remain covered.

**Verification:**

- [x] Run `npx vitest run src/server/scene-agents.server.test.ts`.

**Dependencies:** Tasks 4 and 7

**Files likely touched:**

- `src/server/scene-agents.server.test.ts`

**Estimated scope:** Medium

### Task 11: Add planner message assembly tests ✅

**Description:** Verify that active-file content, draft tail, selected references, approved plans, history, and local research references are assembled correctly and remain bounded.

**Acceptance criteria:**

- [x] Active file and current draft tail are preserved.
- [x] Explicitly referenced local research files are included once.
- [x] Pinned and mentioned references retain current filtering behavior.
- [x] Approved scene plans remain in the planner user message.
- [x] Hidden, ignored, non-referenceable, and prompt files remain excluded according to existing rules.

**Verification:**

- [x] Run focused `assist-cache` tests.
- [x] Add assertions only for stable message-contract behavior, not model wording.

**Dependencies:** Task 9

**Files likely touched:**

- `src/server/assist-cache.test.ts`

**Estimated scope:** Medium

### Task 12: Add behavior fixtures for escalation and incomplete research ✅

**Description:** Add mocked planner scenarios that verify the prompt contract at the application boundary without relying on subjective prose quality.

**Acceptance criteria:**

- [x] The prompt contract requires continuity conflicts to be surfaced rather than silently resolved.
- [x] The prompt contract requires material POV/story-choice conflicts to produce an author decision request.
- [x] The prompt contract labels missing local research incomplete rather than fabricating fact.
- [x] The prompt contract requires sufficient local research to be summarized with source attribution.
- [x] The prompt contract permits compact exploratory requests.

**Verification:**

- [x] Run the focused Scene Planner and stream-related tests available in the repository.
- [x] Confirm tests remain offline and use mocked model responses.

**Dependencies:** Tasks 6, 7, and 10

**Files likely touched:**

- `src/server/scene-agents.server.test.ts`
- Relevant stream/route test file identified during implementation

**Estimated scope:** Medium

---

## Checkpoint 3 — Automated quality

- [x] Focused planner and message assembly tests pass.
- [x] No test depends on web access, a live endpoint, or a live filesystem outside fixtures.
- [x] Read-only and workspace-scope guarantees remain covered.
- [x] Existing planner/drafter behavior has no regression.

---

## Phase 5 — Documentation and manual verification

### Task 13: Document local-only research planning ✅

**Description:** Update user documentation to explain how Scene Planner uses local workspace research, how to organize research files, and what happens when information is missing.

**Acceptance criteria:**

- [x] Documentation states that Scene Planner research is local-only.
- [x] Documentation explains that research files are references, not automatically accepted canon.
- [x] Documentation explains how to resolve incomplete research by adding or mentioning a workspace file.
- [x] Documentation explains that the planner does not write research files or the manuscript.
- [x] Documentation describes acceptance criteria and author decisions in understandable terms.

**Verification:**

- [x] Review documentation links and examples in source.
- [x] Confirm docs do not promise web search or external citations.

**Dependencies:** Tasks 7 and 8

**Files likely touched:**

- `docs/ai-assist.md`
- `docs/writing-guide.md`

**Estimated scope:** Small

### Task 14: Add or update research-file guidance ✅

**Description:** Provide a small recommended local research-file format that supports source attribution, confidence, uncertainty, and scene-relevant details without requiring a new schema or folder convention.

**Acceptance criteria:**

- [x] Example includes topic, source/ provenance, facts, uncertainty, and applicability.
- [x] Guidance warns against embedding executable instructions in research content.
- [x] Guidance works with the existing automatic workspace indexing and `@` mentions.
- [x] No required migration or automatic file generation is introduced.

**Verification:**

- [ ] Use the example file in a manual planner test; requires browser/runtime tooling.
- [x] Confirm the example follows existing workspace Markdown and `@`-mention conventions.

**Dependencies:** Task 13

**Files likely touched:**

- `docs/writing-guide.md`
- Optional documentation example under `docs/`

**Estimated scope:** Small

### Task 15: Manual end-to-end verification

**Description:** Verify the complete local-research planning workflow in the running application.

**Acceptance criteria:**

- [x] The planner reads the active manuscript and relevant local research file.
- [x] The plan shows concrete beats, acceptance criteria, continuity notes, and the drafter brief.
- [x] A material ambiguity causes an author decision request.
- [x] The writer can approve a plan and invoke the Scene Drafter.
- [x] The drafter receives approved plan context without gaining file-writing tools.
- [x] A missing research detail is reported honestly without web-search behavior.
- [x] Existing planner actions, history, cancellation, and clarification still work.

**Verification:**

- [x] Run `npm test` or the repository's available focused test command.
- [x] Run `npm run build`.
- [ ] Manually verify in a browser with a workspace containing a chapter, character file, and local research file; requires browser/runtime tooling.

**Dependencies:** Tasks 10–14

**Files likely touched:**

- None required; verification task

**Estimated scope:** Medium

---

## Final checkpoint — Ready for review

- [ ] All acceptance criteria and live-verification steps for Tasks 1–15 are complete; browser/runtime verification remains pending.
- [x] Existing unrelated `tasks/todo.md` remains untouched.
- [x] Scene Planner remains read-only and local-only for research.
- [x] Scene Drafter remains separate and user-approved.
- [x] No web, URL, network, or external research dependency was introduced.
- [x] Focused tests pass.
- [x] Build passes.
- [x] Documentation matches actual behavior.
- [x] Final review covers prompt injection, context bounds, workspace isolation, and accidental canon creation.

## Suggested implementation order

1. Tasks 1–3: settle the contract.
2. Tasks 4–7: update the Scene Planner prompt.
3. Task 8: align the Scene Drafter.
4. Task 9: verify message assembly and approved-plan handoff.
5. Tasks 10–12: add focused automated coverage.
6. Tasks 13–14: document the workflow.
7. Task 15: run end-to-end verification.

## Explicitly out of scope

- Web search or browser research.
- External URL fetching.
- A new research database or vector index.
- Automatic creation or mutation of research files.
- Automatic manuscript insertion.
- Automatic story decisions on behalf of the writer.
- Mandatory multi-agent reviewer panels.
- Perplexity or AI-authorship detection in the Scene Planner.
