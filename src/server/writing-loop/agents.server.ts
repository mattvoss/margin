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
import type { RoleExecutor } from './types'
import type { ReviewReport } from './schemas'
import {
  ReviewReportSchema,
  CharacterSimReportSchema,
} from './schemas'
import { cleanRead } from '../../lib/skills/cleanRead'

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
 * Return the writer's prose draft with any structured report JSON block
 * ({"role": ...}) removed, whether it precedes or follows the prose and
 * whether or not it validates against the report schema. Scanning for a
 * balanced object that contains a "role" key keeps ordinary braces in the
 * prose intact. Falls back to the trimmed text when no report block is present.
 */
function stripReportJson(text: string): string {
  const OPEN = '{'
  const CLOSE = '}'
  const QUOTE = '"'
  const BACKSLASH = String.fromCharCode(92)
  const NL = String.fromCharCode(10)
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
      let draft = text.slice(0, cursor) + NL + text.slice(end + 1)
      const triple = NL + NL + NL
      const double = NL + NL
      while (draft.includes(triple)) draft = draft.split(triple).join(double)
      while (draft.startsWith(NL)) draft = draft.slice(1)
      while (draft.endsWith(NL)) draft = draft.slice(0, -1)
      return draft ? draft + NL : ''
    }
    cursor = text.indexOf(OPEN, cursor + 1)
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
      const briefContent = [`Goal:\n${input.brief.goal ?? ''}`, `Fixed — preserve:\n${input.brief.fixed}`, `Open — may change:\n${input.brief.open}`, `Target reader:\n${input.brief.targetReader}`].join('\n\n')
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

      const res = await opts.llm({ system, messages, tools: toolSet, signal, model: opts.modelRef(input.role) })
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
        // raw JSON into the draft and its diff.
        const report = parseReport('critic', text)
        const draft = stripReportJson(text)
        return { role: 'writer', ok: true, draft: draft || input.draftText, report }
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
