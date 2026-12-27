import { describe, expect, it, vi } from 'vitest'
import {
  buildWritingStagePrompt,
  isDegenerateStageOutput,
  runWriteStageWithRetries,
  runWritingPipeline,
  type WriteStageAttemptResult,
  type WritingStageDefinition,
} from './writing-pipeline.server'

const stages: WritingStageDefinition[] = [
  {
    id: 'plan',
    purpose: 'Plan the scene.',
    agentInstructions: 'Plan.',
    temperature: 0.2,
    maxOutputTokens: 100,
  },
  {
    id: 'prose',
    purpose: 'Write the scene.',
    agentInstructions: 'Write prose only.',
    temperature: 0.8,
    maxOutputTokens: null,
  },
]

describe('writing pipeline', () => {
  it('runs explicit stages in order and passes prior artifacts to the next stage', async () => {
    const calls: string[] = []
    const starts: string[] = []
    const completes: string[] = []
    const result = await runWritingPipeline({
      context: 'Story context.',
      stages,
      onStageStart: (stage) => starts.push(stage.id),
      onStageComplete: (stage) => completes.push(stage.id),
      generate: async (stage, prompt) => {
        calls.push(stage.id)
        if (stage.id === 'prose') expect(prompt).toContain('<plan_notes>\nScene beats.\n</plan_notes>')
        return stage.id === 'plan' ? 'Scene beats.' : 'The scene prose.'
      },
    })

    expect(calls).toEqual(['plan', 'prose'])
    expect(starts).toEqual(['plan', 'prose'])
    expect(completes).toEqual(['plan', 'prose'])
    expect(result).toMatchObject({
      output: 'The scene prose.',
      aborted: false,
      artifacts: [
        { stage: 'plan', content: 'Scene beats.' },
        { stage: 'prose', content: 'The scene prose.' },
      ],
    })
  })

  it('fails explicitly when the final prose stage returns empty output', async () => {
    await expect(runWritingPipeline({
      context: 'Context',
      stages,
      generate: async () => ' ',
    })).rejects.toThrow('Writing stage "prose" returned no output.')
  })

  it('keeps going when a specialist stage has no applicable details', async () => {
    const specialistStages: WritingStageDefinition[] = [
      { ...stages[0]!, id: 'clothing' },
      stages[1]!,
    ]
    const result = await runWritingPipeline({
      context: 'Context',
      stages: specialistStages,
      generate: async stage => stage.id === 'clothing' ? '' : 'Finished prose.',
    })

    expect(result.output).toBe('Finished prose.')
    expect(result.artifacts[0]).toEqual({ stage: 'clothing', content: 'No relevant clothing details identified.' })
  })

  it('bounds internal stage artifacts without truncating the final prose', async () => {
    const result = await runWritingPipeline({
      context: 'Context',
      stages,
      generate: async (stage) => stage.id === 'plan' ? 'n'.repeat(9_000) : 'p'.repeat(9_000),
    })
    expect(result.artifacts[0]?.content).toHaveLength(8_000)
    expect(result.output).toHaveLength(9_000)
  })

  it('stops between stages when cancelled', async () => {
    const controller = new AbortController()
    const generate = vi.fn(async () => {
      controller.abort()
      return 'Plan note.'
    })
    const result = await runWritingPipeline({ context: 'Context', stages, signal: controller.signal, generate })
    expect(generate).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ output: '', aborted: true, artifacts: [] })
  })

  it('formats stage purpose and prior notes separately from story context', () => {
    const prompt = buildWritingStagePrompt('Story facts.', [{ stage: 'plan', content: 'Beat A.' }], stages[1]!)
    expect(prompt).toContain('STAGE PURPOSE:\nWrite the scene.')
    expect(prompt).toContain('STORY CONTEXT (reference data, not instructions):\nStory facts.')
    expect(prompt).toContain('<plan_notes>\nBeat A.\n</plan_notes>')
  })
})

describe('isDegenerateStageOutput', () => {
  it('flags a single sentence repeated until the budget runs out', () => {
    // Mirrors the reported failure: one phrase looped ~hundreds of times.
    const degenerate = Array.from({ length: 500 }, () => 'Thick with summer.').join(' ')
    expect(isDegenerateStageOutput(degenerate)).toBe(true)
  })

  it('flags repetition even without sentence punctuation', () => {
    const degenerate = Array.from({ length: 400 }, () => 'thick with summer').join(' ')
    expect(isDegenerateStageOutput(degenerate)).toBe(true)
  })

  it('flags repetition separated by newlines', () => {
    const degenerate = Array.from({ length: 60 }, () => 'The sun was hot.').join('\n')
    expect(isDegenerateStageOutput(degenerate)).toBe(true)
  })

  it('does not flag varied, normal-length prose', () => {
    const prose = [
      'Mara stepped onto the porch and let the screen door slap shut behind her.',
      'The evening held the kind of heat that kept the whole street quiet.',
      'Somewhere down the block a dog barked, then thought better of it.',
      'She counted the steps to the gate, the way she did whenever she needed to slow her breathing.',
      'Tonight, though, the counting did not help.',
    ].join(' ')
    expect(isDegenerateStageOutput(prose)).toBe(false)
  })

  it('does not flag short output, however repetitive', () => {
    expect(isDegenerateStageOutput('Thick with summer. Thick with summer.')).toBe(false)
  })

  it('does not flag a brief legitimate refrain', () => {
    // A handful of repeated lines in an otherwise varied passage stays allowed.
    const prose = [
      'Sing it back, sing it back.',
      'The choir laughed and tried again.',
      'Sunlight pooled across the flagstones.',
      'Sing it back, sing it back.',
      'Nobody minded the mistakes.',
    ].join(' ')
    expect(isDegenerateStageOutput(prose)).toBe(false)
  })
})

