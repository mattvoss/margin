/**
 * Real Writing Loop role agents built on the AI SDK.
 *
 * `RoleExecutor` is implemented by composing the role prompt files
 * (`prompts/loop-*.md`) with per-role prompts, per-role tools, and an injected
 * LLM callable. The LLM is injected (rather than imported directly) so the
 * executor can be unit-tested with a fake model, and so the production route
 * layer can supply a configured `generateText`/`streamText` with the active
 * endpoint + per-role model override.
 */
import type { RoleExecutor, ToolEvent } from './types'
import type { ReviewReport } from './schemas'
import { ReviewReportSchema, CharacterSimReportSchema } from './schemas'
import { cleanRead } from '../../lib/skills/cleanRead'

export type { ToolEvent }

interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface LlmToolCall {
  toolName: string
  input: Record<string, unknown>
}

export interface LlmFn {
  /** Runs the agent turn; returns the raw model text and any tool calls it made. */
  (input: {
    system: string
    messages: ChatMessage[]
    tools: Record<string, unknown>
    signal?: AbortSignal
    model?: string
    onEvent?: (event: ToolEvent) => void
  }): Promise<{ text: string; toolCalls?: LlmToolCall[] }>
}

export interface ExecutorOptions {
  llm: LlmFn
  rolePrompt(role: string): Promise<string>
  toolsForRole(role: string): Record<string, unknown>
  /** Optional override of the configured model (per-role endpoint/model). */
  modelRef(role: string): string | undefined
}

const ROLE_PROMPT_FILES: Record<string, string> = {
  writer: 'loop-writer.md',
  critic: 'loop-critic.md',
  'reader-sim': 'loop-reader-sim.md',
  'character-sim': 'loop-character-sim.md',
  'cold-reader': 'loop-cold-reader.md',
  preflight: 'loop-preflight.md',
}

function parseReport(role: string, text: string): ReviewReport | undefined {
  const json = extractJson(text)
  if (!json) return undefined
  // character-sim reports have a different shape; accept both for the critic role.
  const parsed = role === 'character-sim'
    ? CharacterSimReportSchema.safeParse(json)
    : ReviewReportSchema.safeParse(json)
  if (parsed.success) {
    const r = parsed.data as unknown as ReviewReport
    if (!r.role) r.role = role
    return r
  }
  return undefined
}

/** Extract the first balanced JSON object from a string. */
function extractJson(text: string): unknown {
  const start = text.indexOf('{')
  if (start === -1) return null
  let depth = 0
  let inString = false
  let escape = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (escape) { escape = false; continue }
    if (ch === '\\') { escape = true; continue }
    if (ch === '"') { inString = !inString; continue }
    if (inString) continue
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)) } catch { return null }
      }
    }
  }
  return null
}

/**
 * Character codes used by report-stripping logic.
 */
const OPEN = '{'
const CLOSE = '}'
const QUOTE = '"'
const BACKSLASH = String.fromCharCode(92)
const NL = String.fromCharCode(10)
const TRIPLE = '```'

/**
 * Find the character range of the first balanced JSON object in `text` that
 * contains a `"role"` key. Returns `{ start, end }` inclusive, or `null`.
 */
function findReportJsonRange(text: string): { start: number; end: number } | null {
  let cursor = text.indexOf(OPEN)
  while (cursor !== -1) {
    let depth = 0
    let inString = false
    let escape = false
    let end = -1
    for (let i = cursor; i < text.length; i++) {
      const ch = text[i]
      if (escape) { escape = false; continue }
      if (ch === BACKSLASH) { escape = true; continue }
      if (ch === QUOTE) { inString = !inString; continue }
      if (inString) continue
      if (ch === OPEN) depth++
      else if (ch === CLOSE) { depth--; if (depth === 0) { end = i; break } }
    }
    if (end !== -1 && text.slice(cursor, end + 1).includes(QUOTE + 'role' + QUOTE)) {
      return { start: cursor, end }
    }
    cursor = text.indexOf(OPEN, cursor + 1)
  }
  return null
}

/**
 * Normalize a stripped draft: collapse excess blank lines and trim.
 */
function normalizeDraft(draft: string): string {
  const triple = NL + NL + NL
  const double = NL + NL
  let result = draft
  while (result.includes(triple)) result = result.split(triple).join(double)
  while (result.startsWith(NL)) result = result.slice(1)
  while (result.endsWith(NL)) result = result.slice(0, -1)
  return result ? result + NL : ''
}

