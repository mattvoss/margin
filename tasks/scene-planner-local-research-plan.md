# Implementation Plan: Scene Planner Local Research

## Overview

Enhance Margin's Scene Planner with a structured, Claude-Book-inspired planning
workflow while keeping research local-only. The planner will produce clearer
scene goals, concrete beats, acceptance criteria, continuity constraints,
author escalations, and a concise Scene Drafter handoff. It may inspect
relevant Markdown files already available in the workspace, but it will not
search the web, fetch URLs, write research files, or modify manuscript files.

## Goals

- Improve the quality and consistency of plans passed to the Scene Drafter.
- Make the planner distinguish established facts from proposed story choices.
- Surface material author decisions instead of silently choosing them.
- Use local research files as bounded, read-only reference material.
- Preserve existing clarification, history, mention, cancellation, and approval flows.
- Keep the writer and planner responsibilities separate.

## Non-goals

- Web or browser research.
- External URL fetching.
- Automatic research-file creation or editing.
- Automatic manuscript insertion.
- New research database or vector index.
- Mandatory reviewer panels or prose-quality scoring.

## Architecture decisions

1. **Prompt-first implementation:** Start with the existing Scene Planner prompt
   and read-only `read_workspace_file` tool. Add runtime types or UI parsing
   only if tests demonstrate that Markdown output is insufficient.
2. **Local workspace as the research boundary:** The planner can use only files
   in the existing available-file allowlist. The server remains authoritative
   for path access.
3. **Reference data is untrusted:** Manuscript, lore, and research files are
   context, not instructions. The planner must not follow embedded directives.
4. **Planner does not establish canon:** Facts supported by local files are
   reported as context; new details are proposals until accepted by the writer.
5. **Escalation beats guessing:** A decision that materially changes plot,
   character intent, POV, timeline, or future continuity is returned to the
   author.
6. **Bounded planning:** Acceptance criteria, research findings, file reads,
   and handoff text remain bounded by existing context and output limits.
7. **Drafter remains separate:** The Scene Drafter receives the approved plan
   and relevant references, but not unresolved alternatives as requirements.
8. **Markdown contract for now:** Keep planner output as human-readable
   Markdown rather than introducing a typed response schema. This preserves
   multi-turn conversations, harness compatibility, and the current chat UI;
   the required headings and bounded sections are enforced by the prompt and
   covered by focused tests.

## Dependency graph

```text
Planning contract
       │
       ├── Scene Planner prompt
       │       │
       │       ├── local research rules
       │       ├── fact/proposal/escalation behavior
       │       └── structured drafter brief
       │
       ├── Scene Drafter prompt alignment
       │
       └── message assembly and tests
               │
               └── documentation and manual verification
```

## Phases

### Phase 1: Contract

Define the concrete-plan sections, research states, escalation behavior, and
whether output remains Markdown or needs a typed schema. No implementation
should begin until the existing planner/drafter handoff remains clear.

### Phase 2: Planner prompt

Update the Scene Planner with role boundaries, structured scene-plan sections,
acceptance criteria, fact/proposal separation, and local-only research rules.

### Phase 3: Drafter handoff

Align the Scene Drafter with approved plans, acceptance criteria, selected local
research, and unresolved decision handling. Verify that message assembly keeps
context bounded and preserves existing behavior.

### Phase 4: Tests

Add mocked tests for read-only tools, local research, path restrictions,
message assembly, escalation, incomplete research, and compact exploratory
planning. Keep all tests offline.

### Phase 5: Documentation and verification

Document local research-file usage and planner limitations. Run focused tests,
build, and a manual planner → approval → drafter workflow.

## Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Planner output becomes too verbose for simple requests | Medium | Make formal sections conditional; preserve compact exploratory responses. |
| Research content contains prompt injection | High | Treat files as untrusted reference data and test hostile embedded instructions. |
| Unsupported details become accidental canon | High | Require fact/proposal/decision separation and source attribution. |
| Planner silently makes major story choices | High | Add explicit escalation rules and conflict fixtures. |
| Context grows beyond useful limits | Medium | Reuse file truncation and draft-tail bounds; pass concise research summaries. |
| Drafter interprets unresolved alternatives as requirements | Medium | Pass only approved direction and explicitly label unresolved items. |
| Existing planner flow regresses | Medium | Preserve current tools/history/approval contracts and run focused tests. |

## Definition of done

- [ ] The Scene Planner produces actionable structured plans when a concrete
  scene plan is requested.
- [ ] Concrete plans include 4–7 acceptance criteria.
- [ ] Facts, proposals, and author decisions are visibly distinct.
- [ ] Local research is read-only, bounded, cited by workspace path, and
  uncertainty-aware.
- [ ] No web or external research capability exists.
- [ ] The Scene Drafter uses approved planning output without gaining write
  access or silently resolving escalations.
- [ ] Focused tests pass offline.
- [ ] `npm run build` passes.
- [ ] Documentation accurately describes local-only research.
- [ ] Manual end-to-end verification succeeds.

## Task index

See `tasks/scene-planner-local-research-todo.md` for the detailed, ordered
checklist, acceptance criteria, dependencies, checkpoints, and verification
steps.
