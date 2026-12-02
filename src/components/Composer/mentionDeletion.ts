export interface MentionAdjacentNode {
  type: { name: string }
  nodeSize: number
}

export interface MentionDeletionInput {
  key: string
  from: number
  to: number
  nodeBefore?: MentionAdjacentNode | null
  nodeAfter?: MentionAdjacentNode | null
}

export function adjacentMentionDeletion(input: MentionDeletionInput): { from: number; to: number } | null {
  if (input.from !== input.to) return null
  if (input.key === 'Backspace' && input.nodeBefore?.type.name === 'mention') {
    return { from: input.from - input.nodeBefore.nodeSize, to: input.from }
  }
  if (input.key === 'Delete' && input.nodeAfter?.type.name === 'mention') {
    return { from: input.from, to: input.from + input.nodeAfter.nodeSize }
  }
  return null
}
