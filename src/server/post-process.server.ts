/**
 * Post-processing pipeline — server side.
 *
 * Ports the core idea of closuretxt/recast-post-processing (AGPL-3.0): after a
 * generation, run an ordered list of independent passes. Each pass gets the
 * previous pass's text plus upstream generation instructions and optional
 * context. Failures are non-fatal and keep the previous text.
 *
 * Endpoint Edit/Chat call `runPostProcessPipeline`. Harness runs call
 * `runHarnessPostProcess`, which post-processes only the paragraph hunks the
 * harness changed in the active file, then writes the result back so the
 * existing three-way merge/review still applies.
 */

import {
  activePostProcessPreset,
  enabledPostProcessPasses,
  normalizePostProcessing,
  postProcessingForMode,
  MAX_HARNESS_CHARS,
  MAX_HARNESS_HUNKS,
  type PostProcessPass,
  type PostProcessingSettings,
} from '../lib/postProcessing'
import {
  activeBannedPhraseRules,
  findBannedPhraseMatches,
  normalizeBannedPhraseSettings,
  type BannedPhraseMatch,
} from '../lib/bannedPhrases'
import { changedHunks, splitParas, type TextHunk } from '../lib/textDiff'
import {
  injectPinnedRefFiles,
  type AnchorContext,
  type AssistFileReader,
  type AssistSettings,
} from './assist.server'
import { loadLlmConfig, type ChatMessage } from './llm.server'
import { getWorkspaceAiLogs, type AiLogEntry } from './sessions.server'

export type PostProcessMode = 'edit' | 'chat' | 'harness'
export type PostProcessPassStatus = 'ok' | 'empty' | 'failed' | 'skipped'

export interface PostProcessPassResult {
  id: string
  name: string
  /** 1-based harness hunk number; absent for endpoint runs. */
  hunk?: number
  endpoint_id: string | null
  model: string | null
  status: PostProcessPassStatus
  error?: string
  input_chars: number
  output_chars: number
  prompt_tokens: number
  completion_tokens: number
  thinking?: string | null
}

export type PostProcessEvent =
  | { type: 'start'; source: PostProcessMode; total: number }
  | {
      type: 'pass_start'
      source: PostProcessMode
      index: number
      total: number
      id: string
      name: string
      model?: string | null
    }
  | {
      type: 'pass_done'
      source: PostProcessMode
      index: number
      total: number
      id: string
      name: string
      status: PostProcessPassStatus
      model?: string | null
      error?: string
      result?: string
      thinking?: string | null
    }
  | { type: 'skipped'; source: PostProcessMode; reason: string }

/**
 * One pass generation, decoupled from the transport so the Assist
 * orchestrator can run every pass as its own subagent while harness/single
 * pass callers keep using the LLMClient path.
 */
export interface PostProcessGenerationRequest {
  pass: PostProcessPass
  client: ReturnType<typeof loadLlmConfig>
  system: string
  messages: ChatMessage[]
  signal?: AbortSignal
  temperature: number
  maxTokens: number | null
  disableThinking: boolean
  askClarification?: (input: {
    messages: ChatMessage[]
    responseMessages: unknown[]
    toolCall: { toolCallId: string; input: unknown }
    context: string
  }) => Promise<never>
}

export interface PostProcessGeneration {
  text: string
  model: string | null
  finishReason: string | null
  promptTokens: number
  completionTokens: number
  thinking: string | null
}

export type PostProcessGenerator = (
  input: PostProcessGenerationRequest,
) => Promise<PostProcessGeneration>

