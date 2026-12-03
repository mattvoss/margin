import { describe, expect, it, vi } from 'vitest'
import {
  buildWritingEvaluationPrompt,
  evaluateDraftDeterministically,
  parseWritingModelReview,
  evaluatePredictablePatterns,
  buildPredictablePatternRewritePrompt,
  buildAutomaticProseRevisionPrompt,
  runBoundedPatternRewrite,
  calculatePerplexity,
  attachPerplexity,
  extractTokenLogprobs,
  extractTokenLogprobRecords,
  validateAutomaticRevision,
  scoreTextWithLogprobs,
} from './writing-evaluation.server'
import type { WritingModelReview } from '../lib/writingEvaluation'

const validReview: WritingModelReview = {
  summary: 'The passage mostly follows the request.',
  criteria: [
    { id: 'instruction_adherence', score: 4, confidence: 'supported', rationale: 'The requested reconciliation occurs.' },
    { id: 'continuity', score: 4, confidence: 'limited', rationale: 'Only a short excerpt was supplied.' },
    { id: 'character_consistency', score: 3, confidence: 'limited', rationale: 'Character notes are partial.' },
    { id: 'plan_coverage', score: 4, confidence: 'supported', rationale: 'The supplied beats are present.' },
    { id: 'pov_tense_voice', score: 4, confidence: 'limited', rationale: 'The excerpt is too short to judge voice fully.' },
    { id: 'prose_clarity', score: 4, confidence: 'supported', rationale: 'The action is easy to follow.' },
  ],
  findings: [{ severity: 'note', criterion: 'continuity', message: 'Check the preceding scene for the elapsed time.' }],
}