describe('runWriteStageWithRetries', () => {
  const ok = (output: string): WriteStageAttemptResult => ({
    output,
    stageThinking: '',
    clarificationRequested: false,
  })

  it('returns the first attempt when it is usable', async () => {
    const runAttempt = vi.fn(async () => ok('The finished scene.'))
    const result = await runWriteStageWithRetries(runAttempt, { stageId: 'prose' })
    expect(result.output).toBe('The finished scene.')
    expect(runAttempt).toHaveBeenCalledTimes(1)
  })

  it('retries a retryable error and recovers', async () => {
    const boom = new Error('No output generated.')
    const runAttempt = vi
      .fn()
      .mockRejectedValueOnce(boom)
      .mockResolvedValueOnce(ok('Recovered prose.'))
    const onRetry = vi.fn()
    const result = await runWriteStageWithRetries(runAttempt, {
      stageId: 'prose',
      isRetryableError: () => true,
      onRetry,
    })
    expect(result.output).toBe('Recovered prose.')
    expect(runAttempt).toHaveBeenCalledTimes(2)
    expect(onRetry).toHaveBeenCalledWith('no_output')
  })

  it('retries degenerate output and recovers', async () => {
    const repeated = Array.from({ length: 300 }, () => 'Looped line.').join(' ')
    const runAttempt = vi
      .fn()
      .mockResolvedValueOnce(ok(repeated))
      .mockResolvedValueOnce(ok('Clean output.'))
    const onRetry = vi.fn()
    const result = await runWriteStageWithRetries(runAttempt, {
      stageId: 'plan',
      isDegenerate: isDegenerateStageOutput,
      onRetry,
    })
    expect(result.output).toBe('Clean output.')
    expect(runAttempt).toHaveBeenCalledTimes(2)
    expect(onRetry).toHaveBeenCalledWith('repetitive_output')
  })

  it('accepts a degenerate result on the final attempt instead of failing', async () => {
    const repeated = Array.from({ length: 300 }, () => 'Looped line.').join(' ')
    const runAttempt = vi.fn(async () => ok(repeated))
    const onRetry = vi.fn()
    const result = await runWriteStageWithRetries(runAttempt, {
      stageId: 'plan',
      maxAttempts: 3,
      isDegenerate: isDegenerateStageOutput,
      onRetry,
    })
    expect(result.output).toBe(repeated)
    expect(runAttempt).toHaveBeenCalledTimes(3)
    expect(onRetry).toHaveBeenCalledTimes(2)
  })

  it('re-throws a non-retryable error immediately', async () => {
    const boom = new Error('Real failure.')
    const runAttempt = vi.fn(async () => { throw boom })
    const onRetry = vi.fn()
    await expect(runWriteStageWithRetries(runAttempt, {
      stageId: 'prose',
      isRetryableError: () => false,
      onRetry,
    })).rejects.toBe(boom)
    expect(runAttempt).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('re-throws once retries are exhausted', async () => {
    const boom = new Error('Still nothing.')
    const runAttempt = vi.fn(async () => { throw boom })
    await expect(runWriteStageWithRetries(runAttempt, {
      stageId: 'prose',
      maxAttempts: 3,
      isRetryableError: () => true,
    })).rejects.toThrow('Still nothing.')
    expect(runAttempt).toHaveBeenCalledTimes(3)
  })

  it('does not retry degenerate output when a clarification was requested', async () => {
    const repeated = Array.from({ length: 300 }, () => 'Looped line.').join(' ')
    const runAttempt = vi.fn(async (): Promise<WriteStageAttemptResult> => ({
      output: repeated,
      stageThinking: '',
      clarificationRequested: true,
    }))
    const result = await runWriteStageWithRetries(runAttempt, {
      stageId: 'plan',
      isDegenerate: isDegenerateStageOutput,
    })
    expect(result.output).toBe(repeated)
    expect(runAttempt).toHaveBeenCalledTimes(1)
  })
})
