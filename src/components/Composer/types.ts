export type ComposerMention =
  | {
      kind: 'file'
      id: string
      label: string
      name: string
      path: string
    }
  | {
      kind: 'subagent'
      id: string
      label: string
      description?: string
      prompt?: string
    }
  | {
      kind: 'action'
      id: string
      label: string
      description?: string
      prompt?: string
    }

export interface ComposerSelection {
  text: string
  from: number
  to: number
}

export interface ComposerOutput {
  text: string
  refPaths: string[]
  subagent: string | null
  /** Every editor-selection cue ("@selection" chip) currently in the input. */
  selections: ComposerSelection[]
}

export interface ComposerMentionAttributes {
  id: string
  label: string
  kind: ComposerMention['kind']
  name?: string
  path?: string
  description?: string
}