export interface PostProcessContext {
  settings: AssistSettings
  workspaceDir: string
  sessionId: string | null
  characterMessage: string | null
  availableFiles: Array<{ name: string; path: string }>
  readFile: AssistFileReader
  /** Upstream prompt constraints that every pass must preserve. */
  upstreamSystemPrompt?: string | null
  /** User's original instruction for the generation being post-processed. */
  upstreamInstruction?: string | null
  /** Planner-refined instruction, when the writer used one. */
  upstreamRefinedInstruction?: string | null
  anchor?: AnchorContext | null
  /** Pre-fetched session logs; loaded on demand when omitted. */
  logs?: AiLogEntry[] | null
  askClarification?: PostProcessGenerationRequest['askClarification']
  /** Writer max tokens used when a pass does not override it. */
  defaultMaxTokens?: number | null
  /** Wall-clock limit for one pass call; defaults to 60 seconds. */
  passTimeoutMs?: number
  signal?: AbortSignal
  onEvent?: (event: PostProcessEvent) => void
  /**
   * Optional agent-backed pass runner. The SimpleAssist orchestrator supplies
   * one so each enabled pass is executed by its own subagent; when omitted
   * (manual pass runs, tests) the pipeline keeps using LLMClient directly.
   */
  generatePass?: PostProcessGenerator
}

export interface PostProcessResult {
  text: string
  original: string
  skipped: boolean
  reason?: string
  /** Text snapshots for inspection: endpoint runs start with the original
   *  output; harness runs collect snapshots per processed hunk. */
  snapshots: string[]
  passes: PostProcessPassResult[]
  banned_matches: BannedPhraseMatch[]
}

export interface BannedPhraseRewriteInput extends PostProcessContext {
  text: string
  ruleIds: string[]
}

export interface RunPostProcessInput extends PostProcessContext {
  text: string
  mode: PostProcessMode
}

export interface HarnessPostProcessInput extends PostProcessContext {
  before: string
  after: string
  filePath: string
}

export interface HarnessPostProcessResult extends PostProcessResult {
  hunks: number
  skippedHunks: number
}

const MAX_CONTEXT_CHARS = 12_000
const MAX_SCENE_ENTRY_CHARS = 2_000
const MAX_UPSTREAM_SYSTEM_CHARS = 8_000
const MAX_UPSTREAM_INSTRUCTION_CHARS = 4_000
/** A pass that produces no response within this window is abandoned. */
const DEFAULT_PASS_TIMEOUT_MS = 60_000

const PASS_GUARDRAILS = `You are a conservative prose editor making a limited refinement to existing text.

Priority and preservation rules:
- The upstream generation instructions and user's request included with the text are binding constraints. They take precedence over this pass's specific editing goal whenever they conflict.
- Improve the existing prose; do not reinterpret or broaden the task. Make only the smallest changes needed for this pass.
- Preserve the established voice, diction, tone, meaning, facts, events, dialogue intent, point of view, tense, and level of detail unless the upstream instructions explicitly request a change.
- Do not invent or remove actions, reactions, lore, imagery, explanations, or other content. Do not add transition beats or change dialogue unless explicitly requested upstream or strictly necessary to satisfy the upstream request.
- If a change is not clearly required and safe, keep the original wording. If no improvement is needed, return the input text unchanged.
- Return only the resulting text. No explanations, notes, or commentary.`

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function truncate(text: string, max: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= max) return trimmed
  return `${trimmed.slice(0, max)}\n…[truncated]`
}

/** Strip a wrapping markdown code fence, matching the Writer's cleanup. */
export function stripCodeFences(text: string): string {
  const clean = text.trim()
  if (!clean.startsWith('```')) return clean
  const lines = clean.split('\n')
  if (lines[0]?.startsWith('```')) lines.shift()
  if (lines.length > 0 && lines[lines.length - 1]?.trim() === '```') lines.pop()
  return lines.join('\n').trim()
}

function formatSceneContext(logs: AiLogEntry[], limit: number): string | null {
  if (limit <= 0) return null
  const usable = logs
    .filter((log) => log.success !== false && (log.instruction || log.output))
    .slice(-limit)
  if (usable.length === 0) return null
  const lines: string[] = []
  for (const log of usable) {
    if (log.instruction) lines.push(`USER: ${truncate(log.instruction, MAX_SCENE_ENTRY_CHARS)}`)
    if (log.output) lines.push(`ASSISTANT: ${truncate(log.output, MAX_SCENE_ENTRY_CHARS)}`)
  }
  return lines.join('\n\n')
}