describe('writing evaluation', () => {
  it('extracts OpenAI token log probabilities from provider metadata', () => {
    expect(extractTokenLogprobs({ openai: { logprobs: [{ token: 'A', logprob: -0.5 }, { token: 'B', logprob: -1 }] } })).toEqual([-0.5, -1])
    expect(extractTokenLogprobs({ 'llama-cpp': { logprobs: { content: [{ token: 'A', logprob: -0.25 }] } } }, 'llama-cpp')).toEqual([-0.25])
    expect(extractTokenLogprobs({ openai: { logprobs: [{ logprob: 1 }, { logprob: 'bad' }] } })).toBeNull()
    expect(extractTokenLogprobs({ other: { logprobs: [] } })).toBeNull()
  })

  it('extracts token text for sentence-level diagnostics', () => {
    expect(extractTokenLogprobRecords({ openai: { logprobs: [{ token: 'A ', logprob: -0.5 }, { token: 'day.', logprob: -1 }] } })).toEqual([
      { token: 'A ', logprob: -0.5 },
      { token: 'day.', logprob: -1 },
    ])
    expect(extractTokenLogprobRecords({ openai: { logprobs: [{ logprob: -0.5 }] } })).toBeNull()
    expect(extractTokenLogprobRecords({ 'llama-cpp': { logprobs: { content: [{ token: 'A ', logprob: -0.25 }] } } }, 'llama-cpp')).toEqual([
      { token: 'A ', logprob: -0.25 },
    ])
    expect(extractTokenLogprobRecords({ openai: { logprobs: [{ token: 'bad', logprob: Number.NaN }, { token: 'ok', logprob: -1 }] } })).toEqual([
      { token: 'ok', logprob: -1 },
    ])
    expect(extractTokenLogprobRecords({ openai: { logprobs: 'malformed' } })).toBeNull()
  })

  it('preserves top-token alternatives and reports optional distribution metrics', () => {
    const result = attachPerplexity(evaluatePredictablePatterns('A vivid sentence appears.'), [
      { token: 'A ', logprob: -0.1, topLogprobs: [{ token: 'A ', logprob: -0.1 }, { token: 'The ', logprob: -1 }] },
      { token: 'vivid ', logprob: -0.2, topLogprobs: [{ token: 'vivid ', logprob: -0.2 }, { token: 'quiet ', logprob: -0.8 }] },
      { token: 'sentence ', logprob: -0.3, topLogprobs: [{ token: 'sentence ', logprob: -0.3 }, { token: 'line ', logprob: -0.7 }] },
      { token: 'appears.', logprob: -0.2, topLogprobs: [{ token: 'appears.', logprob: -0.2 }, { token: 'ends.', logprob: -0.8 }] },
    ])
    expect(result.distribution).toMatchObject({ tokenCount: 4 })
    expect(result.perplexity).toMatchObject({ scoreSource: 'original_generation' })
  })

  it('scores revised text only when the endpoint exposes completion logprobs', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ logprobs: { content: [
      { token: 'Revised ', logprob: -0.2 }, { token: 'text.', logprob: -0.3 },
    ] } }] }), { status: 200 }))
    await expect(scoreTextWithLogprobs({ baseUrl: 'http://mock.local/v1', model: 'mock', text: 'Revised text.', fetchImpl })).resolves.toEqual([
      { token: 'Revised ', logprob: -0.2 }, { token: 'text.', logprob: -0.3 },
    ])
  })

  it('returns unavailable scoring when the endpoint rejects completion logprobs', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 400 }))
    await expect(scoreTextWithLogprobs({ baseUrl: 'http://mock.local/v1', model: 'mock', text: 'Text.', fetchImpl })).resolves.toBeNull()
  })

  it('attaches an available perplexity summary without changing the diagnostic', () => {
    const diagnostic = evaluatePredictablePatterns('The quiet room waited. The quiet room waited.')
    const result = attachPerplexity(diagnostic, [Math.log(0.5), Math.log(0.5)])
    expect(result.spans).toEqual(diagnostic.spans)
    expect(result.perplexity).toMatchObject({ status: 'available', mean: 2, tokenCount: 2 })
  })

  it('calculates bounded sentence-level flatness signals from token records', () => {
    const records = Array.from({ length: 56 }, (_, index) => ({
      token: index % 4 === 3 ? 'word. ' : 'word ',
      logprob: Math.log(0.9),
    }))
    const result = attachPerplexity(evaluatePredictablePatterns(records.map((record) => record.token).join('')), records)
    expect(result.sentenceScores).toHaveLength(14)
    expect(result.sentenceScores?.every((score) => score.perplexity != null)).toBe(true)
    expect(result.flaggedDensity).toBeGreaterThan(0)
    expect(result.disclaimer).toContain('not AI-authorship detection')
  })

  it('uses configured thresholds and excludes short dialogue and technical text', () => {
    const records = [
      '"Hi there." ',
      'The API returned a JSON response with status 200. ',
      ...Array.from({ length: 12 }, () => 'The lantern burned steadily. '),
    ].flatMap((sentence) => sentence.trimEnd().split(/(?=\s)/u).map((token) => ({ token, logprob: Math.log(0.95) })))
    const base = evaluatePredictablePatterns(records.map((record) => record.token).join(''))
    const result = attachPerplexity({ ...base, spans: [{ sentence: 'The old house seemed to hold its breath.', signal: 'low_perplexity', detail: 'supporting signal' }, { sentence: 'The old house seemed to hold its breath.', signal: 'low_density', detail: 'supporting signal' }] }, records, {
      minScoredTokens: 2,
      windowSize: 3,
      windowStdDev: 1,
      lowPerplexityThreshold: 2,
      densityPerplexityThreshold: 2,
      targetDensity: 0.1,
    })
    expect(result.sentenceScores?.find((score) => score.sentence.startsWith('"Hi'))?.excluded?.reason).toContain('dialogue')
    expect(result.sentenceScores?.find((score) => score.sentence.startsWith('The API'))?.excluded?.reason).toContain('technical')
    expect(result.windows?.length).toBeGreaterThan(0)
    expect(result.targetDensity).toBe(0.1)
  })

  it('does not produce automatic candidates for isolated low perplexity', () => {
    const records = [
      { token: 'A ', logprob: Math.log(0.01) }, { token: 'quiet ', logprob: Math.log(0.01) }, { token: 'room ', logprob: Math.log(0.01) }, { token: 'waited. ', logprob: Math.log(0.01) },
      { token: 'Something ', logprob: Math.log(0.9) }, { token: 'unexpected ', logprob: Math.log(0.9) }, { token: 'happened ', logprob: Math.log(0.9) }, { token: 'today. ', logprob: Math.log(0.9) },
    ]
    const result = attachPerplexity(evaluatePredictablePatterns(records.map((record) => record.token).join('')), records, {
      densityPerplexityThreshold: 2,
      lowPerplexityThreshold: 2,
      targetDensity: 0.25,
    })
    expect(result.spans).toEqual([])
  })

  it('reconstructs punctuation boundaries and detects an adjacent low-perplexity block', () => {
    const records = Array.from({ length: 6 }, (_, index) => [
      { token: 'The sentence has enough words ', logprob: Math.log(0.95) },
      { token: index === 5 ? 'here! ' : 'here. ', logprob: Math.log(0.95) },
    ]).flat()
    const result = attachPerplexity(evaluatePredictablePatterns(records.map((record) => record.token).join('')), records, {
      minScoredTokens: 2,
      windowSize: 3,
      windowStdDev: 1,
      lowPerplexityThreshold: 2,
      adjacentPerplexityThreshold: 2,
      densityPerplexityThreshold: 2,
      targetDensity: 0.2,
    })
    expect(result.sentenceScores).toHaveLength(6)
    expect(result.sentenceScores?.every((score) => score.sentence.endsWith('.') || score.sentence.endsWith('!'))).toBe(true)
    expect(result.sentenceScores?.filter((score) => score.signals.includes('low_perplexity')).length).toBe(6)
  })

  it('detects relative low-surprise content-token spans and reconstructs their text', () => {
    const records = [
      { token: 'The ', logprob: -2 },
      { token: 'old ', logprob: -2 },
      { token: 'house ', logprob: -2 },
      { token: 'seemed ', logprob: -0.1 },
      { token: 'to ', logprob: -0.1 },
      { token: 'hold ', logprob: -0.1 },
      { token: 'its ', logprob: -0.1 },
      { token: 'breath. ', logprob: -0.1 },
    ]
    const result = attachPerplexity(evaluatePredictablePatterns(records.map((record) => record.token).join('')), records, {
      minScoredTokens: 4,
      tokenSpanMinContentTokens: 3,
      tokenSpanMinRunTokens: 3,
      tokenSpanPercentile: 0.25,
    })

    expect(result.tokenSpans).toEqual([
      expect.objectContaining({
        text: 'seemed to hold its breath.',
        sentenceIndex: 0,
        tokenStart: 3,
        tokenEnd: 8,
        contentTokenCount: 3,
        thresholdBasis: expect.stringContaining('top 25%'),
      }),
    ])
  })

  it('does not produce token spans for excluded short dialogue', () => {
    const records = [
      { token: '"A ', logprob: -0.1 },
      { token: 'quiet ', logprob: -0.1 },
      { token: 'night." ', logprob: -0.1 },
    ]
    const result = attachPerplexity(evaluatePredictablePatterns(records.map((record) => record.token).join('')), records, {
      minScoredTokens: 2,
      tokenSpanMinContentTokens: 2,
      tokenSpanMinRunTokens: 2,
    })

    expect(result.tokenSpans).toEqual([])
  })

  it('stops bounded rewrites when the diagnostic does not improve', async () => {
    let rewrites = 0
    const diagnostic = (draft: string) => ({
      ...evaluatePredictablePatterns(draft),
      spans: [{ sentence: 'flagged', signal: 'low_perplexity' as const, detail: 'flagged' }],
      flaggedDensity: 0.5,
    })
    const result = await runBoundedPatternRewrite({
      draft: 'Original.',
      evaluate: diagnostic,
      rewrite: async () => {
        rewrites += 1
        return `Revision ${rewrites}.`
      },
    })
    expect(rewrites).toBe(1)
    expect(result.iterations).toBe(1)
    expect(result.revised).toBe('Revision 1.')
  })

  it('caps bounded rewrites at three iterations', async () => {
    let rewrites = 0
    const result = await runBoundedPatternRewrite({
      draft: 'Original.',
      maxIterations: 99,
      evaluate: (draft) => ({
        ...evaluatePredictablePatterns(draft),
        spans: [{ sentence: draft, signal: 'common_phrase' as const, detail: 'flagged' }],
        flaggedDensity: Math.max(0.1, 1 - rewrites * 0.1),
      }),
      rewrite: async () => `Revision ${++rewrites}.`,
    })
    expect(rewrites).toBe(3)
    expect(result.iterations).toBe(3)
  })
  it('runs deterministic checks without a model', () => {
    const result = evaluateDraftDeterministically({
      draft: 'Here is the draft:\nA new paragraph.',
      paragraphBefore: 'The door opened and the travelers stepped into the cold station hall before dawn.',
      paragraphAfter: 'The door opened and the travelers stepped into the cold station hall before dawn.',
    })
    expect(result.find((check) => check.id === 'non_empty')?.status).toBe('pass')
    expect(result.find((check) => check.id === 'prose_only_wrapper')?.status).toBe('warning')
    expect(result.find((check) => check.id === 'surrounding_text_echo')?.status).toBe('pass')
  })

  it('flags only long exact surrounding-text echoes, not short/common overlap', () => {
    const adjacent = 'The silver bell rang twice before Mara crossed the narrow bridge beside the old mill.'
    const repeated = evaluateDraftDeterministically({
      draft: `A thought. ${adjacent}`,
      paragraphBefore: adjacent,
    })
    expect(repeated.find((check) => check.id === 'surrounding_text_echo')).toMatchObject({ status: 'warning' })

    const short = evaluateDraftDeterministically({ draft: 'She crossed the narrow bridge.', paragraphBefore: 'She crossed the narrow bridge.' })
    expect(short.find((check) => check.id === 'surrounding_text_echo')?.status).toBe('pass')
  })

  it('flags empty and over-limit output without blocking or rewriting it', () => {
    const empty = evaluateDraftDeterministically({ draft: '' })
    expect(empty.find((check) => check.id === 'non_empty')?.status).toBe('fail')
    const large = evaluateDraftDeterministically({ draft: 'a'.repeat(100_001) })
    expect(large.find((check) => check.id === 'output_size')?.status).toBe('fail')
  })

  it('parses valid JSON and rejects missing, duplicate, or out-of-range criteria', () => {
    expect(parseWritingModelReview(JSON.stringify(validReview))).toEqual(validReview)
    const wrapped = `Evaluation result:\n\n\`\`\`json\n${JSON.stringify(validReview)}\n\`\`\`\nHope this helps.`
    expect(parseWritingModelReview(wrapped)).toEqual(validReview)
    expect(() => parseWritingModelReview(JSON.stringify({ ...validReview, criteria: validReview.criteria.slice(1) }))).toThrow()
    expect(() => parseWritingModelReview(JSON.stringify({
      ...validReview,
      criteria: validReview.criteria.map((criterion, index) => index ? criterion : { ...criterion, score: 8 }),
    }))).toThrow()
  })

  it('normalizes keyed criteria and richer model finding severities', () => {
    const keyed = {
      ...validReview,
      criteria: Object.fromEntries(validReview.criteria.map((criterion) => [criterion.id, criterion])),
      findings: validReview.findings.map((finding) => ({ ...finding, severity: 'minor' })),
    }
    expect(parseWritingModelReview(JSON.stringify(keyed))).toMatchObject({
      criteria: expect.arrayContaining([expect.objectContaining({ id: 'continuity' })]),
      findings: [{ severity: 'note' }],
    })
  })

  it('normalizes common finding criterion aliases and omits null clarification metadata', () => {
    const review = {
      ...validReview,
      findings: [
        { severity: 'warning', criterion: 'instruction_following', message: 'Follow the requested beat.' },
        { severity: 'warning', criterion: 'clarity', message: 'Clarify the action.' },
      ],
      clarification_needed: null,
    }

    expect(parseWritingModelReview(JSON.stringify(review))).toMatchObject({
      findings: [
        { criterion: 'instruction_adherence' },
        { criterion: 'prose_clarity' },
      ],
    })
    expect(parseWritingModelReview(JSON.stringify(review)).clarification_needed).toBeUndefined()
  })

  it('accepts alternate criterion field names used by evaluator models', () => {
    const review = {
      ...validReview,
      findings: [
        { severity: 'warning', id: 'continuity', message: 'The timeline conflicts.' },
        { severity: 'warning', category: 'character_behavior', message: 'The reaction is unsupported.' },
        { severity: 'note', dimension: 'clarity', message: 'The action is difficult to follow.' },
      ],
    }

    expect(parseWritingModelReview(JSON.stringify(review)).findings).toEqual([
      expect.objectContaining({ criterion: 'continuity' }),
      expect.objectContaining({ criterion: 'character_consistency' }),
      expect.objectContaining({ criterion: 'prose_clarity' }),
    ])
  })

  it('omits findings with unknown criteria and reports bounded diagnostics', () => {
    const diagnostics: Array<{ type: string; [key: string]: unknown }> = []
    const review = parseWritingModelReview(JSON.stringify({
      ...validReview,
      findings: [
        { severity: 'warning', criterion: 'continuity', message: 'The timeline conflicts.' },
        { severity: 'warning', criterion: 'literary_quality', message: 'Review the prose.' },
      ],
    }), (diagnostic) => diagnostics.push(diagnostic))

    expect(review.findings).toEqual([
      expect.objectContaining({ criterion: 'continuity', message: 'The timeline conflicts.' }),
    ])
    expect(diagnostics).toEqual([
      expect.objectContaining({
        type: 'unknown_finding_criterion',
        index: 1,
        criterionType: 'string',
        criterionValue: 'literary_quality',
        normalizedCriterion: 'literary_quality',
        findingKeys: ['severity', 'criterion', 'message'],
      }),
    ])
  })

  it('reports finding keys when the criterion field is missing', () => {
    const diagnostics: Array<{ type: string; [key: string]: unknown }> = []
    const review = parseWritingModelReview(JSON.stringify({
      ...validReview,
      findings: [{ severity: 'warning', message: 'The issue is unclear.' }],
    }), (diagnostic) => diagnostics.push(diagnostic))

    expect(review.findings).toEqual([])
    expect(diagnostics[0]).toMatchObject({
      type: 'unknown_finding_criterion',
      criterionType: 'undefined',
      normalizedCriterion: '',
      findingKeys: ['severity', 'message'],
    })
  })

  it('reports schema validation codes and paths without logging response text', () => {
    const diagnostics: Array<{ type: string; [key: string]: unknown }> = []
    const invalidReview = {
      ...validReview,
      criteria: validReview.criteria.map((criterion, index) => index === 0 ? { ...criterion, id: 'unknown_dimension' } : criterion),
    }

    expect(() => parseWritingModelReview(JSON.stringify(invalidReview), (diagnostic) => diagnostics.push(diagnostic))).toThrow()
    expect(diagnostics).toEqual([
      expect.objectContaining({
        type: 'schema_validation_failed',
        issues: expect.arrayContaining([
          expect.objectContaining({ code: 'invalid_value', path: ['criteria', 0, 'id'] }),
        ]),
      }),
    ])
  })

  it('normalizes common finding message fields and supplies a fallback when absent', () => {
    const review = {
      ...validReview,
      findings: [
        { severity: 'warning', criterion: 'continuity', detail: 'The transition contradicts the supplied timeline.' },
        { severity: 'warning', criterion: 'character_behavior', description: 'The reaction is unsupported by the character notes.' },
        { severity: 'note', criterion: 'clarity', rationale: 'The action is difficult to follow.' },
        { severity: 'warning', criterion: 'pov_tense_voice' },
      ],
    }

    expect(parseWritingModelReview(JSON.stringify(review)).findings).toEqual([
      expect.objectContaining({ criterion: 'continuity', message: 'The transition contradicts the supplied timeline.' }),
      expect.objectContaining({ criterion: 'character_consistency', message: 'The reaction is unsupported by the character notes.' }),
      expect.objectContaining({ criterion: 'prose_clarity', message: 'The action is difficult to follow.' }),
      expect.objectContaining({ criterion: 'pov_tense_voice', message: 'The evaluator reported a pov_tense_voice finding.' }),
    ])
  })

  it('accepts null suggestions from evaluator models as omitted suggestions', () => {
    const review = {
      ...validReview,
      findings: [
        { severity: 'warning', criterion: 'prose_clarity', message: 'Clarify the subject.', suggestion: null },
      ],
    }

    expect(parseWritingModelReview(JSON.stringify(review)).findings).toEqual([
      expect.objectContaining({
        criterion: 'prose_clarity',
        message: 'Clarify the subject.',
      }),
    ])
    expect(parseWritingModelReview(JSON.stringify(review)).findings[0]).not.toHaveProperty('suggestion')
  })

  it('normalizes common confidence labels from evaluator models', () => {
    const review = {
      ...validReview,
      criteria: validReview.criteria.map((criterion, index) => ({
        ...criterion,
        confidence: index === 0 ? 'high' : index === 1 ? 'medium' : 'low',
      })),
    }
    expect(parseWritingModelReview(JSON.stringify(review)).criteria.map((criterion) => criterion.confidence)).toEqual([
      'supported', 'limited', 'insufficient_context', 'insufficient_context', 'insufficient_context', 'insufficient_context',
    ])
  })

  it('bounds and labels prompt inputs as reference data', () => {
    const prompt = buildWritingEvaluationPrompt({
      instruction: 'Continue the scene.',
      plan: 'Beat 1.',
      context: 'Context facts.',
      draft: 'Draft prose.',
    })
    expect(prompt).toContain('advisory reviewer')
    expect(prompt).toContain('<user_request>')
    expect(prompt).toContain('<generated_draft>')
    expect(prompt).toContain('Do not include an aggregate score.')
    expect(prompt).toContain('Every finding criterion must use one of those exact six IDs')

    const bounded = buildWritingEvaluationPrompt({
      instruction: 'request '.repeat(2_000),
      plan: 'plan '.repeat(2_000),
      context: 'context '.repeat(2_000),
      draft: 'draft '.repeat(2_000),
      maxInputChars: 5_000,
    })
    expect(bounded.length).toBeLessThan(6_500)
  })

  it('reports bounded predictable-pattern signals without claiming authorship detection', () => {
    const result = evaluatePredictablePatterns(
      'The door opened slowly in the dark hallway. The door opened quietly beside the old station. The door opened carefully before the storm arrived.',
    )
    expect(result.method).toBe('bounded_local_pattern_diagnostic')
    expect(result.disclaimer).toContain('not AI-authorship detection')
    expect(result.spans[0]).toMatchObject({ signal: 'repetition' })
    expect(result.density).toBeGreaterThan(0)
  })

  it('bounds rewrite iterations and preserves the original candidate', async () => {
    const calls: number[] = []
    const result = await runBoundedPatternRewrite({
      draft: 'Original.',
      maxIterations: 99,
      evaluate: (draft) => ({
        version: 1,
        method: 'bounded_local_pattern_diagnostic',
        disclaimer: 'This is a predictable-pattern diagnostic, not AI-authorship detection or a literary-quality score.',
        sentenceCount: 1,
        predictableSentenceCount: draft === 'Original.' ? 1 : 0,
        density: draft === 'Original.' ? 1 : 0,
        spans: draft === 'Original.' ? [{ sentence: 'Original.', signal: 'common_phrase', detail: 'Inspect.' }] : [],
      }),
      rewrite: async (_draft, spans, iteration) => {
        calls.push(iteration)
        expect(spans).toHaveLength(1)
        return 'Revised.'
      },
    })
    expect(result.original).toBe('Original.')
    expect(result.revised).toBe('Revised.')
    expect(result.iterations).toBe(1)
    expect(calls).toEqual([1])
  })

  it('frames pattern rewrites as editorial revisions, not authorship evasion', () => {
    const prompt = buildPredictablePatternRewritePrompt({
      draft: 'A passage.',
      spans: [{ sentence: 'A passage.', signal: 'uniform_rhythm', detail: 'Review rhythm.' }],
    })
    expect(prompt).toContain('not an attempt to evade authorship detection')
    expect(prompt).toContain('<flagged_patterns>')
  })

  it('includes actionable findings from every evaluation in the automatic revision prompt', () => {
    const prompt = buildAutomaticProseRevisionPrompt({
      draft: 'The draft.',
      instruction: 'Write a tense scene.',
      modelReview: { ...validReview, findings: [{ severity: 'warning', criterion: 'prose_clarity', message: 'Clarify the subject.', suggestion: 'Name the actor.' }] },
      deterministicChecks: [{ id: 'continuity', label: 'Continuity', status: 'warning', detail: 'Check the transition.' }],
      predictablePattern: null,
      styleChecks: { version: 1, language: 'en', disclaimer: 'Advisory.', warnings: 1, checks: [{ id: 'word_repetition', label: 'Repeated words', status: 'warning', detail: 'A word repeats.' }] },
    })
    expect(prompt).toContain('Clarify the subject.')
    expect(prompt).toContain('Check the transition.')
    expect(prompt).toContain('A word repeats.')
  })

  it('gives token spans explicit local revision boundaries', () => {
    const prompt = buildAutomaticProseRevisionPrompt({
      draft: 'The room seemed to hold its breath. The door opened.',
      instruction: 'Write a quiet scene.',
      modelReview: null,
      deterministicChecks: [],
      predictablePattern: {
        ...evaluatePredictablePatterns('The room seemed to hold its breath. The door opened.'),
        tokenSpans: [{
          text: 'seemed to hold its breath.', sentence: 'The room seemed to hold its breath.', sentenceIndex: 0,
          tokenStart: 1, tokenEnd: 6, contentTokenCount: 3, meanLogprob: -0.1, threshold: -0.2,
          thresholdBasis: 'Relative passage threshold.', confidence: 'high',
        }],
      },
      styleChecks: null,
    })
    expect(prompt).toContain('<token_spans>')
    expect(prompt).toContain('Do not alter text outside the flagged sentence or span')
    expect(prompt).toContain('seemed to hold its breath.')
  })

  it('rejects broad automatic revisions with a preservation guard', () => {
    expect(validateAutomaticRevision({ original: 'A'.repeat(100), revised: 'B'.repeat(600), flaggedText: 'A' })).toMatchObject({ valid: false })
    expect(validateAutomaticRevision({ original: 'The room waited.', revised: 'The room waited.', flaggedText: 'waited' })).toMatchObject({ valid: false, reason: 'unchanged' })
    expect(validateAutomaticRevision({ original: 'The room waited.', revised: 'The room watched.', flaggedText: 'waited' })).toMatchObject({ valid: true })
  })

  it('calculates perplexity from token log probabilities without treating it as authorship evidence', () => {
    expect(calculatePerplexity([Math.log(0.5), Math.log(0.5)])).toBe(2)
    expect(calculatePerplexity([])).toBeNull()
    expect(calculatePerplexity([-1, Number.NaN])).toBeCloseTo(Math.E)
  })
})
