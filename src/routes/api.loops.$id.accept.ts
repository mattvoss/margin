import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, json, readJson } from '../server/http.server'
import { loopServiceForRequest } from '../server/writing-loop/runtime.server'

export const Route = createFileRoute('/api/loops/$id/accept')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const body = await readJson(request)
        try {
          const service = await loopServiceForRequest(request, body)
          await service.startScheduler()
          const job = await service.get(params.id)
          if (!job) return err(404, 'Writing loop not found.')
          const merged = await service.acceptCurrent(params.id)
          if (merged.status === 'stale') return json({ ...merged, requiresConfirmation: true }, 409)
          if (merged.status === 'conflict') return json({ ...merged, requiresResolution: true }, 409)
          if (merged.status !== 'merged') return err(404, 'Draft not found.')
          return json({ success: true, conflicts: merged.conflicts })
        } catch (error) {
          return err(400, errMsg(error))
        }
      },
    },
  },
})
