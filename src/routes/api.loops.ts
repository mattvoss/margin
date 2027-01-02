import { createFileRoute } from '@tanstack/react-router'
import { err, errMsg, json, readJson } from '../server/http.server'
import { loopServiceForRequest } from '../server/writing-loop/runtime.server'

export const Route = createFileRoute('/api/loops')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const service = await loopServiceForRequest(request)
          await service.startScheduler()
          const statusParam = new URL(request.url).searchParams.get('status')
          const supportedStatuses = ['scheduled', 'queued', 'running', 'needs_input', 'ready', 'failed', 'cancelled', 'accepted', 'rejected', 'missed', 'any']
          if (statusParam && !supportedStatuses.includes(statusParam)) return err(400, 'Unknown writing loop status filter.')
          const jobs = await service.list(statusParam as never)
          return json({ jobs })
        } catch (error) {
          return err(500, errMsg(error))
        }
      },
      POST: async ({ request }) => {
        const body = await readJson(request)
        try {
          const service = await loopServiceForRequest(request, body)
          await service.startScheduler()
          const result = await service.create({
            artifactPath: String(body.artifactPath ?? ''),
            unsavedChanges: body.unsavedChanges === true,
            artifactType: body.artifactType as never,
            brief: String(body.brief ?? ''),
            fixed: typeof body.fixed === 'string' ? body.fixed : undefined,
            open: typeof body.open === 'string' ? body.open : undefined,
            targetReader: typeof body.targetReader === 'string' ? body.targetReader : undefined,
            roundCap: typeof body.roundCap === 'number' ? body.roundCap : undefined,
            schedule: body.schedule as never,
            roleModelRefs: body.roleModelRefs as Record<string, string> | undefined,
          })
          return json(result, 201)
        } catch (error) {
          return err(400, errMsg(error))
        }
      },
    },
  },
})
