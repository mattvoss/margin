import { opcodes, splitParas } from './textDiff'

export interface ParagraphDiffPart {
  kind: 'equal' | 'added' | 'removed'
  value: string
}

/** Build a paragraph-level unified diff using the existing LCS opcode helper. */
export function buildParagraphDiff(original: string, proposed: string): ParagraphDiffPart[] {
  const before = splitParas(original)
  const after = splitParas(proposed)
  const result: ParagraphDiffPart[] = []
  for (const opcode of opcodes(before, after)) {
    if (opcode.tag === 'equal') {
      result.push({ kind: 'equal', value: before.slice(opcode.i1, opcode.i2).join('\n\n') })
      continue
    }
    if (opcode.tag === 'delete' || opcode.tag === 'replace') {
      result.push({ kind: 'removed', value: before.slice(opcode.i1, opcode.i2).join('\n\n') })
    }
    if (opcode.tag === 'insert' || opcode.tag === 'replace') {
      result.push({ kind: 'added', value: after.slice(opcode.j1, opcode.j2).join('\n\n') })
    }
  }
  return result
}

