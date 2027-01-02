import { describe, it, expect } from 'vitest'
import { contentHash, mergeDraftIntoSource, applyAccept, applyReject, assertDraftAcceptable } from './accept.server'

const BASE = 'Alpha paragraph.\n\nBeta paragraph.\n\nGamma paragraph.\n'
const AI = 'Alpha rewritten.\n\nBeta paragraph.\n\nGamma paragraph.\n\nDelta added.\n'
const USER = 'Alpha paragraph.\n\nBeta edited by user.\n\nGamma paragraph.\n'

describe('contentHash', () => {
  it('is a stable sha256 hex', () => {
    expect(contentHash('x')).toBe(contentHash('x'))
    expect(contentHash('x')).not.toBe(contentHash('y'))
    expect(contentHash('x')).toHaveLength(64)
  })
})

describe('assertDraftAcceptable', () => {
  it('rejects an empty draft', () => {
    expect(() => assertDraftAcceptable(BASE, '')).toThrow(/draft_invalid.*empty/)
    expect(() => assertDraftAcceptable(BASE, '   \n  ')).toThrow(/draft_invalid.*empty/)
  })

  it('rejects a draft that deletes most of the source', () => {
    // A single short line relative to a long base.
    expect(() => assertDraftAcceptable(BASE, 'tiny')).toThrow(/draft_invalid/)
  })

  it('rejects a draft with leftover report JSON markers', () => {
    expect(() => assertDraftAcceptable(BASE, '```json\n{"role":"writer","stopCondition":"proceed"}\n```')).toThrow(/draft_invalid.*report JSON/)
  })

  it('accepts a normal draft that preserves most content', () => {
    expect(() => assertDraftAcceptable(BASE, AI)).not.toThrow()
  })

  it('applies a floor so very short sources are not rejected', () => {
    expect(() => assertDraftAcceptable('hi', 'A short draft.')).not.toThrow()
  })
})

describe('mergeDraftIntoSource', () => {
  it('preserves user-side edits and applies AI-only edits (no conflicts)', () => {
    const merged = mergeDraftIntoSource(BASE, AI, USER)
    // AI rewrote Alpha (AI-only) -> taken; user edited Beta (user-only) -> kept;
    // Delta added (AI-only insert) -> taken.
    const text = applyAccept(merged, false)
    expect(text).toContain('Alpha rewritten.')
    expect(text).toContain('Beta edited by user.')
    expect(text).toContain('Delta added.')
    expect(merged.conflicts).toBe(0)
  })

  it('reports conflicts when both sides edit the same paragraph', () => {
    const aiConflict = 'Alpha rewritten.\n\nBeta AI changed.\n\nGamma paragraph.\n'
    const merged = mergeDraftIntoSource(BASE, aiConflict, USER)
    expect(merged.conflicts).toBeGreaterThanOrEqual(1)
    expect(applyAccept(merged)).toContain('conflict(s) require resolution')
  })

  it('reject drops AI edits and keeps base', () => {
    const rejected = applyReject(BASE, AI)
    expect(rejected).not.toContain('Alpha rewritten.')
    expect(rejected).not.toContain('Delta added.')
    expect(rejected).toContain('Beta paragraph.')
  })
})
