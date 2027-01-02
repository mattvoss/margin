// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  service: {
    create: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    previewAccept: vi.fn(),
    handback: vi.fn(),
    confirmAccept: vi.fn(),
    cancel: vi.fn(),
    acceptCurrent: vi.fn(),
    reject: vi.fn(),
    draft: vi.fn(),
    events: vi.fn(),
    resume: vi.fn(),
    reschedule: vi.fn(),
    retry: vi.fn(),
    startScheduler: vi.fn(),
    waitForBackgroundRuns: vi.fn(),
  },
}))

vi.mock('../../server/writing-loop/runtime.server', () => ({
  loopServiceForRequest: vi.fn(async () => mocks.service),
}))

import { Route as LoopsRoute } from '../../routes/api.loops'
import { Route as LoopRoute } from '../../routes/api.loops.$id'
import { Route as EventsRoute } from '../../routes/api.loops.$id.events'
import { Route as DraftRoute } from '../../routes/api.loops.$id.draft'
import { Route as CancelRoute } from '../../routes/api.loops.$id.cancel'
import { Route as ResumeRoute } from '../../routes/api.loops.$id.resume'
import { Route as AcceptRoute } from '../../routes/api.loops.$id.accept'
import { Route as ConfirmAcceptRoute } from '../../routes/api.loops.$id.accept.confirm'
import { Route as RejectRoute } from '../../routes/api.loops.$id.reject'
import { notifyLoop, listenerCount } from '../../server/writing-loop/loop-events.server'

type Handler = (context: never) => Promise<Response>

function handlers(route: unknown): Record<string, Handler> {
  return (route as { options: { server: { handlers: Record<string, Handler> } } }).options.server.handlers
}

