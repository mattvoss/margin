import { useState } from 'react'
import { Activity, ArrowUpRight, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { LoopStatusBadge } from './LoopStatusBadge'
import type { WritingLoopJob } from './useLoops'
import { LoopDetail } from './LoopDetail'
import type { workspacePayload } from '../../lib/workspace'

export function LoopsPanel({
  open,
  onOpenChange,
  jobs,
  workspace,
  onRefresh,
  loading,
  error,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  jobs: WritingLoopJob[]
  workspace: ReturnType<typeof workspacePayload>
  onRefresh: () => Promise<void>
  loading?: boolean
  error?: string | null
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selectedJob = jobs.find((job) => job.id === selectedId) ?? null
  const orderedJobs = [...jobs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

  const selectJob = (id: string) => {
    setSelectedId(id)
    void onRefresh()
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[min(92vw,780px)] max-w-none gap-0 sm:w-[min(72vw,980px)]">
        <SheetHeader className="pb-4 pr-12">
          <div className="flex items-center gap-2"><Activity aria-hidden="true" className="size-4 text-primary" /><SheetTitle>Writing loops</SheetTitle></div>
          <SheetDescription>Separate drafts, independent reviews, and a handback before anything changes in your document.</SheetDescription>
        </SheetHeader>
        <Separator />
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Writing loop runs" className={`${selectedJob ? 'hidden sm:flex' : 'flex'} w-full shrink-0 flex-col border-r border-border sm:w-64`}>
            <div className="flex items-center justify-between px-4 py-3">
              <span className="text-xs font-medium text-muted-foreground">WORKSPACE RUNS · {jobs.length}</span>
              <Button variant="ghost" size="icon-sm" aria-label="Refresh writing loops" onClick={() => void onRefresh()}><RefreshCw aria-hidden="true" className="size-3.5" /></Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {loading && <p className="px-4 py-2 text-xs text-muted-foreground" role="status">Refreshing writing loops…</p>}
              {loading && orderedJobs.length === 0 ? (
                <p className="px-4 py-10 text-center text-sm text-muted-foreground" role="status">Loading writing loops…</p>
              ) : error ? (
                <div className="px-4 py-10 text-center" role="alert"><p className="text-sm">Could not load writing loops.</p><p className="mt-1 text-xs text-muted-foreground">{error}</p><Button className="mt-3" size="sm" variant="outline" onClick={() => void onRefresh()}>Try again</Button></div>
              ) : orderedJobs.length === 0 ? (
                <div className="px-4 py-10 text-center" role="status">
                  <p className="text-sm font-medium">No writing loops yet</p>
                  <p className="mt-1 text-xs text-muted-foreground">Choose “Run writing loop” in an open document to start.</p>
                </div>
              ) : orderedJobs.map((job) => (
                <button
                  key={job.id}
                  type="button"
                  onClick={() => selectJob(job.id)}
                  aria-current={selectedId === job.id ? 'true' : undefined}
                  className={`flex w-full flex-col gap-1.5 border-b border-border px-4 py-3 text-left transition-colors hover:bg-muted/50 ${selectedId === job.id ? 'bg-muted' : ''}`}
                >
                  <span className="truncate text-sm font-medium">{job.artifactPath}</span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">{job.brief}</span>
                  <span className="flex items-center justify-between gap-2"><LoopStatusBadge status={job.status} /><span className="text-[10px] text-muted-foreground">{formatRelative(job.updatedAt)}</span></span>
                </button>
              ))}
            </div>
          </nav>
          <div className={`${selectedJob ? 'flex' : 'hidden sm:flex'} min-h-0 min-w-0 flex-1 flex-col`}>
            {selectedJob ? (
              <LoopDetail job={selectedJob} workspace={workspace} onBack={() => setSelectedId(null)} onChanged={onRefresh} />
            ) : (
              <div className="m-auto max-w-sm px-6 text-center text-muted-foreground">
                <ArrowUpRight className="mx-auto size-6 opacity-50" aria-hidden="true" />
                <p className="mt-3 text-sm">Select a loop to inspect its rounds, draft, and handback.</p>
              </div>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}


function formatRelative(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

