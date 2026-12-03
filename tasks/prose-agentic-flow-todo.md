# Prose Agentic Flow Improvement Tasks

## Phase 1: Diagnostic foundation

- [x] Add validated token-span diagnostic types for source text, sentence index, token range, content-token count, mean logprob, threshold basis, and confidence.
- [x] Preserve backward-compatible `WritingPredictablePattern` output for existing callers and stored evaluation records.
- [x] Implement token text normalization and source-span reconstruction across whitespace, punctuation, quotes, and sentence boundaries.
- [x] Detect bounded local low-surprise content-token runs using model-relative thresholds rather than a universal `-0.3` cutoff.
- [x] Require minimum content-token/run lengths and supporting signals before producing actionable spans.
- [x] Exclude or downgrade short dialogue, common idioms, technical/factual statements, fragments, and intentional repeated wording where existing diagnostics identify them.
- [x] Add focused tests for token boundaries, threshold behavior, exclusions, confidence, and missing/malformed provider metadata.

## Checkpoint: Diagnostic foundation

- [x] Focused writing-evaluation tests pass.
- [x] No-logprob input reports unavailable perplexity without fabricating token spans.
- [x] Existing sentence/window predictable-pattern tests remain green.

## Phase 2: Targeted revision

- [x] Extend the automatic revision prompt with token-aware findings and explicit unchanged-region requirements.
- [x] Update rewriter behavior so the first revision targets flagged sentences/spans rather than freely rewriting the complete passage.
- [x] Add safeguards for empty output, wrapper text, excessive unrelated changes, surrounding-text echoes, and unsupported content changes.
- [x] Recompute deterministic and text-based predictable-pattern diagnostics after each accepted revision.
- [x] Reject revisions that do not improve the relevant diagnostic or that violate preservation checks.
- [x] Preserve the existing maximum of three revision iterations.
- [x] Add assist-stream tests for targeted prompt construction, acceptance/rejection, stopping behavior, and telemetry snapshots.

## Checkpoint: Targeted revision loop

- [x] A local predictable phrase can be revised while unrelated paragraphs remain unchanged.
- [x] A harmful or broad revision is discarded in favor of the previous draft.
- [x] Existing evaluator and style findings continue to reach the rewriter.

## Phase 3: Fresh scoring and optional metadata

- [x] Document provider capabilities for scoring already-generated text.
- [x] Add optional fresh logprob scoring for revised prose where the endpoint supports it.
- [x] Explicitly mark revised-prose perplexity unavailable when fresh scoring is unsupported.
- [x] Add optional top-logprob entropy/concentration metrics when returned by the provider.
- [x] Add telemetry distinguishing fresh scores, original-draft scores, optional entropy, and unavailable scoring.
- [x] Add provider capability and stale-score regression tests.

## Phase 4: Documentation and controlled experimentation

- [x] Update `docs/ai-assist.md` with token-span diagnostics, targeted revision behavior, limitations, and no-logprob behavior.
- [x] Update post-processing documentation only where the distinction from Write-mode revision needs clarification.
- [x] Decide whether threshold/exclusion settings need user configuration; avoid exposing unstable model-specific values by default.
- [x] Evaluate an opt-in Best-of-2/Best-of-3 mode for selected scene beats only after single-draft improvements are measured.

## Final verification checkpoint

- [x] `npm run test` passes (57 files, 505 tests).
- [ ] `npx tsc --noEmit -p tsconfig.app.json` passes; implementation files for this feature are type-clean, but the repository still has unrelated existing errors in components, assist tests, memory, and PI modules.
- [x] `npm run build` passes.
- [ ] Compatible logprob endpoint manually verifies detection and targeted revision; requires a configured compatible endpoint and runtime/browser verification.
- [x] Endpoint without logprobs has automated graceful-fallback coverage.
- [x] Write, Edit, Chat, and separate post-processing flows show no regression in the automated suite; browser/runtime verification remains recommended.
- [x] Final review confirms no authorship-detection claims, universal banned-word list, dynamic logit bias, or unbounded revision loop was introduced.
