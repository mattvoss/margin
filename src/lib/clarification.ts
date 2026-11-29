import { z } from 'zod'

export const MAX_CLARIFICATION_QUESTIONS = 12
export const MAX_CLARIFICATION_OPTIONS = 4
export const MAX_CLARIFICATION_QUESTION_LENGTH = 400
export const MAX_CLARIFICATION_OPTION_LENGTH = 200
export const MAX_CLARIFICATION_ANSWER_LENGTH = 2000

export const clarificationQuestionSchema = z.object({
  id: z.string().min(1).max(48).regex(/^[A-Za-z0-9_-]+$/),
  question: z.string().trim().min(1).max(MAX_CLARIFICATION_QUESTION_LENGTH),
  context: z.string().trim().max(MAX_CLARIFICATION_QUESTION_LENGTH).optional(),
  options: z.array(z.string().trim().min(1).max(MAX_CLARIFICATION_OPTION_LENGTH)).min(2).max(MAX_CLARIFICATION_OPTIONS),
})

export const clarificationQuestionsSchema = z.object({
  questions: z.array(clarificationQuestionSchema).min(1).max(MAX_CLARIFICATION_QUESTIONS),
})

export type ClarificationQuestion = z.infer<typeof clarificationQuestionSchema>

export function normalizeClarificationQuestions(input: unknown): ClarificationQuestion[] {
  const parsed = clarificationQuestionsSchema.safeParse(input)
  if (!parsed.success) return []
  const questions = parsed.data.questions.map((question) => ({
    ...question,
    options: [...new Set(question.options.filter((option) => option.toLowerCase() !== 'other'))],
  }))
  if (
    questions.some((question) => question.options.length < 2) ||
    new Set(questions.map((question) => question.id)).size !== questions.length
  ) return []
  return questions
}

export function validateClarificationAnswers(
  questions: ClarificationQuestion[],
  rawAnswers: unknown,
): Record<string, string> {
  if (!rawAnswers || typeof rawAnswers !== 'object' || Array.isArray(rawAnswers)) {
    throw new Error('Clarification answers are required.')
  }
  const input = rawAnswers as Record<string, unknown>
  const expectedIds = new Set(questions.map((question) => question.id))
  const submittedIds = Object.keys(input)
  if (submittedIds.length !== questions.length || submittedIds.some((id) => !expectedIds.has(id))) {
    throw new Error('The clarification answers do not match the pending questions.')
  }
  const answers: Record<string, string> = Object.create(null)
  for (const question of questions) {
    const answer = input[question.id]
    if (typeof answer !== 'string' || !answer.trim() || answer.length > MAX_CLARIFICATION_ANSWER_LENGTH) {
      throw new Error(`Each clarification question needs an answer under ${MAX_CLARIFICATION_ANSWER_LENGTH.toLocaleString()} characters.`)
    }
    answers[question.id] = answer.trim()
  }
  return answers
}
