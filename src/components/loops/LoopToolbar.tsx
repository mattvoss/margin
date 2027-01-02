import { useState } from 'react'
import { Activity, FilePlus2, PanelRightOpen } from 'lucide-react'
import { Toolbar, ToolbarButton, ToolbarGroup } from '@/components/ui/toolbar'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { LoopStatusBadge } from './LoopStatusBadge'
import { useLoops } from './useLoops'
import { RunLoopDialog } from './RunLoopDialog'
import { LoopsPanel } from './LoopsPanel'
import { useSettingsStore } from '../../stores/settingsStore'
import { workspacePayload } from '../../lib/workspace'

export function LoopToolbar({ artifactPath }: { artifactPath: string | null }) {
  const linkedWorkspaceDir = useSettingsStore((state) => state.settings.linked_workspace_dir)
  const workspaceKey = useSettingsStore.persist.hasHydrated() ? linkedWorkspaceDir ?? 'sample' : 'hydrating'
  const workspace = workspacePayload(workspaceKey === 'sample' ? null : workspaceKey === 'hydrating' ? 'workspace-hydration-pending' : workspaceKey)
  const [runOpen, setRunOpen] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const { jobs, loading, error, refresh } = useLoops()
  const fileJobs = artifactPath ? jobs.filter((job) => job.artifactPath === artifactPath) : []
  const activeJob = fileJobs.find((job) => ['scheduled', 'queued', 'running', 'needs_input', 'ready'].includes(job.status))
  const activeCount = jobs.filter((job) => ['queued', 'running', 'needs_input'].includes(job.status)).length
  const hasBlockingJob = fileJobs.some((job) => ['scheduled', 'queued', 'running', 'needs_input', 'ready'].includes(job.status))

  const startLoop = () => {
    if (!artifactPath) return
    if (hasBlockingJob) {
      setPanelOpen(true)
      return
    }
    setRunOpen(true)
  }

  return (
    <>
      <TooltipProvider>
        <Toolbar aria-label="Document actions" className="min-h-9 w-full justify-start rounded-none border-x-0 border-t-0 bg-background/90 px-3 py-1.5">
          <ToolbarGroup aria-label="Writing loop actions" className="w-full">
            <Tooltip>
              <TooltipTrigger render={<ToolbarButton aria-label="Open writing loops" onClick={() => setPanelOpen(true)} />}>
                <Activity aria-hidden="true" />
                {activeCount > 0 && <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary ring-2 ring-background" />}
                {fileJobs.filter((job) => ['failed', 'missed'].includes(job.status)).length > 0 && <span aria-hidden="true" className="absolute -left-0.5 -top-0.5 size-2 rounded-full bg-destructive ring-2 ring-background" />}
              </TooltipTrigger>
              <TooltipContent>Writing loops{activeCount ? ` · ${activeCount} active` : ''}</TooltipContent>
            </Tooltip>
            {activeJob && <button type="button" onClick={() => setPanelOpen(true)} aria-label={`Open writing loop status: ${activeJob.status}`} className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><LoopStatusBadge status={activeJob.status} /></button>}
            {loading && !activeJob && <span className="text-[11px] text-muted-foreground">Checking loops…</span>}
            {error && <button type="button" className="text-[11px] text-destructive underline" onClick={() => void refresh()}>Loop status unavailable · retry</button>}
            {artifactPath && (
              <Tooltip>
              <TooltipTrigger render={<ToolbarButton onClick={startLoop} disabled={!loading && hasBlockingJob} aria-label={activeJob ? `Writing loop ${activeJob.status}` : 'Run writing loop'} />}>
                  <FilePlus2 aria-hidden="true" /> Run writing loop
                </TooltipTrigger>
                <TooltipContent>Draft, independently review, and revise a separate copy</TooltipContent>
              </Tooltip>
            )}
            <span className="ml-auto text-[11px] text-muted-foreground">{artifactPath ?? 'No document selected'}</span>
            <Tooltip>
              <TooltipTrigger render={<ToolbarButton aria-label="Show writing loops" onClick={() => setPanelOpen(true)} />}>
                <PanelRightOpen aria-hidden="true" />
              </TooltipTrigger>
              <TooltipContent>Show writing loops</TooltipContent>
            </Tooltip>
          </ToolbarGroup>
        </Toolbar>
      </TooltipProvider>
      <RunLoopDialog key={`${artifactPath ?? 'none'}:${runOpen}:${workspaceKey}`} artifactPath={artifactPath} workspace={workspace} open={runOpen} onOpenChange={setRunOpen} />
      <LoopsPanel key={workspaceKey} open={panelOpen} onOpenChange={setPanelOpen} jobs={jobs} workspace={workspace} loading={loading} error={error} onRefresh={refresh} />
    </>
  )
}

