import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, json, readJson } from '../server/http.server'
import { loopServiceForRequest } from '../server/writing-loop/runtime.server'

export const Route = createFileRoute('/api/loops/$id')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const service = await loopServiceForRequest(request)
          await service.startScheduler()
          const job = await service.get(params.id)
          if (!job) return err(404, 'Writing loop not found.')
          const [draft, handback] = await Promise.all([service.draft(params.id), service.handback(params.id)])
          return json({ job, draft, handback })
        } catch (error) {
          return err(500, errMsg(error))
        }
      },
      PATCH: async ({ request, params }) => {
        const body = await readJson(request)
        try {
          const service = await loopServiceForRequest(request, body)
          const job = await service.reschedule(params.id, String(body.at ?? ''), String(body.timezone ?? 'UTC'))
          return json({ job })
        } catch (error) {
          return err(400, errMsg(error))
        }
      },
      DELETE: async ({ request, params }) => {
        try {
          const service = await loopServiceForRequest(request)
          await service.reject(params.id)
          return json({ success: true })
        } catch (error) {
          return err(400, errMsg(error))
        }
      },
      POST: async ({ request, params }) => {
        const body = await readJson(request)
        try {
          const service = await loopServiceForRequest(request, body)
          if (body.action === 'retry') return json({ job: await service.retryJob(params.id) })
          return err(400, 'Unknown loop action.')
        } catch (error) {
          return err(400, errMsg(error))
        }
      },
    },
  },
})
