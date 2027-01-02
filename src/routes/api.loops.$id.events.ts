import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, sse } from '../server/http.server'
import { loopServiceForRequest } from '../server/writing-loop/runtime.server'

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
          let timer: ReturnType<typeof setInterval> | undefined
          let lastSeq = Number.isFinite(after) && after > 0 ? after : 0
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const send = (data: unknown) => {
                if (!closed) controller.enqueue(encoder.encode(sse(data)))
              }
              const poll = async () => {
                if (closed) return
                try {
                  const events = await service.events(params.id, lastSeq)
                  for (const event of events) {
                    lastSeq = Math.max(lastSeq, event.seq)
                    send(event)
                  }
                } catch (error) {
                  send(`event: error\ndata: ${JSON.stringify({ message: errMsg(error) })}\n\n`)
                  close()
                }
              }
              const close = () => {
                closed = true
                if (timer) clearInterval(timer)
                try { controller.close() } catch { /* stream already closed */ }
              }
              void poll()
              timer = setInterval(() => void poll(), 750)
              request.signal.addEventListener('abort', close, { once: true })
            },
            cancel() {
              closed = true
              if (timer) clearInterval(timer)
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
