import type { MentionTarget, PromptSelection } from './promptMentions'

export const PROMPT_CLIPBOARD_MIME = 'application/x-margin-assist-prompt'
export const PROMPT_CLIPBOARD_VERSION = 1

export interface PromptClipboardPayload {
  version: 1
  text: string
  refFiles: MentionTarget[]
  /** Every editor-selection cue, kept in prompt order so a multi-cue prompt
   *  round-trips instead of collapsing to its last cue. */
  selections: PromptSelection[]
}

export function createPromptClipboardPayload(input: {
  text: string
  refFiles?: MentionTarget[]
  selections?: PromptSelection[]
}): PromptClipboardPayload {
  return {
    version: PROMPT_CLIPBOARD_VERSION,
    text: input.text,
    refFiles: (input.refFiles ?? []).filter((file) => file.name && file.path),
    selections: input.selections ?? [],
  }
}

export function encodePromptClipboardPayload(payload: PromptClipboardPayload): string {
  return JSON.stringify(payload)
}

export function decodePromptClipboardPayload(value: string): PromptClipboardPayload | null {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object') return null
    const data = parsed as Record<string, unknown>
    if (data.version !== PROMPT_CLIPBOARD_VERSION || typeof data.text !== 'string') return null
    const refFiles = Array.isArray(data.refFiles)
      ? data.refFiles.filter((file): file is MentionTarget =>
          !!file && typeof file === 'object' && typeof (file as Record<string, unknown>).name === 'string'
            && typeof (file as Record<string, unknown>).path === 'string',
        )
      : []
    // Accept the current `selections` array, and fall back to a legacy single
    // `selection` so prompts copied before multi-cue support still paste.
    const rawSelections = Array.isArray(data.selections)
      ? data.selections
      : data.selection !== undefined && data.selection !== null
        ? [data.selection]
        : []
    const selections = rawSelections
      .filter((s): s is Record<string, unknown> =>
        !!s && typeof s === 'object' && typeof (s as Record<string, unknown>).text === 'string',
      )
      .map((s) => ({
        text: s.text as string,
        from: Number(s.from ?? 0),
        to: Number(s.to ?? 0),
      }))
    return {
      version: 1,
      text: data.text,
      refFiles,
      selections,
    }
  } catch {
    return null
  }
}
