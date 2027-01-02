/**
 * Writing Loop orchestrator.
 *
 * Deterministic state machine: preflight (once) → draft → review rounds →
 * repair / cold redraft → stop → handback. Subagents are the injected
 * `RoleExecutor`; the orchestrator owns versioning, isolation, stop rules, and
 * the `needs_input` pause/resume contract. All persistence goes through the
 * injected `deps.store` and `deps.fs`; prose stays under `.work/`.
 */
import type { ArtifactType, LoopDeps, LoopSnapshot, RoleInput, ToolEvent } from './types'
import type { Finding, Handback, NeedsInputResult, RoleRunResult } from './schemas'
import type { LoopJob } from './loop-store.server'

/**
 * Minimum acceptable draft length as a share of the reference text (the source or
 * a snapshot it is being derived from). A tightening pass is allowed to cut
 * material, but a result below this threshold almost always means the writer
 * emitted an empty, report-only, or degenerate response. Tunable so it can be
 * relaxed for very short artifacts.
 */
const MIN_DRAFT_SHARE = 0.5

let spawnIdCounter = 0
function generateSpawnId(): string {
  spawnIdCounter = (spawnIdCounter + 1) % 1_000_000
  return `${Date.now().toString(36)}-${spawnIdCounter.toString(36)}`
}

/**
 * A writer result is rejected when the draft is empty, contains only a report
 * residue, or is implausibly shorter than the reference it derives from. These
 * are the conditions that previously caused an empty draft to overwrite real
 * prose; the engine retries once and then hands back.
 */
interface DraftValidation {
  ok: true
  draft: string
}
interface DraftRejection {
  ok: false
  reason: string
}

/**
 * Validate a writer-produced draft against its reference text. Returns a
 * rejection with a human-readable reason, or the accepted draft.
 */
