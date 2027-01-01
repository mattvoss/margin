import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, json, readJson } from '../server/http.server'
import { loopServiceForRequest } from '../server/writing-loop/runtime.server'

export const Route = createFileRoute('/api/loops/$id/accept/confirm')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const body = await readJson(request)
        try {
          const service = await loopServiceForRequest(request, body)
          const result = await service.confirmAccept(params.id, String(body.expectedCurrentHash ?? ''))
          if (result.status === 'stale') return json({ ...result, requiresResolution: true }, 409)
          if (result.status === 'conflict') return json({ ...result, requiresResolution: true }, 409)
          if (result.status !== 'merged') return err(404, 'Draft not found.')
          return json({ success: true })
        } catch (error) {
          return err(400, errMsg(error))
        }
      },
    },
  },
})
