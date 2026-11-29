import { describe, expect, it } from 'vitest'
import { parseWritingModelReview } from './writing-evaluation.server'

const criteria = [
  'instruction_adherence',
  'continuity',
  'character_consistency',
  'plan_coverage',
  'pov_tense_voice',
  'prose_clarity',
].map((id) => ({
  id,
  score: 3,
  confidence: 'insufficient_context',
  rationale: 'The supplied context is limited.',
}))

describe('evaluator clarification-needed metadata', () => {
  it('parses advisory missing-context metadata without turning it into a pause', () => {
    const review = parseWritingModelReview(JSON.stringify({
      summary: 'The passage can be reviewed provisionally.',
      criteria,
      findings: [],
      clarification_needed: {
        needed: true,
        reason: 'The intended resolution is not specified.',
        missing: ['The intended resolution'],
      },
    }))

    expect(review.clarification_needed).toEqual({
      needed: true,
      reason: 'The intended resolution is not specified.',
      missing: ['The intended resolution'],
    })
  })

  it('omits unbounded or malformed optional clarification metadata', () => {
    const diagnostics: Array<{ type: string; [key: string]: unknown }> = []
    const review = parseWritingModelReview(JSON.stringify({
      summary: 'Review.',
      criteria,
      findings: [],
      clarification_needed: { needed: true, reason: '', missing: [] },
    }), (diagnostic) => diagnostics.push(diagnostic))

    expect(review.clarification_needed).toBeUndefined()
    expect(diagnostics[0]).toMatchObject({ type: 'invalid_clarification_metadata' })
  })

  it('omits malformed optional clarification metadata and reports its bounded shape', () => {
    const diagnostics: Array<{ type: string; [key: string]: unknown }> = []
    const review = parseWritingModelReview(JSON.stringify({
      summary: 'Review.',
      criteria,
      findings: [],
      clarification_needed: { needed: false },
    }), (diagnostic) => diagnostics.push(diagnostic))

    expect(review.clarification_needed).toBeUndefined()
    expect(diagnostics).toEqual([
      expect.objectContaining({
        type: 'invalid_clarification_metadata',
        valueType: 'object',
        keys: ['needed'],
        neededType: 'boolean',
        neededValue: 'false',
      }),
    ])
  })
})
