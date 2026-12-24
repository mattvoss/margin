import { describe, expect, it } from 'vitest'
import {
  normalizeClarificationQuestions,
  validateClarificationAnswers,
} from './clarification'

const question = {
  id: 'tone',
  question: 'What tone should this use?',
  options: ['Quiet', 'Tense'],
}

describe('clarification contract', () => {
  it('normalizes valid questions and removes the built-in Other option', () => {
    expect(normalizeClarificationQuestions({ questions: [{ ...question, options: ['Quiet', 'Tense', 'Other'] }] })).toEqual([
      question,
    ])
  })

  it('rejects duplicate IDs and questions with too few usable options', () => {
    expect(normalizeClarificationQuestions({ questions: [question, question] })).toEqual([])
    expect(normalizeClarificationQuestions({ questions: [{ ...question, options: ['Other', 'Other'] }] })).toEqual([])
  })

  it('accepts a large questionnaire instead of imposing a fixed question-count cap', () => {
    const questions = Array.from({ length: 150 }, (_, index) => ({
      ...question,
      id: `detail-${index}`,
      question: `What should detail ${index} be?`,
    }))

    expect(normalizeClarificationQuestions({ questions })).toHaveLength(150)
  })

  it('validates an answer set against the pending question IDs', () => {
    expect(validateClarificationAnswers([question], { tone: 'Tense' })).toEqual({ tone: 'Tense' })
    expect(() => validateClarificationAnswers([question], { wrong: 'Tense' })).toThrow(/do not match/)
    expect(() => validateClarificationAnswers([question], { tone: '' })).toThrow(/needs an answer/)
  })
})
