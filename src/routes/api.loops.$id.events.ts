import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, sse, sseNamed } from '../server/http.server'
import { loopServiceForRequest } from '../server/writing-loop/runtime.server'
import { subscribeLoop } from '../server/writing-loop/loop-events.server'
import type { LoopStatus } from '../server/writing-loop/loop-store.server'

const TERMINAL_OR_PAUSED_STATUSES: ReadonlySet<LoopStatus> =
  new Set<LoopStatus>(['ready', 'accepted', 'rejected', 'failed', 'cancelled', 'needs_input'])

const SAFETY_POLL_INTERVAL_MS = 5_000

export const Route = createFileRoute('/api/loops/$id/events')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const service = await loopServiceForRequest(request)
          await service.startScheduler()
          const afterParam = Number(new URL(request.url).searchParams.get('after') ?? 0)
          const after = Number.isSafeInteger(afterParam) && afterParam > 0 ? afterParam : 0
          const encoder = new TextEncoder()
          let closed = false
          let safetyTimer: ReturnType<typeof setInterval> | undefined
          let pollInProgress = false
          let pendingNotify = false
          let lastSeq = Number.isFinite(after) && after > 0 ? after : 0
          let unsubscribe: (() => void) | undefined
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const send = (data: unknown) => {
                if (closed) return
                controller.enqueue(encoder.encode(sse(data)))
              }
              const sendNamed = (name: string, data: unknown) => {
                if (closed) return
                controller.enqueue(encoder.encode(sseNamed(name, data)))
              }
              const close = () => {
                closed = true
                if (safetyTimer) clearInterval(safetyTimer)
                unsubscribe?.()
                unsubscribe = undefined
                try { controller.close() } catch { /* stream already closed */ }
              }
              const poll = async () => {
                if (closed || pollInProgress) {
                  if (pollInProgress) pendingNotify = true
                  return
                }
                pollInProgress = true
                try {
                  const events = await service.events(params.id, lastSeq)
                  for (const event of events) {
                    lastSeq = Math.max(lastSeq, event.seq)
                    send(event)
                  }
                  const job = await service.get(params.id)
                  if (job && TERMINAL_OR_PAUSED_STATUSES.has(job.status)) {
                    sendNamed('end', { seq: lastSeq, at: job.finishedAt ?? job.updatedAt ?? new Date().toISOString() })
                    close()
                  }
                } catch (error) {
                  sendNamed('loop_error', { message: errMsg(error) })
                  close()
                } finally {
                  pollInProgress = false
                  if (pendingNotify && !closed) {
                    pendingNotify = false
                    void poll()
                  }
                }
              }
              const onNotify = () => {
                void poll()
              }
              unsubscribe = subscribeLoop(params.id, onNotify)
              void poll()
              safetyTimer = setInterval(() => void poll(), SAFETY_POLL_INTERVAL_MS)
              request.signal.addEventListener('abort', close, { once: true })
            },
            cancel() {
              closed = true
              if (safetyTimer) clearInterval(safetyTimer)
              unsubscribe?.()
              unsubscribe = undefined
            },
          })
          return new Response(stream, {
            headers: {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache, no-transform',
              Connection: 'keep-alive',
            },
          })
        } catch (error) {
          return err(500, errMsg(error))
        }
      },
    },
  },
})
