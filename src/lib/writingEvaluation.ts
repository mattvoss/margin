import { z } from 'zod'

export const writingEvaluationCriteria = [
  'instruction_adherence',
  'continuity',
  'character_consistency',
  'plan_coverage',
  'pov_tense_voice',
  'prose_clarity',
] as const

export const writingEvaluationCriterionSchema = z.object({
  id: z.enum(writingEvaluationCriteria),
  score: z.number().int().min(1).max(5),
  confidence: z.enum(['supported', 'limited', 'insufficient_context']),
  rationale: z.string().trim().min(1).max(500),
  evidence: z.string().max(500).optional(),
})

export const writingEvaluationFindingSchema = z.object({
  severity: z.enum(['note', 'warning']),
  criterion: z.enum(writingEvaluationCriteria),
  message: z.string().trim().min(1).max(500),
  evidence: z.string().max(500).optional(),
  suggestion: z.string().max(500).optional(),
})

export const writingEvaluationClarificationSchema = z.object({
  needed: z.literal(true),
  reason: z.string().trim().min(1).max(500),
  missing: z.array(z.string().trim().min(1).max(200)).min(1).max(4),
})

export const writingModelReviewSchema = z.object({
  summary: z.string().trim().min(1).max(1000),
  criteria: z.array(writingEvaluationCriterionSchema).length(writingEvaluationCriteria.length),
  findings: z.array(writingEvaluationFindingSchema).max(8),
  clarification_needed: writingEvaluationClarificationSchema.optional(),
})

export const writingDeterministicCheckSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  status: z.enum(['pass', 'warning', 'fail']),
  detail: z.string().min(1).max(500),
  evidence: z.string().max(500).optional(),
})

export const writingPredictablePatternSpanSchema = z.object({
  sentence: z.string().trim().min(1).max(500),
  sentenceIndex: z.number().int().nonnegative().max(2000).optional(),
  signal: z.enum(['repetition', 'uniform_rhythm', 'common_phrase', 'low_perplexity', 'low_variance_window', 'adjacent_low_block', 'low_density']),
  detail: z.string().trim().min(1).max(300),
})

export const writingPredictablePatternTokenSpanSchema = z.object({
  text: z.string().trim().min(1).max(500),
  sentence: z.string().trim().min(1).max(500),
  sentenceIndex: z.number().int().nonnegative().max(2000),
  tokenStart: z.number().int().nonnegative().max(100_000),
  tokenEnd: z.number().int().gt(0).max(100_000),
  contentTokenCount: z.number().int().positive().max(100_000),
  meanLogprob: z.number().finite().max(0),
  threshold: z.number().finite().max(0),
  thresholdBasis: z.string().trim().min(1).max(160),
  confidence: z.enum(['low', 'medium', 'high']),
})

export const writingPredictablePatternDistributionSchema = z.object({
  meanEntropy: z.number().nonnegative().finite(),
  meanTopProbability: z.number().min(0).max(1).finite(),
  tokenCount: z.number().int().nonnegative().max(100_000),
  detail: z.string().min(1).max(300),
})

export const writingSentenceScoreSchema = z.object({
  index: z.number().int().nonnegative().max(2000),
  sentence: z.string().trim().min(1).max(500),
  tokenCount: z.number().int().nonnegative().max(100_000),
  perplexity: z.number().positive().finite().nullable(),
  signals: z.array(z.enum(['low_perplexity', 'low_variance_window', 'adjacent_low_block', 'low_density', 'repetition', 'uniform_rhythm'])).max(6),
  confidence: z.enum(['low', 'medium', 'high']),
  excluded: z.object({ reason: z.string().trim().min(1).max(160) }).optional(),
})

export const writingPredictablePatternWindowSchema = z.object({
  startSentence: z.number().int().nonnegative().max(2000),
  endSentence: z.number().int().nonnegative().max(2000),
  standardDeviation: z.number().nonnegative().finite().max(1_000_000),
  lowDensity: z.number().min(0).max(1),
  signals: z.array(z.string().trim().min(1).max(80)).max(6),
})

