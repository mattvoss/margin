# Implementation Plan: Improve Prose Predictability Detection and Revision

## Overview

Improve Margin's existing agentic prose flow by making predictable-pattern detection more precise and making automatic revisions more targeted. The first implementation should build on the current Write-mode logprob capture, sentence/window diagnostics, bounded evaluator-rewriter loop, and deterministic safety checks. It should not add dynamic logit bias, universal banned-word lists, or default best-of-N generation in the initial scope.

The primary outcome is a token-aware editorial signal that can identify suspicious local spans, distinguish them from intentional predictable prose, and ask the rewriter to revise only the affected sentences or phrases while preserving the rest of the passage.

## Goals

- Detect local low-surprise content-token spans when compatible token logprobs are available.
- Use model-relative and supporting signals rather than a universal fixed logprob cutoff.
- Preserve existing sentence-level, repetition, rhythm, deterministic, and model-review diagnostics.
- Make the first automatic revision targeted to flagged spans/sentences.
- Reject or stop revisions that damage content, expand scope, or fail to improve the diagnostic.
- Clearly report when logprob/perplexity data is unavailable.
- Preserve the existing maximum of three automatic revision iterations.

## Non-goals

- Dynamic logit bias or generation-time vocabulary banning.
- A permanent blacklist of words such as “tapestry”, “delve”, or “shiver”.
- Treating perplexity as an authorship detector or objective literary-quality score.
- Default best-of-N generation for every scene.
- Rewriting all low-perplexity prose automatically.
- Adding a new UI before the server diagnostic and revision contract is stable.

## Existing architecture

- `src/server/assist-stream.server.ts` captures prose-stage logprobs, evaluates the draft, and runs bounded automatic revisions.
- `src/server/writing-evaluation.server.ts` calculates perplexity and sentence/window predictable-pattern findings.
- `src/lib/writingEvaluation.ts` defines the validated evaluation contract.
- `src/server/assist-agents.server.ts` requests OpenAI-compatible logprobs.
- `src/server/post-process.server.ts` runs the separate configurable post-processing pipeline; it should remain separate from the Write-mode targeted revision loop in this phase.

## Architecture decisions

1. **Use selected-token logprobs as a surprise signal, not true entropy.** Full entropy requires the complete next-token distribution, which is unavailable on many configured endpoints.
2. **Prefer relative thresholds.** Use passage-level percentiles or mean/variance-derived thresholds, bounded by safety floors and ceilings, instead of assuming one `-0.3` threshold works across models.
3. **Require multiple signals before rewriting.** A local span should generally have sufficient content-token length and supporting sentence/window or repetition evidence before it becomes actionable.
4. **Keep token spans advisory.** Dialogue, idioms, technical text, intentional repetition, and short sentences should be excluded or downgraded where existing rules indicate they are unreliable targets.
5. **Revise locally first.** The rewriter should receive the complete passage for continuity but explicit instructions and boundaries for changing only flagged sentences/spans.
6. **Preserve safety checks.** Every revision remains subject to output, wrapper, echo, voice/continuity review, and the existing three-pass limit.
7. **Do not score revisions with stale original logprobs.** Either obtain fresh scoring data for a revised passage where supported or mark post-revision perplexity unavailable and rely on text-based checks.

## Task list

### Phase 1: Diagnostic contract and token-span analysis

1. Add token-span diagnostic types and validation fields for token offsets, content-token count, mean logprob, threshold basis, and confidence.
2. Implement token normalization and sentence/phrase boundary mapping without losing the original token text.
3. Implement model-relative low-surprise span detection with configurable minimum content tokens, run length, percentile/threshold behavior, and bounded output.
4. Add exclusions and confidence downgrades for short dialogue, common idioms, technical/factual text, fragments, and intentional repetition where detectable.
5. Preserve backward compatibility for existing evaluation records and endpoints that provide no logprobs.

### Checkpoint: Diagnostic foundation

- Focused writing-evaluation tests pass.
- Existing predictable-pattern output remains valid for old callers.
- No-logprob responses explicitly report unavailable perplexity and produce no fabricated spans.
- Token spans reconstruct the correct source text across punctuation, whitespace, and sentence boundaries.

### Phase 2: Targeted automatic revision