function validateWriterDraft(draft: string, reference: string): DraftValidation | DraftRejection {
  const trimmed = draft.trim()
  if (trimmed === '') return { ok: false, reason: 'writer produced no prose' }

  // Reject any leftover report markers that stripReportJson should already have
  // removed — a last line of defense against a malformed writer report leaking
  // into the draft.
  if (trimmed.includes('"role"') && trimmed.includes('"stopCondition"')) {
    return { ok: false, reason: 'writer report JSON leaked into the draft' }
  }

  // Reject leftover fenced report residue (e.g. an empty ```json ``` block
  // where all content lines are fences or report markers).
  const lines = trimmed.split('\n')
  const fenceLines = lines.filter((line) => line.trim() === '```' || /^```[a-zA-Z]*\s*$/.test(line.trim()))
  if (lines.length > 0 && fenceLines.length === lines.length) {
    return { ok: false, reason: 'writer produced a code fence with no prose' }
  }

  // Reject implausibly short results relative to the reference text. Short
  // reference texts get a small floor so they are not rejected outright.
  const minLen = Math.min(Math.ceil(reference.length * MIN_DRAFT_SHARE), Math.max(reference.length - 500, 50))
  if (trimmed.length < minLen) {
    return { ok: false, reason: `writer draft (${trimmed.length} chars) is below the minimum share of the reference (${reference.length} chars)` }
  }

  return { ok: true, draft: trimmed + '\n' }
}

export interface LoopOutcome {
  stoppingReason: string
  roundsCompleted: number
  handbackPath?: string
}

export interface EngineDeps extends LoopDeps {
  store: LoopDeps['store'] & { getJob(id: string): Promise<LoopJob | null> }
  onHandback: (handback: Handback) => Promise<void>
  recordVersion: (version: {
    loopId: string
    round: number
    hash: string
    draftPath: string
    sourceHash: string
  }) => Promise<void>
}

/** Roles reviewing a draft on the same version, per artifact type. */
function reviewersFor(artifactType: ArtifactType): string[] {
  switch (artifactType) {
    case 'chapter':
      return ['reader-sim', 'critic']
    case 'outline':
    case 'premise':
      return ['reader-sim', 'critic']
    case 'world':
      return ['critic']
    case 'nonfiction':
      return ['cold-reader', 'reader-sim']
  }
}

export class WritingLoopEngine {
  readonly brief: RoleInput['brief']
  readonly roundCap: number
  readonly artifactType: ArtifactType
  readonly sourceRelPath: string
  private deps: EngineDeps
  constructor(deps: EngineDeps) {
    this.deps = deps
    this.brief = deps.brief
    this.roundCap = deps.roundCap
    this.artifactType = deps.artifactType
    this.sourceRelPath = deps.sourceRelPath
  }

  /** Run a single agent spawn, emitting spawn_started / tool_started /
   * tool_finished / spawn_done events. Returns the role result. */
  private async spawn(jobId: string, role: string, round: number, isBlind: boolean, input: Partial<RoleInput>, signal: AbortSignal | undefined): Promise<RoleRunResult> {
    const spawnId = generateSpawnId()
    const onToolEvent = (event: ToolEvent) => {
      void this.deps.store.appendEvent(jobId, event.status === 'done' || event.status === 'error' ? 'tool_finished' : 'tool_started', {
        callId: event.callId,
        spawnId,
        role,
        round,
        toolName: event.toolName,
        argsSummary: event.argsSummary,
        status: event.status,
        error: event.error,
      })
    }
    await this.deps.store.appendEvent(jobId, 'spawn_started', { spawnId, role, round, blind: isBlind })
    const startedMs = Date.now()
    const result = await this.deps.executor.run(
      { role, artifactType: this.artifactType, brief: this.brief, blind: isBlind, spawnId, round, onToolEvent, ...input },
      signal,
    )
    await this.deps.store.appendEvent(jobId, 'spawn_done', { spawnId, role, ok: result.ok, blind: isBlind, durationMs: Date.now() - startedMs })
    return result
  }

  /** Exposed for testing. */
  validateWriterDraft(draft: string, reference: string) {
    return validateWriterDraft(draft, reference)
  }

  /**
   * Run a writer role with one retry on a rejected draft. On the second
   * rejection the loop hands back with `invalid_draft` instead of overwriting
   * the draft tree. The `reference` is the source or snapshot the draft is
   * derived from, used for the length check.
   */
  private async runWriterWithRetry(
    jobId: string,
    round: number,
    signal: AbortSignal | undefined,
    input: Partial<RoleInput>,
    reference: string,
  ): Promise<{ accepted: false; needsInput?: NeedsInputResult } | { accepted: true; draft: string; report?: RoleRunResult['report'] }> {
    const attempt = async (): Promise<RoleRunResult> => {
      const result = await this.spawn(jobId, 'writer', round, false, input, signal)
      return result
    }

    for (let retry = 0; retry < 2; retry++) {
      const result = await attempt()
      if (result.needsInput) {
        return { accepted: false, needsInput: result.needsInput }
      }
      if (!result.draft) {
        if (retry === 0) continue
        return { accepted: false }
      }
      const check = validateWriterDraft(result.draft ?? '', reference)
      if (check.ok) {
        return { accepted: true, draft: check.draft, report: result.report }
      }
      if (retry === 0) continue
      // Second rejection: hand back with invalid_draft.
      await this.deps.store.appendEvent(jobId, 'handback', { stopReason: 'invalid_draft', reason: check.reason, roundsCompleted: round })
      const draftPath = this.deps.fs.draftPathFor(this.sourceRelPath)
      await this.deps.onHandback({
        artifactPath: this.sourceRelPath,
        artifactType: this.artifactType,
        draftPath,
        stoppingReason: 'invalid_draft',
        roundsCompleted: round,
        changesByRound: [`draft rejected: ${check.reason}`],
        openDefects: [],
        authorDecisions: [],
        proposedCanonUpdates: [],
        proposedNotes: [],
        proposedKbMetricUpdates: [],
      })
      return { accepted: false }
    }
    // Unreachable: the loop above always returns.
    return { accepted: false }
  }

  async run(jobId: string, signal?: AbortSignal): Promise<LoopOutcome> {
    const job = await this.deps.store.getJob(jobId)
    if (!job) throw new Error(`Loop job not found: ${jobId}`)
    const source = await this.deps.fs.readSource()
    const sourceHash = await this.deps.fs.sourceHash()
    const snapshotDraft = async (round: number): Promise<LoopSnapshot> => this.deps.fs.snapshotDraft(this.sourceRelPath, round)
    let currentRound = 0
    const run = async (role: string, input: Partial<RoleInput>): Promise<RoleRunResult> => {
      const isBlind = role === 'reader-sim' || role === 'cold-reader'
      return this.spawn(jobId, role, currentRound, isBlind, input, signal)
    }

      await this.deps.fs.ensureWorkDirs()
      const started = await this.deps.store.transitionJob({ id: jobId, from: job.status, to: 'running', set: { started_at: this.deps.nowIso() } })
      if (!started) throw new Error(`Loop ${jobId} could not transition to running from ${job.status}.`)
    await this.deps.store.appendEvent(jobId, 'status', { from: job.status, to: 'running' })
    // Pre-flight (once, outside cap).
    const preflightNeeded = this.artifactType === 'chapter' || this.artifactType === 'nonfiction'
    let preflightNeedsInput: NeedsInputResult | undefined
    if (preflightNeeded) {
      const pf = await run('preflight', { draftText: source, brief: this.brief, findings: [], blind: false })
      if (pf.needsInput) {
        preflightNeedsInput = pf.needsInput
      }
    }

    // Draft / initial revision.
    if (preflightNeedsInput) {
      await this.deps.store.transitionJob({ id: jobId, from: 'running', to: 'needs_input', set: { stop_reason: 'prelude_decision' } })
      await this.deps.store.appendEvent(jobId, 'needs_input', { ...preflightNeedsInput })
      await this.deps.store.appendEvent(jobId, 'preflight', { requiresDecision: true })
      await this.deps.onHandback(makeNeedsInputHandback(this.sourceRelPath, this.artifactType, preflightNeedsInput, 0))
      return { stoppingReason: 'needs_input', roundsCompleted: 0 }
    }
    const draftAttempt = await this.runWriterWithRetry(jobId, 0, signal, { draftText: source, brief: this.brief, findings: [], blind: false }, source)
    if (!draftAttempt.accepted) {
      if (draftAttempt.needsInput) {
        await this.deps.store.transitionJob({ id: jobId, from: 'running', to: 'needs_input', set: { stop_reason: 'prelude_decision' } })
        await this.deps.store.appendEvent(jobId, 'needs_input', { ...draftAttempt.needsInput })
        await this.deps.onHandback(makeNeedsInputHandback(this.sourceRelPath, this.artifactType, draftAttempt.needsInput, 0))
      }
      return { stoppingReason: draftAttempt.needsInput ? 'needs_input' : 'invalid_draft', roundsCompleted: 0 }
    }
    let draftText = draftAttempt.draft
    await this.deps.fs.writeDraft(this.sourceRelPath, draftText)

    let round = 0
    // eslint-disable-next-line no-useless-assignment
    let stoppingReason: LoopOutcome['stoppingReason'] = 'round_cap'
    let repairNeeded = false
    const allFindings: Finding[] = []
    const changesByRound: string[] = []
    let previousStop: string | null = null

    for (;;) {
      if (signal?.aborted) {
        await this.deps.store.transitionJob({ id: jobId, from: 'running', to: 'cancelled', set: { stop_reason: 'aborted' } })
        return { stoppingReason: 'cancelled', roundsCompleted: round }
      }
      if (round >= this.roundCap) {
        stoppingReason = 'round_cap'
        break
      }
      round++
      currentRound = round
      await this.deps.store.appendEvent(jobId, 'round_started', { round, version: undefined, reviewers: reviewersFor(this.artifactType) })
      const snap = await snapshotDraft(round)
      await this.deps.recordVersion({ loopId: jobId, round, hash: snap.hash, draftPath: snap.path, sourceHash })

      // Reviewers read the exact same version; no edits between them.
        const reviewerRoles = reviewersFor(this.artifactType)
      const reports = await Promise.all(reviewerRoles.map((r) => run(r, { snapshot: snap, brief: this.brief, findings: allFindings, blind: r === 'reader-sim' || r === 'cold-reader' })))

      for (const report of reports) {
        if (report.report) {
          for (const f of report.report.findings ?? []) {
            allFindings.push(f)
            await this.deps.store.recordFinding({
              id: `${jobId}-${round}-${allFindings.length}`,
              loopId: jobId,
              roundNo: round,
              sourceRole: report.report.role ?? 'unknown',
              severity: f.severity,
              quote: f.quote,
              body: f.defect,
              consequence: f.consequence,
              optionsJson: f.options ? JSON.stringify(f.options) : undefined,
            })
          }
        }
        if (report.needsInput) {
          await this.deps.store.transitionJob({ id: jobId, from: 'running', to: 'needs_input', set: { stop_reason: 'review_decision' } })
          await this.deps.store.appendEvent(jobId, 'needs_input', { ...report.needsInput })
          await this.deps.onHandback(makeNeedsInputHandback(this.sourceRelPath, this.artifactType, report.needsInput, round))
          return { stoppingReason: 'needs_input', roundsCompleted: round }
        }
      }

      // Character-sim if a reviewer flagged stiffness/plot-forced and not yet run.
      if (this.artifactType === 'chapter' && reports.some((report) => report.report?.findings.some((finding) => /stiff|plot.?forced|knowledge.?leak/i.test(finding.defect)))) {
        const charReport = await run('character-sim', { snapshot: snap, brief: this.brief, findings: allFindings, blind: false })
        if ('report' in charReport && charReport.report && charReport.report.role === 'character-sim') {
          const report = charReport.report as unknown as { stiffOrPlotForced?: string[]; knowledgeLeak?: string[] }
          const characterFindings = [
            ...(report.stiffOrPlotForced ?? []).map((defect) => ({ defect, severity: 'warning' as const })),
            ...(report.knowledgeLeak ?? []).map((defect) => ({ defect, severity: 'error' as const })),
          ]
          for (const finding of characterFindings) {
            allFindings.push(finding)
            await this.deps.store.recordFinding({
              id: `${jobId}-${round}-${allFindings.length}`,
              loopId: jobId,
              roundNo: round,
              sourceRole: 'character-sim',
              severity: finding.severity,
              body: finding.defect,
            })
          }
        }
        if (charReport.needsInput) {
          await this.deps.store.transitionJob({ id: jobId, from: 'running', to: 'needs_input', set: { stop_reason: 'review_decision' } })
          await this.deps.store.appendEvent(jobId, 'needs_input', { question: charReport.needsInput.question, options: charReport.needsInput.options })
          await this.deps.onHandback(makeNeedsInputHandback(this.sourceRelPath, this.artifactType, charReport.needsInput, round))
          return { stoppingReason: 'needs_input', roundsCompleted: round }
        }
        if (charReport.report) {
          await this.deps.store.appendEvent(jobId, 'character_sim', {
            stiffOrPlotForced: 'stiffOrPlotForced' in charReport.report ? charReport.report.stiffOrPlotForced : [],
            knowledgeLeak: 'knowledgeLeak' in charReport.report ? charReport.report.knowledgeLeak : [],
          })
        }
      }

      const stopConditions = reports.flatMap((r) =>
        r.report?.stopCondition ? [r.report.stopCondition] : [],
      )
      // Aggregate the next action.
      if (stopConditions.includes('taste_only')) {
        stoppingReason = 'taste_only'
        break
      }
      if (stopConditions.includes('no_improvement')) {
        if (round < this.roundCap) {
          // Cold redraft from scratch (new version), then keep reviewing.
          const cold = await this.runWriterWithRetry(jobId, round, signal, { draftText: snap.text, brief: this.brief, findings: allFindings, blind: false }, snap.text)
          if (!cold.accepted) {
            if (cold.needsInput) {
              await this.deps.store.transitionJob({ id: jobId, from: 'running', to: 'needs_input', set: { stop_reason: 'review_decision' } })
              await this.deps.store.appendEvent(jobId, 'needs_input', { ...cold.needsInput })
              await this.deps.onHandback(makeNeedsInputHandback(this.sourceRelPath, this.artifactType, cold.needsInput, round))
            }
            stoppingReason = cold.needsInput ? 'needs_input' : 'invalid_draft'
            break
          }
          draftText = cold.draft
          await this.deps.fs.writeDraft(this.sourceRelPath, draftText)
          changesByRound.push(`cold redraft at round ${round}`)
          continue
        }
        stoppingReason = 'no_improvement'
        break
      }

      // Detect oscillation: same stop signal as last round without improvement.
      const current = stopConditions.includes('taste_only') ? 'taste_only' : stopConditions.includes('no_improvement') ? 'no_improvement' : 'proceed'
      if (previousStop && previousStop === 'proceed' && current === 'proceed' && repairNeeded) {
        // Another pass did not change the defect category -> no improvement.
        if (round < this.roundCap) {
          const cold = await this.runWriterWithRetry(jobId, round, signal, { draftText: snap.text, brief: this.brief, findings: allFindings, blind: false }, snap.text)
          if (!cold.accepted) {
            if (cold.needsInput) {
              await this.deps.store.transitionJob({ id: jobId, from: 'running', to: 'needs_input', set: { stop_reason: 'review_decision' } })
              await this.deps.store.appendEvent(jobId, 'needs_input', { ...cold.needsInput })
              await this.deps.onHandback(makeNeedsInputHandback(this.sourceRelPath, this.artifactType, cold.needsInput, round))
            }
            stoppingReason = cold.needsInput ? 'needs_input' : 'invalid_draft'
            break
          }
          draftText = cold.draft
          await this.deps.fs.writeDraft(this.sourceRelPath, draftText)
          changesByRound.push(`cold redraft at round ${round}`)
          previousStop = null
          continue
        }
        stoppingReason = 'no_improvement'
        break
      }
      previousStop = current

      // Repair pass: writers fix objective findings on the snapshot version.
      if (allFindings.filter((f) => (f.severity ?? 'warning') === 'warning' || f.severity === 'error').length > 0) {
        const rep = await this.runWriterWithRetry(jobId, round, signal, { draftText: snap.text, brief: this.brief, findings: allFindings, blind: false }, snap.text)
        if (!rep.accepted) {
          if (rep.needsInput) {
            await this.deps.store.transitionJob({ id: jobId, from: 'running', to: 'needs_input', set: { stop_reason: 'review_decision' } })
            await this.deps.store.appendEvent(jobId, 'needs_input', { ...rep.needsInput })
            await this.deps.onHandback(makeNeedsInputHandback(this.sourceRelPath, this.artifactType, rep.needsInput, round))
          }
          stoppingReason = rep.needsInput ? 'needs_input' : 'invalid_draft'
          break
        }
        draftText = rep.draft
        await this.deps.fs.writeDraft(this.sourceRelPath, draftText)
        repairNeeded = true
        changesByRound.push(`round ${round} repair`)
        continue
      }

      // No objective findings left -> only taste/direction remains.
      stoppingReason = 'taste_only'
      break
    }

    const completed = await this.deps.store.transitionJob({
      id: jobId,
      from: 'running',
      to: 'ready',
      set: { finished_at: this.deps.nowIso(), stop_reason: stoppingReason, attempt_count: 0 },
    })
    if (!completed) throw new Error('Loop status changed before the handback could be finalized.')
    await this.deps.store.appendEvent(jobId, 'handback', { stoppingReason, roundsCompleted: round })
    const draftPath = this.deps.fs.draftPathFor(this.sourceRelPath)
    const handback: Handback = {
      artifactPath: this.sourceRelPath,
      artifactType: this.artifactType,
      draftPath,
      sourceHash,
      handbackAt: this.deps.nowIso(),
      stoppingReason: stoppingReason as Handback['stoppingReason'],
      roundsCompleted: round,
      coverage: [{ round: 1, roles: reviewersFor(this.artifactType) }],
      changesByRound,
      openDefects: allFindings.filter((f) => (f.severity ?? 'warning') !== 'note'),
      authorDecisions: [],
      proposedCanonUpdates: [],
      proposedNotes: [],
    }
        // Findings were already recorded above; persist the handback source of truth.
    await this.deps.onHandback(handback)
    return { stoppingReason, roundsCompleted: round, handbackPath: `${jobId}/handback.json` }
  }
}

function makeNeedsInputHandback(
  artifactPath: string,
  artifactType: ArtifactType,
  needsInput: NonNullable<RoleRunResult['needsInput']>,
  roundsCompleted: number,
): Handback {
  return {
    artifactPath,
    artifactType,
    draftPath: `.work/drafts/<loop-id>/${artifactPath}`,
    stoppingReason: 'needs_input',
    roundsCompleted,
    changesByRound: [],
    openDefects: [],
    authorDecisions: [{ question: needsInput.question, options: needsInput.options }],
    needsInput,
    proposedCanonUpdates: [],
    proposedNotes: [],
  }
}
