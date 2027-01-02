import { useCallback, useEffect, useState } from 'react'
import { API_BASE, apiFetch } from '../../lib/api'
import { useSettingsStore } from '../../stores/settingsStore'
import { workspacePayload } from '../../lib/workspace'
import type { LoopStatus } from './LoopStatusBadge'

export interface WritingLoopJob {
  id: string
  artifactPath: string
  artifactType: string
  status: LoopStatus
  brief: string
  roundCap: number
  scheduleKind: 'now' | 'once' | 'cron'
  nextRunAt: string | null
  timezone: string
  stopReason: string | null
  createdAt: string
  updatedAt: string
  baseSnapshotPath?: string | null
}

interface LoopListResponse { jobs: WritingLoopJob[] }

export function useLoops() {
  const linkedWorkspaceDir = useSettingsStore((state) => state.settings.linked_workspace_dir)
  const currentWorkspaceKey = useSettingsStore.persist.hasHydrated()
    ? linkedWorkspaceDir ?? 'sample'
    : null
  const workspaceSelector = useSettingsStore.persist.hasHydrated()
    ? linkedWorkspaceDir
    : 'workspace-hydration-pending'
  const workspace = workspacePayload(workspaceSelector === 'workspace-hydration-pending' ? 'workspace-hydration-pending' : workspaceSelector)
  const [jobs, setJobs] = useState<WritingLoopJob[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [jobsWorkspaceKey, setJobsWorkspaceKey] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const res = await apiFetch(`${API_BASE}/api/loops?linked_workspace_dir=${encodeURIComponent(workspace.linked_workspace_dir ?? '')}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(`Loop list failed (${res.status})`)
      const raw: unknown = await res.json()
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray((raw as { jobs?: unknown }).jobs)) {
        throw new Error('Loop list response was invalid.')
      }
      const data = raw as LoopListResponse
      if (!data.jobs.every(isWritingLoopJob)) throw new Error('Loop list contained an invalid job.')
      setJobs(data.jobs)
      setJobsWorkspaceKey(currentWorkspaceKey)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [currentWorkspaceKey, workspace.linked_workspace_dir])

  useEffect(() => {
    if (!useSettingsStore.persist.hasHydrated()) return
    // Network loading is an external synchronization effect; refresh updates
    // React state only after its asynchronous response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => window.clearInterval(timer)
  }, [refresh, workspaceSelector])

  const workspaceMatches = currentWorkspaceKey !== null && currentWorkspaceKey === jobsWorkspaceKey
  return { jobs: workspaceMatches ? jobs : [], loading: loading || !workspaceMatches, error: workspaceMatches ? error : null, refresh, setJobs }
}

function isWritingLoopJob(value: unknown): value is WritingLoopJob {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const job = value as Record<string, unknown>
  return typeof job.id === 'string' && typeof job.artifactPath === 'string'
    && typeof job.brief === 'string' && typeof job.status === 'string'
    && typeof job.updatedAt === 'string'
}

