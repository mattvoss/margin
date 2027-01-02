/** Shared types for the Writing Loop engine. The engine is fully dependency-
 * injected so Phase 5 tests can run with fake executors/filesystems instead of
 * real models. Production wiring lives next to the routes. */
import type { ArtifactType } from './loop-store.server'
import type { Finding, RoleRunResult } from './schemas'

export type { ArtifactType }

export interface LoopSnapshot {
  path: string
  hash: string
  text: string
}

/** Filesystem surface the engine uses; all writes stay inside `.work/`. */
export interface LoopFs {
  ensureWorkDirs(): Promise<void>
  /** Absolute path to the draft file mirroring the source's workspace-relative path. */
  draftPathFor(sourceRelPath: string): string
  readDraft(sourceRelPath: string): Promise<string>
  writeDraft(sourceRelPath: string, text: string): Promise<void>
  /** Snapshot a draft version (copy + hash) for a review round. */
  snapshotDraft(sourceRelPath: string, round: number): Promise<LoopSnapshot>
  readSource(): Promise<string>
  sourceHash(): Promise<string>
}

export interface ToolEvent {
  callId: string
  toolName: string
  status: 'running' | 'done' | 'error'
  argsSummary?: string
  error?: string
}

export interface RoleInput {
  role: string
  artifactType: ArtifactType
  brief: { goal?: string; fixed: string; open: string; targetReader: string; resumeAnswer?: string; sourcePath?: string }
  draftText?: string
  snapshot?: LoopSnapshot
  findings?: Finding[]
  blind: boolean
  spawnId?: string
  round?: number
  onToolEvent?: (event: ToolEvent) => void
}

export interface RoleExecutor {
  run(input: RoleInput, signal?: AbortSignal): Promise<RoleRunResult>
}

export interface LoopDeps {
  store: {
    transitionJob(t: { id: string; from: string; to: string; set?: Record<string, unknown>; now?: string }): Promise<boolean>
    appendEvent(loopId: string, type: string, payload: Record<string, unknown>): Promise<number>
    recordSpawn(spawn: Record<string, unknown>): Promise<void>
    recordFinding(finding: Record<string, unknown>): Promise<void>
    recordAttempt(attempt: Record<string, unknown>): Promise<void>
  }
  fs: LoopFs
  executor: RoleExecutor
  brief: RoleInput['brief']
  roundCap: number
  artifactType: ArtifactType
  sourceRelPath: string
  nowIso: () => string
}