export const writingPredictablePatternSchema = z.object({
  version: z.literal(1),
  method: z.literal('bounded_local_pattern_diagnostic'),
  disclaimer: z.literal('This is a predictable-pattern diagnostic, not AI-authorship detection or a literary-quality score.'),
  sentenceCount: z.number().int().nonnegative().max(2000),
  predictableSentenceCount: z.number().int().nonnegative().max(2000),
  density: z.number().min(0).max(1),
  spans: z.array(writingPredictablePatternSpanSchema).max(12),
  tokenSpans: z.array(writingPredictablePatternTokenSpanSchema).max(12).optional(),
  sentenceScores: z.array(writingSentenceScoreSchema).max(2000).optional(),
  windows: z.array(writingPredictablePatternWindowSchema).max(100).optional(),
  targetDensity: z.number().min(0).max(1).optional(),
  flaggedDensity: z.number().min(0).max(1).optional(),
  perplexity: z.object({
    status: z.enum(['available', 'unavailable']),
    scoreSource: z.enum(['original_generation', 'fresh_revision', 'unavailable']).optional(),
    mean: z.number().positive().finite().optional(),
    tokenCount: z.number().int().nonnegative().max(100_000).optional(),
    detail: z.string().min(1).max(300),
  }).optional(),
  distribution: writingPredictablePatternDistributionSchema.optional(),
})

export const englishStyleCheckSchema = z.object({
  id: z.enum(['sentence_length', 'sentence_length_variance', 'paragraph_length', 'word_repetition', 'sentence_starter_repetition', 'dialogue_ratio', 'dialogue_tag_usage', 'quote_style', 'adverb_usage', 'passive_voice_signal', 'fragment_density']),
  label: z.string().min(1).max(120),
  status: z.enum(['pass', 'warning', 'not_applicable']),
  detail: z.string().min(1).max(500),
  evidence: z.array(z.string().max(500)).max(12).optional(),
  count: z.number().int().nonnegative().max(2000).optional(),
  threshold: z.number().nonnegative().max(100000).optional(),
})

export const englishStyleCheckResultSchema = z.object({
  version: z.literal(1),
  language: z.literal('en'),
  disclaimer: z.string().min(1).max(300),
  checks: z.array(englishStyleCheckSchema).max(20),
  warnings: z.number().int().nonnegative().max(20),
})

export const writingEvaluationResultSchema = z.object({
  version: z.literal(1),
  deterministicChecks: z.array(writingDeterministicCheckSchema).max(12),
  modelReview: writingModelReviewSchema.nullable(),
  predictablePattern: writingPredictablePatternSchema.nullable().optional(),
  styleChecks: englishStyleCheckResultSchema.nullable().optional(),
})

export const writingEvaluationRecordSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('complete'), result: writingEvaluationResultSchema }),
  z.object({ status: z.literal('failed'), message: z.string().min(1).max(300) }),
  z.object({ status: z.literal('skipped'), reason: z.string().min(1).max(120) }),
])

export type WritingEvaluationCriterion = z.infer<typeof writingEvaluationCriterionSchema>
export type WritingEvaluationFinding = z.infer<typeof writingEvaluationFindingSchema>
export type WritingModelReview = z.infer<typeof writingModelReviewSchema>
export type WritingEvaluationClarification = z.infer<typeof writingEvaluationClarificationSchema>
export type WritingDeterministicCheck = z.infer<typeof writingDeterministicCheckSchema>
export type WritingPredictablePattern = z.infer<typeof writingPredictablePatternSchema>
export type WritingPredictablePatternTokenSpan = z.infer<typeof writingPredictablePatternTokenSpanSchema>
export type WritingPredictablePatternDistribution = z.infer<typeof writingPredictablePatternDistributionSchema>
export type WritingSentenceScore = z.infer<typeof writingSentenceScoreSchema>
export type EnglishStyleCheck = z.infer<typeof englishStyleCheckSchema>
export type EnglishStyleCheckResult = z.infer<typeof englishStyleCheckResultSchema>
export type WritingEvaluationResult = z.infer<typeof writingEvaluationResultSchema>
export type WritingEvaluationRecord = z.infer<typeof writingEvaluationRecordSchema>
