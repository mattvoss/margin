/**
 * Zod schemas for the structured results the writing-loop role agents must emit,
 * plus the handback contract. Agents are instructed to return JSON matching
 * these shapes; the orchestrator validates and repairs/falls back when parsing
 * fails.
 */
import { z } from 'zod'

export const FindingSchema = z.object({
  quote: z.string().optional(),
  defect: z.string(),
  consequence: z.string().optional(),
  options: z.array(z.string()).optional(),
  severity: z.enum(['note', 'warning', 'error']).default('warning'),
})

export const ReviewReportSchema = z.object({
  role: z.string(),
  blind: z.boolean().optional(),
  verdict: z.string().optional(),
  summary: z.string().optional(),
  findings: z.array(FindingSchema).default([]),
  stopCondition: z.enum(['no_improvement', 'taste_only', 'proceed']).optional(),
  needsInput: z
    .object({ question: z.string(), options: z.array(z.string()).optional() })
    .optional(),
})

export const CharacterSimReportSchema = z.object({
  role: z.literal('character-sim'),
  stiffOrPlotForced: z.array(z.string()).optional(),
  knowledgeLeak: z.array(z.string()).optional(),
  notes: z.string().optional(),
})

export const HandbackSchema = z.object({
  artifactPath: z.string(),
  artifactType: z.string(),
  draftPath: z.string(),
  sourceHash: z.string().optional(),
  modelRefs: z.record(z.string(), z.string()).optional(),
  handbackAt: z.string().optional(),
  stoppingReason: z.enum(['taste_only', 'round_cap', 'no_improvement', 'author_decision', 'cancelled', 'error', 'needs_input', 'invalid_draft']),
  roundsCompleted: z.number().int().nonnegative(),
  coverage: z
    .array(
      z.object({
        round: z.number().int(),
        roles: z.array(z.string()),
         models: z.record(z.string(), z.string()).optional(),
      }),
    )
    .optional(),
  changesByRound: z.array(z.string()).optional(),
  openDefects: z.array(FindingSchema).optional(),
  authorDecisions: z
    .array(z.object({ question: z.string(), options: z.array(z.string()) }))
    .optional(),
  needsInput: z.object({ question: z.string(), options: z.array(z.string()).default([]), blocking: z.boolean().default(true) }).optional(),
  proposedCanonUpdates: z.array(z.object({ path: z.string(), change: z.string() })).optional(),
  proposedNotes: z.array(z.object({ path: z.string(), content: z.string() })).optional(),
  proposedKbMetricUpdates: z.array(z.object({ path: z.string(), change: z.string() })).optional(),
  /** Final proposed draft text, persisted so it remains viewable after accept or
   * reject removes the working draft tree. */
  proposedDraft: z.string().optional(),
})

export type ReviewReport = z.infer<typeof ReviewReportSchema>
export type Finding = z.infer<typeof FindingSchema>
export type CharacterSimReport = z.infer<typeof CharacterSimReportSchema>
export type Handback = z.infer<typeof HandbackSchema>

export interface NeedsInputResult {
  question: string
  options: string[]
  blocking: boolean
}

/** The outcome an orchestrator expects from a single role/agent run. */
export interface RoleRunResult {
  role: string
  ok: boolean
  report?: ReviewReport
  /** For the writer role: the produced/repaired draft text. */
  draft?: string
  needsInput?: NeedsInputResult
  error?: string
}
