export function isAgentAnswerComplete(answer: string | undefined): boolean {
  return Boolean(answer && answer !== 'other' && (!answer.startsWith('other:') || answer.slice(6).trim()))
}
