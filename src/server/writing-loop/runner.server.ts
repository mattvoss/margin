/**
 * Loop runner: wires the engine to the real store/scheduler/deps and drives
 * startup recovery. The LLM is injected (production supplies `generateText`),
 * keeping all logic here testable with a fake model.
 */
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { WritingLoopEngine, type LoopOutcome } from './engine.server'
import { createRoleExecutor, type LlmFn } from './agents.server'
import { loopTools, type LoopToolDeps } from './tools.server'
import { createLoopFs, contentHash, detectArtifactType } from './context.server'
import { loadSimplePrompt } from '../assist.server'
import type { LoopJob } from './loop-store.server'
import type { EngineDeps } from './engine.server'
import type { RoleExecutor } from './types'

export interface RunnerDeps {
  workspaceDir: string
  promptDir?: string
  llm: LlmFn
  modelRef(role: string): string | undefined
  store: EngineDeps['store']
}

/** In-memory draft holder so the engine and tools see the same version. */
class DraftState {
  private map = new Map<string, string>()
  get(rel: string) { return this.map.get(rel) ?? '' }
  set(rel: string, text: string) { this.map.set(rel, text) }
}

class RunnerAbortRegistry {
  private readonly controllers = new Map<string, AbortController>()

  get(jobId: string): AbortController {
    const existing = this.controllers.get(jobId)
    if (existing) return existing
    const controller = new AbortController()
    this.controllers.set(jobId, controller)
    return controller
  }

  release(jobId: string): void {
    this.controllers.delete(jobId)
  }
}

/** Read + hash the live source at loop start. */
async function loadSource(workspaceDir: string, relPath: string): Promise<{ text: string; hash: string }> {
  const text = await readFile(resolve(workspaceDir, relPath), 'utf8')
  return { text, hash: contentHash(text) }
}

export class LoopRunner {
  private deps: RunnerDeps
  private readonly abortRegistry = new RunnerAbortRegistry()
  constructor(deps: RunnerDeps) {
    this.deps = deps
  }

  async runJob(job: LoopJob, signal?: AbortSignal): Promise<LoopOutcome> {
    const controller = this.abortRegistry.get(job.id)
    const abortFromCaller = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', abortFromCaller, { once: true })

    try {
    const src = await loadSource(this.deps.workspaceDir, job.artifactPath)
    const drafts = new DraftState()
    drafts.set(job.artifactPath, src.text)
    const fs = createLoopFs(
      { workspaceDir: this.deps.workspaceDir, loopId: job.id, sourceRelPath: job.artifactPath, baseSourceText: src.text },
      drafts,
    )
    const toolDeps: LoopToolDeps = {
      workspaceDir: this.deps.workspaceDir,
      loopId: job.id,
      sourceRelPath: job.artifactPath,
      artifactType: detectArtifactType(job.artifactPath),
      draftText: src.text,
      snapshotText: src.text,
    }
    const tools = loopTools(toolDeps)
    const executor: RoleExecutor = createRoleExecutor({
      llm: this.deps.llm,
      rolePrompt: (file) => loadSimplePrompt(file, this.deps.promptDir),
      toolsForRole: () => tools as unknown as Record<string, unknown>,
      modelRef: this.deps.modelRef,
    })

    const engineDeps: EngineDeps = {
      store: this.deps.store,
      fs,
      executor,
      brief: parseBrief(job),
      roundCap: job.roundCap,
      artifactType: detectArtifactType(job.artifactPath),
      sourceRelPath: job.artifactPath,
      nowIso: () => new Date().toISOString(),
      onHandback: async (handback) => {
        await writeHandback(this.deps.workspaceDir, job.id, drafts.get(job.artifactPath), handback)
      },
      recordVersion: async (v) => {
        void v
      },
    }
    const engine = new WritingLoopEngine(engineDeps)
    return await engine.run(job.id, controller.signal)
    } finally {
      signal?.removeEventListener('abort', abortFromCaller)
      this.abortRegistry.release(job.id)
    }
  }

  /** Recover jobs selected by the service/store during startup. */
  async recover(jobs: LoopJob[], claimAndRun: (job: LoopJob) => Promise<void>): Promise<void> {
    for (const job of jobs) {
      try {
        await claimAndRun(job)
      } catch (e) {
        void this.deps.store.transitionJob({ id: job.id, from: job.status, to: 'failed', set: { stop_reason: `recovery_error: ${e instanceof Error ? e.message : String(e)}` } })
      }
    }
  }
}

function parseBrief(job: LoopJob): EngineDeps['brief'] {
  let fixed = job.fixed
  let open = job.open
  let targetReader = job.targetReader
  if (job.configJson) {
    try {
      const cfg = JSON.parse(job.configJson)
      fixed = cfg.fixed ?? fixed
      open = cfg.open ?? open
      targetReader = cfg.targetReader ?? targetReader
    } catch {
      // keep stored values
    }
  }
  return { fixed, open, targetReader }
}

async function writeHandback(workspaceDir: string, loopId: string, draftText: string, handback: import('./schemas').Handback): Promise<void> {
  const dir = resolve(workspaceDir, '.work', 'loops', loopId)
  await mkdir(dir, { recursive: true })
  await writeFile(resolve(dir, 'handback.json'), JSON.stringify(handback, null, 2), 'utf8')
  const md = `# Writing Loop Handback\n\n- **Stop reason:** ${handback.stoppingReason}\n- **Rounds:** ${handback.roundsCompleted}\n- **Draft:** ${handback.draftPath}\n\n## Open defects\n${(handback.openDefects ?? []).map((d) => `- ${d.defect}${d.consequence ? ` → ${d.consequence}` : ''}`).join('\n') || '(none)'}\n`
  await writeFile(resolve(dir, 'handback.md'), md, 'utf8')
  if (draftText) await writeFile(resolve(workspaceDir, '.work', 'drafts', loopId, handback.artifactPath), draftText, 'utf8')
}

export type { LoopJob }

