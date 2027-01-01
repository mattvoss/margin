/**
 * Concrete Writing Loop filesystem/context layer.
 *
 * - Artifact type detection from path/frontmatter.
 * - `.work/` accessor: drafts, snapshots, notes, handback — all under
 *   `<workspace>/.work/<loopId>/`.
 * - Per-role isolation: blind roles receive only clean prose; critic/writer
 *   receive full context. Role tools are scoped by the executor.
 */
import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { cleanRead } from '../../lib/skills/cleanRead'
import type { LoopToolDeps } from './tools.server'
import type { LoopFs, ArtifactType } from './types'

export const WORK_ROOT = '.work'
export const DRAFTS_ROOT = 'drafts'
export const LOOPS_ROOT = 'loops'

export function workspaceRelative(workspaceDir: string, abs: string): string {
  return relative(resolve(workspaceDir), abs)
}

/** Detect artifact type from path/frontmatter; matches plan §8.1. */
export function detectArtifactType(relPath: string, frontmatter: Record<string, string> = {}): ArtifactType {
  const kind = (frontmatter.type ?? frontmatter.doc_type ?? '').toLowerCase()
  if (kind === 'chapter' || kind === 'outline' || kind === 'premise' || kind === 'world') return kind as ArtifactType
  if (kind === 'nonfiction' || kind === 'article' || kind === 'docs' || kind === 'readme') return 'nonfiction'
  const parts = relPath.toLowerCase().split('/')
  const stem = relPath.replace(/.*\//, '').replace(/\.[^/.]+$/, '')
  if (parts.includes('chapters') || /^chapter[-_ ]?\d/i.test(stem)) return 'chapter'
  if (kind === 'world' || parts.includes('world') || parts.includes('lore')) return 'world'
  if (parts.includes('characters')) return 'world' // character doc reviewed like world docs
  if (parts.includes('plans') || parts.includes('notes') || /^pitch|^premise|outline/i.test(stem)) return 'outline'
  return 'nonfiction'
}

export function draftRelPathFor(sourceRelPath: string): string {
  return sourceRelPath
}

export interface LoopFsInput {
  workspaceDir: string
  loopId: string
  sourceRelPath: string
  /** Base snapshot text (the live file at loop start) for hashing. */
  baseSourceText: string
}

/** Build the concrete `LoopFs` for a loop, confined to `.work/<loopId>/`. */
export function createLoopFs(input: LoopFsInput, draftsRootText: { get: (rel: string) => string; set: (rel: string, text: string) => void }): LoopFs {
  const draftRoot = resolve(input.workspaceDir, WORK_ROOT, DRAFTS_ROOT, input.loopId)
  const loopRoot = resolve(input.workspaceDir, WORK_ROOT, LOOPS_ROOT, input.loopId)
  const snapshotAbs = (round: number, rel: string) => resolve(loopRoot, 'snapshots', `round-${round}`, rel)
  const assertWithin = (base: string, target: string, label: string) => {
    const resolvedTarget = resolve(base, target)
    if (resolvedTarget !== base && !resolvedTarget.startsWith(base + '/')) {
      throw new Error(`${label} escapes the loop working directory.`)
    }
    return resolvedTarget
  }

  return {
    ensureWorkDirs: async () => {
      await mkdir(dirname(assertWithin(draftRoot, input.sourceRelPath, 'Draft path')), { recursive: true })
      await mkdir(loopRoot, { recursive: true })
      await mkdir(dirname(snapshotAbs(1, input.sourceRelPath)), { recursive: true })
    },
    draftPathFor: (rel) => assertWithin(draftRoot, rel, 'Draft path'),
    readDraft: async (rel) => {
      assertWithin(draftRoot, rel, 'Draft path')
      return draftsRootText.get(rel)
    },
    writeDraft: async (rel, text) => {
      const abs = assertWithin(draftRoot, rel, 'Draft path')
      await mkdir(dirname(abs), { recursive: true })
      await writeFile(abs, text, 'utf8')
      draftsRootText.set(rel, text)
    },
    snapshotDraft: async (rel, round) => {
      const text = draftsRootText.get(rel)
      const hash = contentHash(contentToSnapshot(text))
      const path = assertWithin(loopRoot, join('snapshots', `round-${round}`, rel), 'Snapshot path')
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, text, 'utf8')
      return { path: relative(input.workspaceDir, path), hash, text }
    },
    readSource: async () => input.baseSourceText,
    sourceHash: async () => contentHash(input.baseSourceText),
  }
}

/** Snapshot content is the draft text as-is (clean read is produced on demand
 * for blind readers, not persisted to the snapshot). */
function contentToSnapshot(text: string): string {
  return text
}

export function contentHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Clean-read the current draft version for a blind reviewer. */
export function cleanDraftForBlind(sourceRelPath: string, draftText: string, mode: 'prose' | 'focus' = 'prose'): string {
  void sourceRelPath
  return cleanRead(draftText, { mode })
}

/** Build the `LoopToolDeps` for tool construction. */
export function loopToolDeps(input: LoopFsInput, draftText: string): LoopToolDeps {
  return {
    workspaceDir: input.workspaceDir,
    loopId: input.loopId,
    sourceRelPath: input.sourceRelPath,
    artifactType: detectArtifactType(input.sourceRelPath),
    draftText,
    snapshotText: draftText,
  }
}

export type { ArtifactType }