/**
 * Return the writer's prose draft with any structured report JSON block
 * (`{"role": ...}`) removed. Handles two report formats:
 *
 * 1. A fenced code block whose entire content is a single report object,
 *    e.g. ` ```json\n{...}\n``` `. The fence is removed entirely so no
 *    residue reaches the draft. Genuine code fences containing other content
 *    are left untouched.
 * 2. A bare (unfenced) report object embedded in the prose.
 *
 * The report may precede or follow the prose. Scanning for a balanced object
 * containing a `"role"` key keeps ordinary braces in the prose intact.
 * If no report block is found, the trimmed text is returned.
 */
function stripReportJson(text: string): string {
  // 1. Try to strip a ``` fence that wraps a report object exclusively.
  let fenceIdx = text.indexOf(TRIPLE)
  while (fenceIdx !== -1) {
    // A fence must begin at the start of a line (or start of text).
    if (fenceIdx === 0 || text[fenceIdx - 1] === NL) {
      const innerStart = text.indexOf(NL, fenceIdx + 3)
      if (innerStart !== -1) {
        // Search for the closing fence line starting from after the opening line.
        let closeIdx = text.indexOf(TRIPLE, innerStart + 1)
        while (closeIdx !== -1) {
          if (closeIdx === 0 || text[closeIdx - 1] === NL) {
            // Inner content excludes the trailing newline before the closing fence.
            const innerEnd = closeIdx > 0 && text[closeIdx - 1] === NL ? closeIdx - 1 : closeIdx
            const inner = text.slice(innerStart + 1, innerEnd)
            const trimmed = inner.trim()
            const range = findReportJsonRange(trimmed)
            // The fence is report-only if the JSON object spans all of the trimmed inner.
            if (range && range.start === 0 && range.end === trimmed.length - 1) {
              const before = text.slice(0, fenceIdx)
              const after = text.slice(closeIdx + 3)
              return normalizeDraft(before + NL + after)
            }
          }
          closeIdx = text.indexOf(TRIPLE, closeIdx + 3)
        }
      }
    }
    fenceIdx = text.indexOf(TRIPLE, fenceIdx + 3)
  }

  // 2. Fall back to stripping a bare report object from the prose.
  const range = findReportJsonRange(text)
  if (range) {
    const draft = text.slice(0, range.start) + NL + text.slice(range.end + 1)
    return normalizeDraft(draft)
  }

  return text.trimEnd() + NL
}

export function createRoleExecutor(opts: ExecutorOptions): RoleExecutor {
  return {
    async run(input, signal) {
      const rolePrompt = await opts.rolePrompt(ROLE_PROMPT_FILES[input.role] ?? 'loop-writer.md')
      const brief = await opts.rolePrompt('loop-brief.md')
      // Reader-sim / cold-reader get NO tools (blind). Critics/writers get scoped
      // tools. The blind guarantee is enforced here, not by the model.
      const toolSet = input.blind || input.role === 'character-sim' ? {} : opts.toolsForRole(input.role)
      const resumeAnswer = typeof input.brief?.resumeAnswer === 'string' ? input.brief.resumeAnswer : ''
      const briefContent = [`Goal:\n${input.brief.goal ?? ''}`, `Source:\n${input.brief.sourcePath ?? 'Unknown'}`, `Fixed — preserve:\n${input.brief.fixed}`, `Open — may change:\n${input.brief.open}`, `Target reader:\n${input.brief.targetReader}`].join('\n\n')
      const system = `${brief}\n\n---\n${rolePrompt}`

      let payload = ''
      const draftText = input.blind
        ? cleanRead(input.snapshot?.text ?? input.draftText ?? '', { mode: input.role === 'cold-reader' ? 'focus' : 'prose' })
        : input.snapshot?.text ?? input.draftText
      if (input.snapshot) {
        payload = `--- DRAFT (this exact version; all reviewers must see the same) ---\n${draftText ?? ''}`
      } else if (draftText) {
        payload = `--- DRAFT ---\n${draftText}`
      }
      if (input.findings && input.findings.length) {
        payload += `\n\n--- FINDINGS TO REPAIR ---\n${input.findings.map((f) => `- [${f.severity ?? 'warning'}] ${f.defect}` + (f.consequence ? ` → ${f.consequence}` : '')).join('\n')}`
      }
      if (resumeAnswer) payload += `\n\n--- AUTHOR DECISION (resume answer) ---\n${resumeAnswer}`
      const messages: ChatMessage[] = [{ role: 'system', content: system }]
      if (briefContent.trim()) payload = `--- LOOP BRIEF ---\n${briefContent}\n\n${payload}`
      if (payload) messages.push({ role: 'user', content: payload })

      const res = await opts.llm({ system, messages, tools: toolSet, signal, model: opts.modelRef(input.role), onEvent: input.onToolEvent })
      const text = res.text

      // An explicit set_needs_input tool call pauses the loop regardless of the
      // final text: models frequently emit the tool call with no follow-up JSON,
      // so parsing result.text alone would miss the pause.
      let needsInput = extractToolNeedsInput(res.toolCalls) ?? extractNeedsInput(text)
      if (!needsInput && input.role === 'preflight' && extractJson(text) === null && /\b(?:need|require|must|whether|which|what)\b.{0,120}\b(?:answer|decision|clarif|choose|know|before)\b/i.test(text)) {
        needsInput = { question: text.trim().slice(0, 1000), options: [], blocking: true }
      }
      if (needsInput) return { role: input.role, ok: true, needsInput }

      if (input.role === 'writer') {
        // The writer may emit prose then a JSON report, a JSON report then
        // prose, or just prose. Always strip the report JSON so a report that
        // fails schema validation (e.g. findings as strings) can't leak the
        // raw JSON into the draft and its diff. The stripped result is returned
        // as-is; an empty result means the writer produced no prose, which
        // the engine treats as a failed attempt and handles via retry/handback.
        const report = parseReport('critic', text)
        const draft = stripReportJson(text)
        return { role: 'writer', ok: true, draft, report }
      }

      // Reviewing roles: expect a JSON report.
      const report = parseReport(input.role, text)
      if (report) {
        if (report.needsInput) {
          return {
            role: input.role,
            ok: true,
            report,
            needsInput: {
              question: report.needsInput.question,
              options: report.needsInput.options ?? [],
              blocking: true,
            },
          }
        }
        return { role: input.role, ok: true, report }
      }
      // Fallback: unstructured — surface the raw text as a summary finding.
      return {
        role: input.role,
        ok: true,
        report: { role: input.role, blind: input.blind, summary: text.trim().slice(0, 500), findings: [] },
      }
    },
  }
}

