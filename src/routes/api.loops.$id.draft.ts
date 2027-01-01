import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, json } from '../server/http.server'
import { loopServiceForRequest } from '../server/writing-loop/runtime.server'

export const Route = createFileRoute('/api/loops/$id/draft')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          const service = await loopServiceForRequest(request)
          await service.startScheduler()
          const draft = await service.draft(params.id)
          if (!draft) return err(404, 'Writing loop draft not found.')
          return json(draft)
        } catch (error) {
          return err(500, errMsg(error))
        }
      },
    },
  },
})