function buildDocumentBlock(anchor?: AnchorContext | null): string | null {
  if (!anchor) return null
  const before = anchor.paragraphBefore?.trim() ?? ''
  const target = anchor.targetParagraph?.trim() ?? ''
  const after = anchor.paragraphAfter?.trim() ?? ''
  if (!before && !target && !after) return null
  const lines: string[] = []
  if (before) lines.push(`BEFORE:\n${before}`)
  if (target) lines.push(`TARGET:\n${target}`)
  if (after) lines.push(`AFTER:\n${after}`)
  return `<document_context>\n${truncate(lines.join('\n\n'), MAX_CONTEXT_CHARS)}\n</document_context>`
}

function buildUpstreamInstructionsBlock(ctx: PostProcessContext): string | null {
  const parts: string[] = []
  const system = ctx.upstreamSystemPrompt?.trim()
  const instruction = ctx.upstreamInstruction?.trim()
  const refined = ctx.upstreamRefinedInstruction?.trim()
  if (system) {
    parts.push(
      `UPSTREAM SYSTEM INSTRUCTIONS:\n${truncate(system, MAX_UPSTREAM_SYSTEM_CHARS)}`,
    )
  }
  if (instruction) {
    parts.push(
      `USER'S ORIGINAL REQUEST:\n${truncate(instruction, MAX_UPSTREAM_INSTRUCTION_CHARS)}`,
    )
  }
  if (refined && refined !== instruction) {
    parts.push(
      `PLANNER-REFINED REQUEST:\n${truncate(refined, MAX_UPSTREAM_INSTRUCTION_CHARS)}`,
    )
  }
  return parts.length > 0
    ? `<upstream_generation_instructions>\n${parts.join('\n\n')}\n</upstream_generation_instructions>`
    : null
}

async function buildPinnedRefsBlock(
  pass: PostProcessPass,
  ctx: PostProcessContext,
): Promise<string | null> {
  if (!pass.include_pinned_refs) return null
  const parts: string[] = []
  try {
    await injectPinnedRefFiles(
      parts,
      new Set(),
      ctx.settings,
      ctx.availableFiles,
      ctx.readFile,
    )
  } catch {
    return null
  }
  if (parts.length === 0) return null
  return `<reference_files>\n${truncate(parts.join('\n\n'), MAX_CONTEXT_CHARS)}\n</reference_files>`
}

async function loadLogs(ctx: PostProcessContext): Promise<AiLogEntry[]> {
  if (ctx.logs) return ctx.logs
  try {
    return await getWorkspaceAiLogs(ctx.workspaceDir, ctx.sessionId)
  } catch {
    return []
  }
}

/** Build the two-message request for one pass. Exported for tests. */
export async function buildPassMessages(
  pass: PostProcessPass,
  text: string,
  ctx: PostProcessContext,
): Promise<{ system: string; user: string; messages: ChatMessage[] }> {
  const system = `${PASS_GUARDRAILS}\n\nPASS-SPECIFIC EDITING GOAL:\n${pass.prompt.trim()}`
  const parts: string[] = []

  const upstreamInstructions = buildUpstreamInstructionsBlock(ctx)
  if (upstreamInstructions) parts.push(upstreamInstructions)

  if (pass.include_character && ctx.characterMessage?.trim()) {
    parts.push(
      `<characters>\n${truncate(ctx.characterMessage, MAX_CONTEXT_CHARS)}\n</characters>`,
    )
  }

  if (pass.include_scene && pass.context_length > 0) {
    const scene = formatSceneContext(await loadLogs(ctx), pass.context_length)
    if (scene) parts.push(`<scene_context>\n${truncate(scene, MAX_CONTEXT_CHARS)}\n</scene_context>`)
  }

  const refs = await buildPinnedRefsBlock(pass, ctx)
  if (refs) parts.push(refs)

  if (pass.include_document) {
    const doc = buildDocumentBlock(ctx.anchor)
    if (doc) parts.push(doc)
  }

  parts.push(`<text_to_transform>\n${text}\n</text_to_transform>`)

  const user = parts.join('\n\n')
  return {
    system,
    user,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  }
}