function extractNeedsInput(text: string): { question: string; options: string[]; blocking: boolean } | undefined {
  const value = extractJson(text)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const result = value as Record<string, unknown>
  const candidate = result.needsInput ?? (result.status === 'needs_input' ? result : undefined)
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined
  const pause = candidate as Record<string, unknown>
  if (typeof pause.question !== 'string' || !pause.question.trim()) return undefined
  return {
    question: pause.question,
    options: Array.isArray(pause.options) ? pause.options.filter((option): option is string => typeof option === 'string') : [],
    blocking: pause.blocking !== false,
  }
}

const SUMMARY_KEYS = ['path', 'file', 'filename', 'query', 'pattern', 'question', 'options', 'severity', 'defect']

/** Build a short, human-readable summary of a tool call's arguments,
 * avoiding large document text. Only specific known keys include their
 * values; all others appear as keys only. The result is truncated to 160 chars. */
export function argsSummary(toolName: string, input: Record<string, unknown> | undefined): string {
  if (!input) return `${toolName}()`
  const pairs: string[] = []
  for (const [key, value] of Object.entries(input)) {
    if (SUMMARY_KEYS.includes(key)) {
      let shown: string
      if (Array.isArray(value)) {
        shown = value.map(String).join(', ')
      } else if (value !== null && typeof value === 'object') {
        shown = JSON.stringify(value).slice(0, 64)
      } else {
        shown = String(value)
      }
      if (shown.length > 48) shown = shown.slice(0, 48) + '…'
      pairs.push(`${key}: ${shown}`)
    } else {
      pairs.push(`${key}`)
    }
  }
  let summary = `${toolName}({ ${pairs.join(', ')} })`
  if (summary.length > 160) summary = summary.slice(0, 160) + '…'
  return summary
}

function extractToolNeedsInput(toolCalls: LlmToolCall[] | undefined): { question: string; options: string[]; blocking: boolean } | undefined {
  const call = toolCalls?.find((toolCall) => toolCall.toolName === 'set_needs_input')
  if (!call) return undefined
  const input = call.input as { question?: unknown; options?: unknown; blocking?: unknown }
  if (typeof input.question !== 'string' || !input.question.trim()) return undefined
  return {
    question: input.question,
    options: Array.isArray(input.options) ? input.options.filter((option): option is string => typeof option === 'string') : [],
    blocking: input.blocking !== false,
  }
}
