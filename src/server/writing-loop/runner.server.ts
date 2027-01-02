/**
 * Loop runner: wires the engine to the real store/scheduler/deps and drives
 * startup recovery. The LLM is injected (production supplies `generateText`),
 * keeping all logic here testable with a fake model.
 */
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { WritingLoopEngine, type LoopOutcome } from './engine.server'
import { createRoleExecutor, type LlmFn } from './agents.server'
import { loopToolsWithRag, type LoopToolDeps } from './tools.server'
import { createLoopFs, contentHash } from './context.server'
import { currentChapterNumber } from '../rag-index.server'
import type { RagQueryPlannerEndpoint } from '../rag-search-agent.server'
import type { RagToolContext } from '../rag-tool.server'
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
  /**
   * RAG context exposed to the writer as `search_workspace_memory`.
   * Optional; the loop only builds it for chapter artifacts when RAG is enabled.
   */
  rag?: { config: RagConfig; plannerEndpoint?: RagQueryPlannerEndpoint } | undefined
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

/** Build the critic/tool set without the temporal search tool. The writer keeps
 * it; reviewer and blind roles do not see workspace-search memory. */
function stripRagTools(tools: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(tools)) {
    if (key === 'search_workspace_memory') continue
    out[key] = value
  }
  return out
}

/** Build the RAG context for a chapter artifact, or `undefined` for non-chapter
 * artifacts or when RAG is disabled. The chapter anchor is derived from the
 * document being processed, never the editor's active file. */
export function buildRagContext(deps: RunnerDeps, job: LoopJob, source: { text: string }): RagToolContext | undefined {
  if (!deps.rag || job.artifactType !== 'chapter') return undefined
  return {
    workspaceDir: deps.workspaceDir,
    config: deps.rag.config,
    currentChapter: currentChapterNumber(job.artifactPath, source.text),
    profile: 'continuity',
    searchBudget: { calls: 0, results: 0 },
    plannerEndpoint: deps.rag.plannerEndpoint,
  }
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

    // The temporal search tool is offered only to the writer, only for chapter
    // artifacts, and only when RAG is enabled. The chapter anchor comes from the
    // document being processed, never the editor's active file. The shared budget
    // inside ragContext covers all writer calls in this job.
    const ragContext = buildRagContext(this.deps, job, src)

    const toolDeps: LoopToolDeps = {
      workspaceDir: this.deps.workspaceDir,
      loopId: job.id,
      sourceRelPath: job.artifactPath,
      artifactType: job.artifactType,
      draftText: src.text,
      snapshotText: src.text,
      rag: ragContext,
    }
    const tools = loopToolsWithRag(toolDeps)
    const executor: RoleExecutor = createRoleExecutor({
      llm: this.deps.llm,
      rolePrompt: (file) => loadSimplePrompt(file, this.deps.promptDir),
      // Only the writer role receives the temporal search tool.
      toolsForRole: (role) => role === 'writer'
        ? (tools as unknown as Record<string, unknown>)
        : (stripRagTools(tools) as unknown as Record<string, unknown>),
      modelRef: (role) => job.modelRefs?.[role] || this.deps.modelRef(role),
    })

    const engineDeps: EngineDeps = {
      store: this.deps.store,
      fs,
      executor,
      brief: { ...parseBrief(job), ...resumeBrief(job) },
      roundCap: job.roundCap,
      artifactType: job.artifactType,
      sourceRelPath: job.artifactPath,
      nowIso: () => new Date().toISOString(),
      onHandback: async (handback) => {
        await writeHandback(this.deps.workspaceDir, job.id, drafts.get(job.artifactPath), { ...handback, sourceHash: job.sourceHash, modelRefs: job.modelRefs })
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
  return { goal: job.brief, fixed, open, targetReader, sourcePath: job.artifactPath }
}

function resumeBrief(job: LoopJob): { resumeAnswer?: string } {
  if (!job.configJson) return {}
  try {
    const value: unknown = JSON.parse(job.configJson)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const config = value as Record<string, unknown>
    const resumeAnswer = config.resumeAnswer
    delete config.resumeAnswer
    return typeof resumeAnswer === 'string' ? { resumeAnswer } : {}
  } catch {
    return {}
  }
}

async function writeHandback(workspaceDir: string, loopId: string, draftText: string, handback: import('./schemas').Handback): Promise<void> {
  const dir = resolve(workspaceDir, '.work', 'loops', loopId)
  await mkdir(dir, { recursive: true })
  const handbackValue = JSON.parse(JSON.stringify(handback)) as Record<string, unknown>
  handbackValue.draftPath = `.work/drafts/${loopId}/${handback.artifactPath}`
  // Persist the final proposed draft text so the Draft tab can still show it for
  // accepted or rejected jobs after the working draft tree is removed.
  if (draftText) handbackValue.proposedDraft = draftText
  await writeFile(resolve(dir, 'handback.json'), JSON.stringify(handbackValue, null, 2), 'utf8')
  const md = `# Writing Loop Handback\n\n- **Stop reason:** ${handback.stoppingReason}\n- **Rounds:** ${handback.roundsCompleted}\n- **Draft:** ${handback.draftPath}\n\n## Open defects\n${(handback.openDefects ?? []).map((d) => `- ${d.defect}${d.consequence ? ` → ${d.consequence}` : ''}`).join('\n') || '(none)'}\n`
  await writeFile(resolve(dir, 'handback.md'), md, 'utf8')
  if (draftText) {
    const draftPath = resolve(workspaceDir, '.work', 'drafts', loopId, handback.artifactPath)
    await mkdir(dirname(draftPath), { recursive: true })
    await writeFile(draftPath, draftText, 'utf8')
  }
}

export type { LoopJob }

