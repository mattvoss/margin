import { describe, it, expect } from 'vitest'
import { contentHash, mergeDraftIntoSource, applyAccept, applyReject } from './accept.server'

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
