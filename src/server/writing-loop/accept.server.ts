/**
 * Draft acceptance: three-way merge draft → real document, preserving the
 * author's concurrent edits since the loop started. Reuses the paragraph
 * three-way merge already used for harness runs so the logic is shared and
 * consistent.
 */
import { threeWayMerge, splitParas, opcodes } from '../../lib/applyHarnessResult'
import type { MergeResult } from '../../lib/applyHarnessResult'
import { createHash } from 'node:crypto'

export interface AcceptResult {
  merged: string[]
  conflicts: number
  hunks: Array<{ baseStart: number; baseEnd: number; aiStart: number; aiEnd: number; currentStart: number; currentEnd: number }>
}

/** Hash identical to the one used by the loop store for `source_hash`. */
export function contentHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

const MIN_ACCEPT_DRAFT_SHARE = 0.5

/**
 * Validate a draft before accepting it into the real document. Throws when the
 * draft is empty or deletes most of the base content (which would silently
 * wipe the author's prose), so the UI can surface a clear error instead.
 */
export function assertDraftAcceptable(baseContent: string, draftContent: string): void {
  const trimmed = draftContent.trim()
  if (trimmed === '') {
    throw new Error('draft_invalid: the draft is empty')
  }

  // Reject leftover report JSON markers that should have been stripped from
  // the writer's output. This catches malformed drafts where the report leaked
  // into the draft file.
  if (trimmed.includes('"role"') && trimmed.includes('"stopCondition"')) {
    throw new Error('draft_invalid: the draft contains report JSON markers')
  }

  const baseTrimmed = baseContent.trim()
  if (baseTrimmed.length > 0) {
    const minLen = Math.min(
      Math.ceil(baseTrimmed.length * MIN_ACCEPT_DRAFT_SHARE),
      Math.max(baseTrimmed.length - 500, 50),
    )
    if (trimmed.length < minLen) {
      throw new Error(`draft_invalid: the draft (${trimmed.length} chars) deletes most of the source (${baseTrimmed.length} chars)`)
    }
  }
}

/**
 * Merge a draft (produced from `baseContent`) into `currentSource` (the real
 * file as it is now). Returns the merged paragraphs, conflict count, and
 * paragraph-level hunks describing the AI-owned ranges (for highlighting).
 *
 * Throws only on programmer error; content mismatches are reported as conflicts,
 * not thrown — the author picks.
 */
export function mergeDraftIntoSource(
  baseContent: string,
  draftContent: string,
  currentSource: string,
): AcceptResult {
  assertDraftAcceptable(baseContent, draftContent)
  const base = splitParas(baseContent)
  const ai = splitParas(draftContent)
  const current = splitParas(currentSource)
  const { merged, conflicts, aiChangedIdx }: MergeResult = threeWayMerge(base, ai, current)

  // Hunks = contiguous AI-owned paragraph ranges (aiChangedIdx), expressed as
  // base-relative spans via the ai-side opcodes for reviewer context.
  const aiOps = opcodes(base, ai).filter((o) => o.tag !== 'equal')
  const hunks: AcceptResult['hunks'] = []
  for (const o of aiOps) {
    hunks.push({
      baseStart: o.i1,
      baseEnd: o.i2,
      aiStart: o.j1,
      aiEnd: o.j2,
      currentStart: -1,
      currentEnd: -1,
    })
  }

  return { merged, conflicts, hunks: hunks.length ? hunks : mergeHunksFromChanged(merged, aiChangedIdx) }
}

function mergeHunksFromChanged(merged: string[], aiChangedIdx: Set<number>): AcceptResult['hunks'] {
  const sorted = [...aiChangedIdx].sort((a, b) => a - b)
  const hunks: AcceptResult['hunks'] = []
  for (const idx of sorted) {
    const last = hunks[hunks.length - 1]
    if (last && idx === last.currentEnd + 1) {
      // extend the current-range cursor (no base/ai mapping available here)
      last.currentEnd = idx + 1
      last.aiEnd = idx + 1
    } else {
      hunks.push({ baseStart: -1, baseEnd: -1, aiStart: idx, aiEnd: idx + 1, currentStart: idx, currentEnd: idx + 1 })
    }
  }
  void merged
  return hunks
}

/**
 * Produce accept/reject decision helpers. `applyAccept` returns the merged
 * text (or conflict markers if you want to surface them). This module does not
 * write files — the caller (route/UI) persists the result.
 */
export function applyAccept(merge: AcceptResult, conflictMarker = true): string {
  if (merge.conflicts === 0) return merge.merged.join('\n\n')
  // With conflicts, the three-way merge already kept the user's paragraphs for
  // overlapping ranges; re-emit with a conflict note. Consumers can render
  // hunks for manual resolution.
  if (conflictMarker) return `<!-- ${merge.conflicts} conflict(s) require resolution -->\n` + merge.merged.join('\n\n')
  return merge.merged.join('\n\n')
}

export function applyReject(baseContent: string, draftContent: string): string {
  const base = splitParas(baseContent)
  const ai = splitParas(draftContent)
  const aiOps = opcodes(base, ai).filter((o) => o.tag !== 'equal')
  const removed: boolean[] = Array(ai.length).fill(false)
  for (const o of aiOps) for (let i = o.j1; i < o.j2; i++) removed[i] = true
  return ai.filter((_, i) => !removed[i]).join('\n\n')
}
