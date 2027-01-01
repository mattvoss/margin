import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, json } from '../server/http.server'
import { loopServiceForRequest } from '../server/writing-loop/runtime.server'

export const Route = createFileRoute('/api/loops/$id/reject')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          const service = await loopServiceForRequest(request)
          await service.startScheduler()
          await service.reject(params.id)
          return json({ success: true })
        } catch (error) {
          return err(400, errMsg(error))
        }
      },
    },
  },
})
