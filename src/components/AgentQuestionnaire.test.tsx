import { describe, expect, it } from 'vitest'
import { isAgentAnswerComplete } from './AgentQuestionnaire.utils'

describe('AgentQuestionnaire answer contract', () => {
  it('requires a non-empty answer', () => {
    expect(isAgentAnswerComplete(undefined)).toBe(false)
    expect(isAgentAnswerComplete('')).toBe(false)
    expect(isAgentAnswerComplete('other')).toBe(false)
  })

  it('accepts standard and completed freeform answers', () => {
    expect(isAgentAnswerComplete('Quiet')).toBe(true)
    expect(isAgentAnswerComplete('other:')).toBe(false)
    expect(isAgentAnswerComplete('other: A quiet resolution')).toBe(true)
  })
})