6. Extend the revision prompt contract to include token-aware spans and clear unchanged-region boundaries.
7. Update the rewriter instructions to revise flagged sentences/spans only unless another finding independently requires broader editing.
8. Add revision guardrails that detect empty output, wrapper text, large unintended changes, context echoes, or unsupported content changes and keep the prior draft.
9. Re-run deterministic and predictable-pattern diagnostics after each revision and stop when the relevant score does not improve.
10. Ensure the original draft, revised snapshots, findings, and iteration count remain available in telemetry/session logs.

### Checkpoint: Targeted revision loop

- A flagged local phrase can be revised without rewriting unrelated paragraphs.
- A revision that worsens the diagnostic or violates safety checks is not accepted.
- The loop remains bounded at three iterations.
- Existing evaluator findings still reach the rewriter alongside token-span findings.

### Phase 3: Fresh scoring and optional provider capabilities

11. Identify the supported endpoint/provider capabilities for scoring already-generated text with logprobs.
12. Where supported, add an optional fresh-score path for revised prose; otherwise retain explicit unavailable status after revision.
13. If top-logprob alternatives are available, add optional entropy/concentration metrics without making them required for evaluation.
14. Add telemetry fields distinguishing selected-token perplexity, optional entropy, unavailable scoring, and stale-score avoidance.

### Checkpoint: Scoring correctness

- Revised text is never reported as having fresh perplexity when it was only evaluated with original token records.
- Provider capability differences are handled without failing prose generation.
- Optional top-logprob metrics do not affect results when providers omit them.

### Phase 4: Documentation, configuration, and opt-in experimentation

15. Document the diagnostic as an editorial signal rather than an authorship or quality score.
16. Document thresholds, exclusions, endpoint limitations, revision boundaries, and failure behavior.
17. Add configuration only for evidence-based tuning needs; avoid exposing model-specific internals prematurely.
18. Consider an opt-in Best-of-2/Best-of-3 mode for selected scene beats only after measuring latency, cost, and quality of the single-draft flow.

### Checkpoint: Complete

- Unit, integration, typecheck, and build verification pass.
- Existing Write, Edit, Chat, and separate post-processing flows have no regression.
- Manual verification confirms targeted revisions preserve surrounding prose.
- Documentation accurately describes implemented behavior and limitations.

## Verification strategy

- Focused tests in `src/server/writing-evaluation.server.test.ts` for token boundaries, relative thresholds, exclusions, confidence, and unavailable metadata.
- Assist-stream tests for rewriter prompts, bounded iterations, revision acceptance/rejection, and telemetry.
- Existing post-processing and assist test suites.
- `npm run test`.
- `npx tsc --noEmit -p tsconfig.app.json`.
- `npm run build`.
- Manual runtime test with a compatible endpoint returning logprobs and another endpoint returning none.
- Manual review of a prose passage containing dialogue, idioms, technical language, repeated motifs, and intentionally plain action.

## Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Predictable but appropriate prose is rewritten | High | Require multiple signals, preserve exclusions, and use targeted revisions only. |
| Model-specific logprob scales make fixed thresholds unreliable | High | Use relative thresholds with bounded defaults and expose the threshold basis in diagnostics. |
| Tokenization makes phrase spans unreadable | Medium | Reconstruct from original token text and test whitespace/punctuation cases. |
| Rewriter changes unrelated text | High | Send explicit span boundaries, compare revisions, and reject broad unsupported changes. |
| Endpoint does not support logprobs | Medium | Keep the text-based diagnostic and explicitly mark perplexity unavailable. |
| Stale original logprobs misrepresent revised prose | High | Never attach original token scores to revised text; add fresh scoring only when supported. |
| Extra model calls increase latency and cost | Medium | Keep the three-iteration cap, target only actionable findings, and defer Best-of-N to opt-in use. |

## Open questions

- Should relative thresholds be calculated per passage, per endpoint/model, or use a hybrid calibrated baseline?
- Should targeted revision operate at sentence granularity first, with phrase-level spans used only as guidance, or should the prompt require exact phrase boundaries?
- Which configured providers can reliably score supplied text without generating it?
- Should users be able to disable automatic predictable-pattern revision while retaining diagnostics?
