import type { MentionTarget, PromptSelection } from './promptMentions'

export const PROMPT_CLIPBOARD_MIME = 'application/x-margin-assist-prompt'
export const PROMPT_CLIPBOARD_VERSION = 1

export interface PromptClipboardPayload {
  version: 1
  text: string
  refFiles: MentionTarget[]
  selection: PromptSelection | null
}

export function createPromptClipboardPayload(input: {
  text: string
  refFiles?: MentionTarget[]
  selection?: PromptSelection | null
}): PromptClipboardPayload {
  return {
    version: PROMPT_CLIPBOARD_VERSION,
    text: input.text,
    refFiles: (input.refFiles ?? []).filter((file) => file.name && file.path),
    selection: input.selection ?? null,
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
    const rawSelection = data.selection
    const selection = rawSelection && typeof rawSelection === 'object'
      ? rawSelection as Record<string, unknown>
      : null
    if (selection && typeof selection.text !== 'string') return null
    return {
      version: 1,
      text: data.text,
      refFiles,
      selection: selection
        ? {
            text: selection.text as string,
            from: Number(selection.from ?? 0),
            to: Number(selection.to ?? 0),
          }
        : null,
    }
  } catch {
    return null
  }
}