function request(path: string, method = 'GET', body?: unknown): Request {
  return new Request(`http://localhost/api/${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function context(req: Request, params: Record<string, string> = {}): never {
  return { request: req, params } as never
}

afterEach(() => vi.clearAllMocks())

describe('Writing Loop routes', () => {
  it('lists loops and creates a scheduled loop', async () => {
    mocks.service.list.mockResolvedValue([{ id: 'loop-a' }])
    mocks.service.create.mockResolvedValue({ job: { id: 'loop-a' }, scheduled: true })

    const listResponse = await handlers(LoopsRoute).GET(context(request('loops')))
    expect(listResponse.status).toBe(200)
    expect(await listResponse.json()).toEqual({ jobs: [{ id: 'loop-a' }] })

    const createResponse = await handlers(LoopsRoute).POST(context(request('loops', 'POST', {
      artifactPath: 'chapters/01.md',
      brief: 'Clarify the opening.',
      schedule: { kind: 'once', at: '2027-01-02T00:00:00.000Z', timezone: 'UTC' },
    })))
    expect(createResponse.status).toBe(201)
    expect(mocks.service.create).toHaveBeenCalledWith(expect.objectContaining({
      artifactPath: 'chapters/01.md',
      brief: 'Clarify the opening.',
    }))
  })

  it('starts the persisted scheduler before listing loops', async () => {
    mocks.service.list.mockResolvedValue([])
    const response = await handlers(LoopsRoute).GET(context(request('loops')))
    expect(response.status).toBe(200)
    expect(mocks.service.startScheduler).toHaveBeenCalledOnce()
  })

  it('maps service validation failures to a client error', async () => {
    mocks.service.create.mockRejectedValue(new Error('Artifact must be Markdown.'))
    const response = await handlers(LoopsRoute).POST(context(request('loops', 'POST', {
      artifactPath: 'chapters/01.txt', brief: 'Brief',
    })))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ detail: 'Artifact must be Markdown.' })
  })

  it('returns job detail and draft; missing jobs return 404', async () => {
    mocks.service.get.mockResolvedValue({ id: 'loop-a' })
    mocks.service.handback.mockResolvedValue(null)
    mocks.service.draft.mockResolvedValue({ content: 'draft' })
    const response = await handlers(LoopRoute).GET(context(request('loops/loop-a'), { id: 'loop-a' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ job: { id: 'loop-a' }, draft: { content: 'draft' }, handback: null })

    mocks.service.get.mockResolvedValue(null)
    const missing = await handlers(LoopRoute).GET(context(request('loops/missing'), { id: 'missing' }))
    expect(missing.status).toBe(404)
  })

  it('serves an SSE response and tails events after the requested sequence', async () => {
    mocks.service.events.mockResolvedValueOnce([{ seq: 7, type: 'status', at: 'now', payload: { status: 'running' } }])
    mocks.service.get.mockResolvedValue({ id: 'loop-a', status: 'running', updatedAt: 'now', finishedAt: null } as never)
    const response = await handlers(EventsRoute).GET(context(request('loops/loop-a/events?after=6'), { id: 'loop-a' }))
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const reader = response.body?.getReader()
    const chunk = await reader?.read()
    expect(new TextDecoder().decode(chunk?.value)).toContain('"seq":7')
    await reader?.cancel()
    expect(mocks.service.events).toHaveBeenCalledWith('loop-a', 6)
  })

  it('ends the stream when an event brings the job to a terminal status', async () => {
    mocks.service.events.mockResolvedValueOnce([{ seq: 8, type: 'handback', at: 'now', payload: {} }])
    mocks.service.get.mockResolvedValue({ id: 'loop-a', status: 'ready', updatedAt: 'now', finishedAt: 'now' } as never)
    const response = await handlers(EventsRoute).GET(context(request('loops/loop-a/events?after=0'), { id: 'loop-a' }))
    const reader = response.body?.getReader()
    const chunks: string[] = []
    for (;;) {
      const { done, value } = await reader!.read()
      if (done) break
      chunks.push(new TextDecoder().decode(value))
    }
    const body = chunks.join('')
    expect(body).toContain('"seq":8')
    expect(body).toContain('event: end')
    expect(mocks.service.events).toHaveBeenCalledWith('loop-a', 0)
  })

  it('ends the stream when a needs_input job is encountered', async () => {
    mocks.service.events.mockResolvedValueOnce([{ seq: 1, type: 'needs_input', at: 'now', payload: {} }])
    mocks.service.get.mockResolvedValue({ id: 'loop-a', status: 'needs_input', updatedAt: 'now', finishedAt: null } as never)
    const response = await handlers(EventsRoute).GET(context(request('loops/loop-a/events?after=0'), { id: 'loop-a' }))
    const reader = response.body?.getReader()
    const chunks: string[] = []
    for (;;) {
      const { done, value } = await reader!.read()
      if (done) break
      chunks.push(new TextDecoder().decode(value))
    }
    expect(chunks.join('')).toContain('event: end')
  })

  it('ends immediately when a terminal job has no new events', async () => {
    mocks.service.events.mockResolvedValueOnce([])
    mocks.service.get.mockResolvedValue({ id: 'loop-a', status: 'failed', updatedAt: 'now', finishedAt: 'now' } as never)
    const response = await handlers(EventsRoute).GET(context(request('loops/loop-a/events?after=0'), { id: 'loop-a' }))
    const reader = response.body?.getReader()
    const chunks: string[] = []
    for (;;) {
      const { done, value } = await reader!.read()
      if (done) break
      chunks.push(new TextDecoder().decode(value))
    }
    expect(chunks.join('')).toContain('event: end')
  })

  it('sends a loop_error event and closes when the store throws', async () => {
    mocks.service.events.mockRejectedValueOnce(new Error('Do not know how to serialize a BigInt'))
    const response = await handlers(EventsRoute).GET(context(request('loops/loop-a/events?after=0'), { id: 'loop-a' }))
    const reader = response.body?.getReader()
    const chunks: string[] = []
    for (;;) {
      const { done, value } = await reader!.read()
      if (done) break
      chunks.push(new TextDecoder().decode(value))
    }
    const body = chunks.join('')
    expect(body).toContain('event: loop_error')
    expect(body).toContain('Do not know how to serialize a BigInt')
    expect(body).not.toContain('event: error')
  })

  it('forwards cancel, resume, accept, and reject requests', async () => {
    mocks.service.cancel.mockResolvedValue(undefined)
    mocks.service.resume.mockResolvedValue({ id: 'loop-a', status: 'queued' })
    mocks.service.get.mockResolvedValue({ id: 'loop-a' })
    mocks.service.acceptCurrent.mockResolvedValue({ status: 'merged', merged: 'draft', conflicts: 0 })
    mocks.service.reject.mockResolvedValue(undefined)

    const cancelled = await handlers(CancelRoute).POST(context(request('loops/loop-a/cancel', 'POST'), { id: 'loop-a' }))
    const resumed = await handlers(ResumeRoute).POST(context(request('loops/loop-a/resume', 'POST', { answer: 'Take option B.' }), { id: 'loop-a' }))
    const accepted = await handlers(AcceptRoute).POST(context(request('loops/loop-a/accept', 'POST', {}), { id: 'loop-a' }))
    const rejected = await handlers(RejectRoute).POST(context(request('loops/loop-a/reject', 'POST'), { id: 'loop-a' }))

    expect(cancelled.status).toBe(200)
    expect(resumed.status).toBe(200)
    expect(accepted.status).toBe(200)
    expect(rejected.status).toBe(200)
    expect(mocks.service.resume).toHaveBeenCalledWith('loop-a', 'Take option B.')
    expect(mocks.service.acceptCurrent).toHaveBeenCalledWith('loop-a')
  })

  it('returns conflict responses without applying the merge', async () => {
    mocks.service.get.mockResolvedValue({ id: 'loop-a' })
    mocks.service.acceptCurrent.mockResolvedValue({ status: 'conflict', merged: 'partial', conflicts: 1, hunks: [] })
    const response = await handlers(AcceptRoute).POST(context(request('loops/loop-a/accept', 'POST', {}), { id: 'loop-a' }))
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ requiresResolution: true, conflicts: 1 })
  })

  it('forwards the displayed current-source hash to explicit stale confirmation', async () => {
    mocks.service.confirmAccept.mockResolvedValue({ status: 'merged', merged: 'accepted', conflicts: 0, hunks: [] })
    const response = await handlers(ConfirmAcceptRoute).POST(context(request('loops/loop-a/accept/confirm', 'POST', {
      expectedCurrentHash: 'shown-hash',
    }), { id: 'loop-a' }))

    expect(response.status).toBe(200)
    expect(mocks.service.confirmAccept).toHaveBeenCalledWith('loop-a', 'shown-hash')
  })

  it('returns 404 when a draft is absent', async () => {
    mocks.service.draft.mockResolvedValue(null)
    const response = await handlers(DraftRoute).GET(context(request('loops/missing/draft'), { id: 'missing' }))
    expect(response.status).toBe(404)
  })

  it('delivers events pushed via notifyLoop without waiting for the safety poll', async () => {
    // Start with no backlog; the stream stays open (job is running).
    mocks.service.events.mockResolvedValue([])
    mocks.service.get.mockResolvedValue({ id: 'loop-push', status: 'running', updatedAt: 'now', finishedAt: null } as never)
    const response = await handlers(EventsRoute).GET(context(request('loops/loop-push/events?after=0'), { id: 'loop-push' }))
    const reader = response.body?.getReader()

    // Notify the stream; the route should poll and find the backlog.
    mocks.service.events.mockResolvedValueOnce([{ seq: 9, type: 'chunk', at: 'now', payload: { text: 'pushed' } }])
    notifyLoop('loop-push')

    // Read the delivered chunk (give the microtask queue a turn).
    const chunk = await reader!.read()
    const body = new TextDecoder().decode(chunk.value ?? new Uint8Array())
    expect(body).toContain('"seq":9')
    expect(body).toContain('pushed')
    await reader?.cancel()
  })

  it('unsubscribes after the stream ends', async () => {
    mocks.service.events.mockResolvedValue([])
    mocks.service.get.mockResolvedValue({ id: 'loop-end', status: 'ready', updatedAt: 'now', finishedAt: 'now' } as never)
    expect(listenerCount('loop-end')).toBe(0)
    const response = await handlers(EventsRoute).GET(context(request('loops/loop-end/events?after=0'), { id: 'loop-end' }))
    const reader = response.body?.getReader()
    const chunks: string[] = []
    for (;;) {
      const { done, value } = await reader!.read()
      if (done) break
      chunks.push(new TextDecoder().decode(value))
    }
    expect(chunks.join('')).toContain('event: end')
    expect(listenerCount('loop-end')).toBe(0)
  })

  it('coalesces a burst of notifications into a single poll', async () => {
    mocks.service.events.mockResolvedValue([])
    mocks.service.get.mockResolvedValue({ id: 'loop-burst', status: 'running', updatedAt: 'now', finishedAt: null } as never)
    const response = await handlers(EventsRoute).GET(context(request('loops/loop-burst/events?after=0'), { id: 'loop-burst' }))
    const reader = response.body?.getReader()

    // Fire 20 notifications before the first poll completes.
    for (let i = 0; i < 20; i++) notifyLoop('loop-burst')

    // events should be called at most twice (initial + one coalesced follow-up).
    await reader?.cancel()
    expect(mocks.service.events).toHaveBeenCalledTimes(1)
  })
})
