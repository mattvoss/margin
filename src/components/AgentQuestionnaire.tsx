import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { isAgentAnswerComplete } from './AgentQuestionnaire.utils'

export interface AgentQuestion {
  id: string
  question: string
  context?: string
  options: string[]
}

export type AgentQuestionnaireMode = 'chat' | 'edit' | 'write' | 'planner' | 'planner_draft'

interface AgentQuestionnaireProps {
  questions: AgentQuestion[]
  answers: Record<string, string>
  open: boolean
  mode: AgentQuestionnaireMode
  disabled?: boolean
  title?: string
  triggerLabel?: string
  submitLabel?: string
  onOpenChange: (open: boolean) => void
  onAnswer: (questionId: string, answer: string) => void
  onSubmit: () => void
  onCancel: () => void
}

export function AgentQuestionnaire({
  questions,
  answers,
  open,
  mode,
  disabled = false,
  title = 'A few details will help refine this',
  triggerLabel = 'Answer questions',
  submitLabel: submitLabelOverride,
  onOpenChange,
  onAnswer,
  onSubmit,
  onCancel,
}: AgentQuestionnaireProps) {
  const [index, setIndex] = useState(0)
  const question = questions[index]
  const answer = question ? answers[question.id] ?? '' : ''
  const isOther = answer === 'other' || answer.startsWith('other:')
  const allComplete = questions.length > 0 && questions.every((item) => isAgentAnswerComplete(answers[item.id]))
  const submitLabel = submitLabelOverride ?? (mode === 'write' ? 'Continue writing' : mode === 'edit' ? 'Refine edit' : mode === 'planner' || mode === 'planner_draft' ? 'Continue planning' : 'Send answers')

  if (!questions.length) return null

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={<Button type="button" variant="outline" size="sm" disabled={disabled} />}>
        {triggerLabel}
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className="w-[min(340px,calc(100vw-2rem))] gap-3 border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 text-left text-[var(--text)]">
        <div>
          <div className="text-[12px] font-semibold">{title}</div>
          <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">Question {index + 1} of {questions.length}</div>
        </div>
        {question && (
          <fieldset className="min-w-0 text-left">
            <legend className="mb-2 text-[11px] font-medium leading-relaxed">{question.question}</legend>
            {question.context && <p className="mb-2 text-[10px] leading-relaxed text-[var(--text-muted)]">{question.context}</p>}
            <div className="space-y-1.5">
              {[...question.options.filter((option) => option.toLowerCase() !== 'other'), 'Other'].map((option, optionIndex) => {
                const id = `agent-question-${question.id}-${optionIndex}`
                const other = option === 'Other'
                return (
                  <label key={id} htmlFor={id} className="flex cursor-pointer items-start gap-2 rounded-md border border-[var(--border-subtle)] px-2.5 py-2 text-[11px] hover:bg-[var(--bg-hover)] has-[:checked]:border-[var(--accent-brown)] has-[:checked]:bg-[var(--bg-hover)]">
                    <input id={id} type="radio" name={`agent-question-${question.id}`} value={option} checked={other ? isOther : answer === option} onChange={() => onAnswer(question.id, other ? 'other' : option)} className="mt-0.5 size-3.5 shrink-0" style={{ accentColor: 'var(--accent-brown)' }} />
                    <span>{option}</span>
                  </label>
                )
              })}
            </div>
            {isOther && <input type="text" value={answer.startsWith('other:') ? answer.slice(6) : ''} maxLength={2000} onChange={(event) => onAnswer(question.id, `other:${event.target.value}`)} placeholder="Type your answer…" aria-label={`Other answer for ${question.question}`} className="mt-2 w-full rounded-md border border-[var(--border-subtle)] bg-transparent px-2.5 py-2 text-[11px] outline-none focus:border-[var(--accent-brown)]" />}
          </fieldset>
        )}
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="sm" disabled={index === 0} onClick={() => setIndex((value) => Math.max(0, value - 1))}>Back</Button>
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
          </div>
          {index < questions.length - 1
            ? <Button type="button" size="sm" disabled={!question || !isAgentAnswerComplete(answer)} onClick={() => setIndex((value) => value + 1)}>Next</Button>
            : <Button type="button" size="sm" disabled={!allComplete || disabled} onClick={onSubmit}>{submitLabel}</Button>}
        </div>
      </PopoverContent>
    </Popover>
  )
}