function skippedResult(
  original: string,
  reason: string,
  source: PostProcessMode,
  onEvent?: (event: PostProcessEvent) => void,
): PostProcessResult {
  onEvent?.({ type: 'skipped', source, reason })
  return {
    text: original,
    original,
    skipped: true,
    reason,
    snapshots: [original],
    passes: [],
    banned_matches: [],
  }
}

/**
 * Run the enabled passes in order. A pass receives the previous pass's output
 * and the original generation constraints. Failed/empty passes keep the
 * previous text and are reported.
 */
export async function runPostProcessPipeline(
  input: RunPostProcessInput,
): Promise<PostProcessResult> {
  const original = input.text
  const source = input.mode
  const bannedSettings = normalizeBannedPhraseSettings(
    (input.settings as Record<string, unknown>).banned_phrases,
  )
  const bannedRules = bannedSettings.enabled ? activeBannedPhraseRules(bannedSettings) : []
  const bannedMatches = bannedRules.length > 0 ? findBannedPhraseMatches(original, bannedRules) : []
  const config: PostProcessingSettings = normalizePostProcessing(
    input.settings.post_processing,
  )

  if (!postProcessingForMode(config, source)) {
    const result = skippedResult(original, 'disabled', source, input.onEvent)
    result.banned_matches = bannedMatches
    return result
  }
  const passes = enabledPostProcessPasses(config)
  if (passes.length === 0) {
    const result = skippedResult(original, 'no_passes', source, input.onEvent)
    result.banned_matches = bannedMatches
    return result
  }
  if (original.trim().length < config.min_chars) {
    const result = skippedResult(original, 'min_chars', source, input.onEvent)
    result.banned_matches = bannedMatches
    return result
  }
  if (input.signal?.aborted) {
    const result = skippedResult(original, 'aborted', source, input.onEvent)
    result.banned_matches = bannedMatches
    return result
  }

  input.onEvent?.({ type: 'start', source, total: passes.length })

  let text = original
  const snapshots = [original]
  const results: PostProcessPassResult[] = []
  let logs = input.logs
  if (logs == null && passes.some((p) => p.include_scene && p.context_length > 0)) {
    logs = await loadLogs(input)
  }
  const passContext = logs == null ? input : { ...input, logs }

  for (let index = 0; index < passes.length; index++) {
    const pass = passes[index]
    if (input.signal?.aborted) {
      results.push({
        id: pass.id,
        name: pass.name,
        endpoint_id: pass.endpoint_id,
        model: null,
        status: 'skipped',
        error: 'aborted',
        input_chars: text.length,
        output_chars: 0,
        prompt_tokens: 0,
        completion_tokens: 0,
      })
      break
    }

    input.onEvent?.({
      type: 'pass_start',
      source,
      index,
      total: passes.length,
      id: pass.id,
      name: pass.name,
      model: input.settings.endpoints?.[pass.endpoint_id ?? input.settings.active_endpoint ?? '']?.model ?? null,
    })

    let client: ReturnType<typeof loadLlmConfig> | null = null
    const timeout = AbortSignal.timeout(
      input.passTimeoutMs ?? DEFAULT_PASS_TIMEOUT_MS,
    )
    const passSignal = input.signal
      ? AbortSignal.any([input.signal, timeout])
      : timeout
    try {
      const built = await buildPassMessages(pass, text, passContext)
      client = loadLlmConfig(input.settings as never, pass.endpoint_id)
      let raw: string
      let passModel: string | null
      let passFinishReason: string | null
      let promptTokens: number
      let completionTokens: number
      let passThinking: string | null
      if (input.generatePass) {
          const generated = await input.generatePass({
          pass,
          client,
          system: built.system,
          messages: built.messages,
          signal: passSignal,
          temperature: pass.temperature,
          maxTokens: pass.max_tokens ?? input.defaultMaxTokens ?? null,
          disableThinking: pass.disable_thinking === true,
          askClarification: passContext.askClarification,
          })
          if (passContext.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          raw = generated.text
        passModel = generated.model
        passFinishReason = generated.finishReason
        promptTokens = generated.promptTokens
        completionTokens = generated.completionTokens
        passThinking = generated.thinking
      } else {
        raw = await client.generateBlockingWithMessages(built.messages, {
          temperature: pass.temperature,
          maxTokens: pass.max_tokens ?? input.defaultMaxTokens ?? undefined,
          enableThinking: pass.disable_thinking ? false : undefined,
          signal: passSignal,
        })
        passModel = client.lastModelUsed || null
        passFinishReason = client.lastFinishReason
        promptTokens = client.lastUsage?.prompt_tokens ?? 0
        completionTokens = client.lastUsage?.completion_tokens ?? 0
        passThinking = client.lastThinking
      }
      const output = stripCodeFences(raw)
      const truncated = passFinishReason === 'length'
      const status: PostProcessPassStatus = truncated
        ? 'failed'
        : output
          ? 'ok'
          : 'empty'
      results.push({
        id: pass.id,
        name: pass.name,
        endpoint_id: pass.endpoint_id,
        model: passModel,
        status,
        ...(truncated
          ? { error: 'Output hit the endpoint token limit; kept the previous text.' }
          : {}),
        input_chars: text.length,
        output_chars: output.length,
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        thinking: passThinking,
      })
      if (output && !truncated) {
        text = output
        snapshots.push(text)
      }
    } catch (error) {
      const timedOut = timeout.aborted && !input.signal?.aborted
      const usage = client?.lastUsage
      results.push({
        id: pass.id,
        name: pass.name,
        endpoint_id: pass.endpoint_id,
        model: client?.lastModelUsed || null,
        status: input.signal?.aborted ? 'skipped' : 'failed',
        error: input.signal?.aborted
          ? 'aborted'
          : timedOut
            ? `Pass timed out after ${Math.round(
                (input.passTimeoutMs ?? DEFAULT_PASS_TIMEOUT_MS) / 1000,
              )}s.`
            : errMsg(error),
        input_chars: text.length,
        output_chars: 0,
        prompt_tokens: usage?.prompt_tokens ?? 0,
        completion_tokens: usage?.completion_tokens ?? 0,
        thinking: client?.lastThinking ?? null,
      })
      if (input.signal?.aborted || timedOut) break
    }

    input.onEvent?.({
      type: 'pass_done',
      source,
      index,
      total: passes.length,
      id: pass.id,
      name: pass.name,
      status: results[results.length - 1]?.status ?? 'failed',
      model: results[results.length - 1]?.model ?? null,
      error: results[results.length - 1]?.error,
      result:
        results[results.length - 1]?.status === 'ok'
          ? text.length > 12_000
            ? `${text.slice(0, 12_000)}\n[Result excerpt truncated.]`
            : text
          : results[results.length - 1]?.error ?? 'The pass left the draft unchanged.',
      thinking: results[results.length - 1]?.thinking ?? null,
    })
  }

  return {
    text,
    original,
    skipped: false,
    snapshots,
    passes: results,
    banned_matches: bannedRules.length > 0 ? findBannedPhraseMatches(text, bannedRules) : [],
  }
}

/**
 * Run exactly one pass against a block, ignoring the master switch, per-mode
 * flags, the pass's enabled toggle, and the minimum-length gate. Used for
 * manual one-off runs from the Assist response context menu.
 */
export interface RunSinglePostProcessPassInput extends PostProcessContext {
  passId: string
  text: string
}

export async function runSinglePostProcessPass(
  input: RunSinglePostProcessPassInput,
): Promise<PostProcessResult> {
  const original = input.text
  const config = normalizePostProcessing(input.settings.post_processing)
  const preset = activePostProcessPreset(config)
  const pass = preset.passes.find((candidate) => candidate.id === input.passId)

  if (!pass) {
    return skippedResult(original, 'unknown_pass', 'edit', input.onEvent)
  }

  const singleConfig: PostProcessingSettings = {
    ...config,
    enabled: true,
    apply_to_edit: true,
    apply_to_chat: true,
    apply_to_harness: true,
    min_chars: 0,
    presets: [
      {
        ...preset,
        passes: [{ ...pass, enabled: true }],
      },
    ],
  }

  return runPostProcessPipeline({
    ...input,
    settings: { ...input.settings, post_processing: singleConfig },
    mode: 'edit',
    text: original,
  })
}

/** Rewrite one sentence using only the selected active banned-phrase rules. */
export async function runBannedPhraseRewrite(
  input: BannedPhraseRewriteInput,
): Promise<PostProcessResult> {
  const banned = normalizeBannedPhraseSettings(
    (input.settings as Record<string, unknown>).banned_phrases,
  )
  const rules = activeBannedPhraseRules(banned).filter((rule) => input.ruleIds.includes(rule.id))
  const prompt = `Rewrite <text_to_transform> to remove these prohibited words or phrases: ${rules.map((rule) => JSON.stringify(rule.text)).join(', ')}.

Preserve the sentence's meaning, facts, tense, point of view, dialogue intent, and approximate length. Do not add actions, imagery, explanations, or new story content. Do not continue the passage. Return only the revised sentence.`
  const config = normalizePostProcessing(input.settings.post_processing)
  const singleConfig: PostProcessingSettings = {
    ...config,
    enabled: true,
    apply_to_edit: true,
    min_chars: 0,
    presets: [{
      id: 'banned_phrase_rewrite',
      name: 'Banned phrase rewrite',
      passes: [{
        id: 'banned_phrase_rewrite',
        name: 'Rewrite sentence',
        enabled: true,
        prompt,
        endpoint_id: null,
        context_length: 0,
        include_character: false,
        include_scene: false,
        include_pinned_refs: false,
        include_document: false,
        temperature: 0.25,
        max_tokens: null,
        disable_thinking: true,
      }],
    }],
    active_preset: 'banned_phrase_rewrite',
  }
  if (!input.text.trim() || rules.length === 0) {
    return { text: input.text, original: input.text, skipped: true, reason: 'no_rules', snapshots: [input.text], passes: [], banned_matches: [] }
  }
  return runPostProcessPipeline({
    ...input,
    mode: 'edit',
    settings: { ...input.settings, post_processing: singleConfig },
  })
}

/**
 * Post-process only the paragraph hunks a harness changed in the active file.
 * Processing runs in document order with an index offset so replacements do
 * not invalidate later hunk positions.
 */
export async function runHarnessPostProcess(
  input: HarnessPostProcessInput,
): Promise<HarnessPostProcessResult> {
  const source: PostProcessMode = 'harness'
  const config = normalizePostProcessing(input.settings.post_processing)
  const empty: HarnessPostProcessResult = {
    text: input.after,
    original: input.after,
    skipped: true,
    snapshots: [],
    passes: [],
    banned_matches: [],
    hunks: 0,
    skippedHunks: 0,
  }

  const bannedSettings = normalizeBannedPhraseSettings(
    (input.settings as Record<string, unknown>).banned_phrases,
  )
  const bannedRules = bannedSettings.enabled ? activeBannedPhraseRules(bannedSettings) : []
  const detectedBannedMatches = bannedRules.length
    ? findBannedPhraseMatches(input.after, bannedRules)
    : []

  if (!postProcessingForMode(config, 'harness')) {
    return { ...empty, reason: 'disabled', banned_matches: detectedBannedMatches }
  }
  const passes = enabledPostProcessPasses(config)
  if (passes.length === 0) return { ...empty, reason: 'no_passes', banned_matches: detectedBannedMatches }

  const hunks = changedHunks(input.before, input.after)
  if (hunks.length === 0) return { ...empty, reason: 'no_changes', banned_matches: detectedBannedMatches }

  const paragraphs = splitParas(input.after)
  const selected: Array<{ hunk: TextHunk; text: string }> = []
  let totalChars = 0
  let tooShort = 0
  for (const hunk of hunks) {
    if (selected.length >= MAX_HARNESS_HUNKS) break
    const hunkText = paragraphs.slice(hunk.newStart, hunk.newEnd).join('\n\n')
    if (hunkText.trim().length < config.min_chars) {
      tooShort++
      continue
    }
    if (totalChars + hunkText.length > MAX_HARNESS_CHARS) break
    selected.push({ hunk, text: hunkText })
    totalChars += hunkText.length
  }
  if (selected.length === 0) {
    return { ...empty, reason: tooShort === hunks.length ? 'min_chars' : 'too_large', banned_matches: detectedBannedMatches }
  }
  if (input.signal?.aborted) return { ...empty, reason: 'aborted', banned_matches: detectedBannedMatches }

  let logs = input.logs
  if (logs == null && passes.some((p) => p.include_scene && p.context_length > 0)) {
    logs = await loadLogs(input)
  }

  const totalPasses = selected.length * passes.length
  input.onEvent?.({ type: 'start', source, total: totalPasses })

  let offset = 0
  let globalPassIndex = 0
  let skippedHunks = hunks.length - selected.length
  let processedHunks = 0
  const passResults: PostProcessPassResult[] = []
  const snapshots: string[] = []

  for (let hunkIndex = 0; hunkIndex < selected.length; hunkIndex++) {
    const { hunk, text: hunkText } = selected[hunkIndex]
    const start = hunk.newStart + offset
    const end = hunk.newEnd + offset
    const result = await runPostProcessPipeline({
      ...input,
      logs,
      text: hunkText,
      mode: 'harness',
      anchor: {
        paragraphBefore: paragraphs[start - 1] ?? '',
        targetParagraph: hunkText,
        paragraphAfter: paragraphs[end] ?? '',
        targetIdx: start,
        replace: true,
      },
      onEvent: (event) => {
        if (event.type === 'pass_start') {
          input.onEvent?.({ ...event, index: globalPassIndex, total: totalPasses })
        } else if (event.type === 'pass_done') {
          input.onEvent?.({ ...event, index: globalPassIndex, total: totalPasses })
          globalPassIndex++
        } else if (event.type === 'skipped' && event.reason === 'aborted') {
          input.onEvent?.(event)
        }
      },
    })

    if (result.skipped) {
      skippedHunks++
      if (result.reason === 'aborted') break
      continue
    }

    const replacement = splitParas(result.text)
    paragraphs.splice(start, end - start, ...replacement)
    offset += replacement.length - (end - start)
    processedHunks++
    for (const pass of result.passes) {
      passResults.push({ ...pass, hunk: hunkIndex + 1 })
    }
    snapshots.push(...result.snapshots)
  }

  return {
    text: processedHunks > 0 ? paragraphs.join('\n\n') : input.after,
    original: input.after,
    skipped: processedHunks === 0,
    reason: processedHunks === 0 ? 'skipped' : undefined,
    snapshots,
    passes: passResults,
    banned_matches: bannedRules.length ? findBannedPhraseMatches(processedHunks > 0 ? paragraphs.join('\n\n') : input.after, bannedRules) : [],
    hunks: processedHunks,
    skippedHunks,
  }
}
