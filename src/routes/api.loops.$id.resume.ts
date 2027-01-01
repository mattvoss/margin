import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, json, readJson } from '../server/http.server'
import { loopServiceForRequest } from '../server/writing-loop/runtime.server'

export const Route = createFileRoute('/api/loops/$id/resume')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const body = await readJson(request)
        try {
          const service = await loopServiceForRequest(request, body)
          await service.startScheduler()
          const job = await service.resume(params.id, String(body.answer ?? ''))
          return json({ job })
        } catch (error) {
          return err(400, errMsg(error))
        }
      },
    },
  },
})
