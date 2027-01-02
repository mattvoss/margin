import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, BookOpenText, FileDiff, ListChecks, ScrollText, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { toast } from '../../stores/toastStore'
import { API_BASE, apiFetch } from '../../lib/api'
import type { workspacePayload } from '../../lib/workspace'
import { DiffPane } from './DiffPane'
import { LoopStatusBadge } from './LoopStatusBadge'
import type { WritingLoopJob } from './useLoops'
import { cleanRead as cleanReadMarkdown } from '../../lib/skills/cleanRead'
import { groupEvents, type LoopEvent } from './groupEvents'

interface LoopDraft {
  content: string
  base: string
  path: string
  currentSourceHash: string
  currentSource: string
  previewContent: string
  stale: boolean
  conflicts: number
  invalidDraft: boolean
}
interface LoopDetailPayload {
  job: WritingLoopJob & { stopReason?: string | null }
  draft: LoopDraft | null
  handback: Handback | null
}
interface Handback {
  stoppingReason: string
  roundsCompleted: number
  changesByRound?: string[]
  openDefects?: Array<{ quote?: string; defect: string; consequence?: string; options?: string[] }>
  authorDecisions?: Array<{ question: string; options: string[] }>
  needsInput?: { question: string; options?: string[]; blocking?: boolean }
}

interface StalePreview {
  content: string
  conflicts: number
  currentSourceHash: string
  source: string
}

export function LoopDetail({ job: initialJob, workspace, onBack, onChanged }: { job: WritingLoopJob; workspace: ReturnType<typeof workspacePayload>; onBack: () => void; onChanged: () => Promise<void> }) {
  const [detail, setDetail] = useState<LoopDetailPayload | null>(null)
  const [handback, setHandback] = useState<Handback | null>(null)
  const [events, setEvents] = useState<LoopEvent[]>([])
  const lastSeq = useRef(0)
  const activeJobId = useRef(initialJob.id)
  const activeWorkspace = useRef(workspace.linked_workspace_dir)
  const pendingEvents = useRef<LoopEvent[]>([])
  const reconnectTimer = useRef<number | null>(null)
  const eventSource = useRef<EventSource | null>(null)
  const reconnectDelay = useRef(1000)
  const eventJobId = initialJob.id
  const [tab, setTab] = useState('overview')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(true)
  const [stalePreview, setStalePreview] = useState<StalePreview | null>(null)
  const [cleanRead, setCleanRead] = useState(false)
  const logEndRef = useRef<HTMLDivElement | null>(null)

  const refreshDetail = useCallback(async () => {
    const targetJobId = initialJob.id
    const targetWorkspace = workspace.linked_workspace_dir
    if (activeJobId.current !== initialJob.id || activeWorkspace.current !== workspace.linked_workspace_dir) {
      activeJobId.current = initialJob.id
      activeWorkspace.current = workspace.linked_workspace_dir
      lastSeq.current = 0
      pendingEvents.current = []
      void Promise.resolve().then(() => {
        if (activeJobId.current !== initialJob.id || activeWorkspace.current !== workspace.linked_workspace_dir) return
        setEvents([])
        setStalePreview(null)
      })
    }
    setLoadingDetail(true)
    try {
      const response = await apiFetch(`${API_BASE}/api/loops/${encodeURIComponent(targetJobId)}?linked_workspace_dir=${encodeURIComponent(targetWorkspace ?? '')}`)
      if (!response.ok) throw new Error(`Could not load loop details (${response.status}).`)
      const value: unknown = await response.json()
      if (!isLoopDetailPayload(value)) throw new Error('Loop detail response was invalid.')
      const next = value
      if (activeJobId.current !== targetJobId || activeWorkspace.current !== targetWorkspace) return
      setDetail(next)
      setHandback(next.handback as Handback | null)
      setError(null)
    } catch (cause) {
      if (activeJobId.current !== targetJobId || activeWorkspace.current !== targetWorkspace) return
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      toast.error(message)
      throw cause
    } finally {
      if (activeJobId.current === targetJobId && activeWorkspace.current === targetWorkspace) setLoadingDetail(false)
    }
  }, [initialJob.id, workspace.linked_workspace_dir])

  useEffect(() => {
    // Network request synchronizes loop details from the server.
    void Promise.resolve().then(() => refreshDetail()).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
  }, [refreshDetail])

  useEffect(() => {
    let disposed = false
    const connectedJobId = eventJobId
    const connectedWorkspace = workspace.linked_workspace_dir
    const connect = () => {
      if (disposed) return
      eventSource.current = new EventSource(`${API_BASE}/api/loops/${encodeURIComponent(connectedJobId)}/events?after=${lastSeq.current}&linked_workspace_dir=${encodeURIComponent(connectedWorkspace ?? '')}`)
      eventSource.current.onmessage = (message) => {
        if (disposed) return
        reconnectDelay.current = 1000
        try {
          const event = JSON.parse(message.data) as LoopEvent
          if (typeof event.seq !== 'number' || typeof event.type !== 'string') return
          pendingEvents.current.push(event)
          lastSeq.current = Math.max(lastSeq.current, event.seq)
          if (activeJobId.current === connectedJobId && activeWorkspace.current === connectedWorkspace && ['handback', 'status', 'needs_input', 'finding', 'round_started', 'spawn_done'].includes(event.type)) {
            void refreshDetail().catch(() => undefined)
          }
        } catch {
          // Malformed/unrecognized events are ignored; the next durable seq is retried.
        }
      }
      eventSource.current.onerror = () => {
        eventSource.current?.close()
        if (!disposed) {
          reconnectTimer.current = window.setTimeout(connect, reconnectDelay.current)
          reconnectDelay.current = Math.min(reconnectDelay.current * 2, 30000)
        }
      }
    }

    connect()
    return () => {
      disposed = true
      if (reconnectTimer.current !== null) window.clearTimeout(reconnectTimer.current)
      eventSource.current?.close()
    }
  }, [eventJobId, refreshDetail, workspace.linked_workspace_dir])

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (pendingEvents.current.length === 0) return
      const nextEvents = pendingEvents.current
      pendingEvents.current = []
      setEvents((previous) => {
        const knownSeqs = new Set(previous.map((event) => event.seq))
        return [...previous, ...nextEvents.filter((event) => !knownSeqs.has(event.seq))]
          .sort((left, right) => left.seq - right.seq)
      })
    }, 100)

    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (events.length === 0) return
    const container = logEndRef.current?.parentElement
    if (!container) return
    // Only auto-scroll when already at (or near) the bottom of the list.
    const { scrollHeight, scrollTop, clientHeight } = container
    const nearBottom = scrollHeight - scrollTop <= clientHeight + 24
    if (nearBottom) {
      logEndRef.current?.scrollIntoView({ block: 'end' })
    }
  }, [events])

  const act = async (action: string, payload: Record<string, unknown> = {}) => {
    setBusy(true)
    setError(null)
    try {
      const endpoint = action === 'accept/confirm'
        ? `${API_BASE}/api/loops/${encodeURIComponent(initialJob.id)}/accept/confirm`
        : action === 'retry'
          ? `${API_BASE}/api/loops/${encodeURIComponent(initialJob.id)}`
          : `${API_BASE}/api/loops/${encodeURIComponent(initialJob.id)}/${action}`
      const requestPayload = action === 'retry' ? { ...payload, action: 'retry', ...workspace } : { ...payload, ...workspace }
      const response = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestPayload),
      })
      if (action === 'retry' && !response.ok) throw await responseError(response, 'Retry failed')
      const raw: unknown = await response.json().catch(() => ({}))
      const data = raw && typeof raw === 'object' && !Array.isArray(raw)
        ? raw as { detail?: string; requiresResolution?: boolean; requiresConfirmation?: boolean; status?: string; merged?: string; conflicts?: number; currentSourceHash?: string }
        : {}
      if (response.status === 409 && (data.requiresResolution || data.requiresConfirmation)) {
        if (data.status === 'stale' && typeof data.merged === 'string') {
          const latest = await apiFetch(`${API_BASE}/api/loops/${encodeURIComponent(initialJob.id)}/draft?linked_workspace_dir=${encodeURIComponent(workspace.linked_workspace_dir ?? '')}`)
          const draftPreview = latest.ok ? await readLoopDraft(latest) : null
          setStalePreview({
            content: draftPreview?.previewContent ?? data.merged,
            conflicts: data.conflicts ?? 0,
            currentSourceHash: data.currentSourceHash ?? draftPreview?.currentSourceHash ?? '',
            source: draftPreview?.currentSource ?? '',
          })
        } else if (data.status === 'conflict') {
          const latest = await apiFetch(`${API_BASE}/api/loops/${encodeURIComponent(initialJob.id)}/draft?linked_workspace_dir=${encodeURIComponent(workspace.linked_workspace_dir ?? '')}`)
          if (latest.ok) {
            const draftPreview = await readLoopDraft(latest)
            if (!draftPreview) throw new Error('Could not load the updated conflict preview.')
            setStalePreview({ content: data.merged ?? draftPreview.previewContent, conflicts: data.conflicts ?? draftPreview.conflicts, currentSourceHash: draftPreview.currentSourceHash, source: draftPreview.currentSource })
          }
        }
        setError(data.requiresConfirmation
          ? 'The live document changed while the loop ran. Review this merged preview, then explicitly confirm it.'
          : 'The proposed draft overlaps your edits. Review the conflict hunks; the live file remains unchanged.')
        setTab('draft')
        await refreshDetail()
        return
      }
      if (!response.ok) throw new Error(data.detail ?? `Action failed (${response.status}).`)
      await refreshDetail()
      setStalePreview(null)
      await onChanged()
      toast.success(action === 'accept' || action === 'accept/confirm' ? 'Loop draft accepted' : action === 'retry' ? 'Loop retried' : `Loop ${action}`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const job = detail?.job ?? initialJob
  const draft = detail?.draft
  const pendingInput = job.status === 'needs_input'
  const isLive = job.status === 'queued' || job.status === 'running'
  const canReject = ['ready', 'needs_input', 'failed'].includes(job.status)
  const canCancel = ['queued', 'running', 'scheduled', 'needs_input'].includes(job.status)
  const canRetry = ['failed', 'missed', 'cancelled'].includes(job.status)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        <Button variant="ghost" size="icon-sm" className="sm:hidden" aria-label="Back to loops" onClick={onBack}><ArrowLeft /></Button>
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{job.artifactPath}</p><p className="truncate text-xs text-muted-foreground">{job.brief}</p></div>
        <LoopStatusBadge status={job.status} />
        {canCancel && <Button variant="outline" size="sm" onClick={() => setConfirmCancel(true)} disabled={busy}>Cancel loop</Button>}
        {canRetry && <Button variant="outline" size="sm" onClick={() => void act('retry', { action: 'retry' })} disabled={busy}>Retry loop</Button>}
      </header>
      {loadingDetail && !detail ? <div className="p-5 text-sm text-muted-foreground" role="status">Loading loop details…</div> : error && !detail ? <div className="m-4 rounded-md border border-destructive/30 p-4 text-sm" role="alert"><p>Could not load loop details.</p><p className="mt-1 text-muted-foreground">{error}</p><Button className="mt-3" size="sm" variant="outline" onClick={() => void refreshDetail()}>Try again</Button></div> : <Tabs value={tab} onValueChange={(next) => { if (next) setTab(next) }} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList variant="line" className="w-full justify-start rounded-none border-b border-border bg-background px-3">
          <TabsTrigger value="overview"><Sparkles className="mr-1 size-3.5" /> Overview</TabsTrigger>
          <TabsTrigger value="rounds"><ListChecks className="mr-1 size-3.5" /> Rounds</TabsTrigger>
          <TabsTrigger value="draft"><FileDiff className="mr-1 size-3.5" /> Draft</TabsTrigger>
          <TabsTrigger value="handback"><BookOpenText className="mr-1 size-3.5" /> Handback</TabsTrigger>
          <TabsTrigger value="log"><ScrollText className="mr-1 size-3.5" /> Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="min-h-0 flex-1 overflow-auto p-4">
          <div className="space-y-4">
            <section><h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Loop brief</h3><p className="mt-1 whitespace-pre-wrap text-sm">{job.brief}</p></section>
            <Separator />
            <dl className="grid grid-cols-2 gap-3 text-sm"><div><dt className="text-xs text-muted-foreground">Artifact type</dt><dd>{job.artifactType}</dd></div><div><dt className="text-xs text-muted-foreground">Review cap</dt><dd>{job.roundCap} rounds</dd></div><div><dt className="text-xs text-muted-foreground">Schedule</dt><dd>{job.nextRunAt ? new Date(job.nextRunAt).toLocaleString() : 'Started immediately'}</dd></div><div><dt className="text-xs text-muted-foreground">Stop reason</dt><dd>{job.stopReason ?? handback?.stoppingReason ?? (isLive ? 'In progress' : '—')}</dd></div></dl>
            {pendingInput && <NeedsInputCard needsInput={handback?.needsInput} value={answer} onChange={setAnswer} onResume={() => void act('resume', { answer })} onCancel={() => void act('cancel')} busy={busy} error={error} />}
            {!pendingInput && error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          </div>
        </TabsContent>
        <TabsContent value="rounds" className="min-h-0 flex-1 overflow-auto p-4">
          <div className="space-y-3">
            {events.filter((event) => event.type === 'round_started' || event.type === 'spawn_done').map((event) => <EventRow key={event.seq} event={event} />)}
            {events.filter((event) => event.type === 'round_started' || event.type === 'spawn_done').length === 0 && <p className="text-sm text-muted-foreground">Round and reviewer reports will appear here.</p>}
          </div>
        </TabsContent>
        <TabsContent value="draft" className="min-h-0 flex-1 p-0">
          {draft ? <DiffPane
            original={stalePreview?.source ?? draft.currentSource}
            proposed={cleanRead ? cleanReadMarkdown(stalePreview?.content ?? (draft.stale ? draft.previewContent : draft.content), { mode: 'prose' }) : stalePreview?.content ?? (draft.stale ? draft.previewContent : draft.content)}
            title={draft.path}
            stale={Boolean(stalePreview) || draft.stale}
            conflicts={stalePreview?.conflicts ?? draft.conflicts}
            error={error}
            invalidDraft={draft.invalidDraft}
            cleanReadEnabled={cleanRead}
            onToggleCleanRead={() => setCleanRead((enabled) => !enabled)}
            readOnly={!canReject}
            onReject={canReject ? () => void act('reject') : undefined}
            onAccept={job.status === 'ready' && !stalePreview && !draft.stale ? () => void act('accept') : undefined}
            onConfirmStale={job.status === 'ready' && (Boolean(stalePreview) || draft.stale) ? () => void act('accept/confirm', { expectedCurrentHash: stalePreview?.currentSourceHash ?? draft.currentSourceHash }) : undefined}
            onPreviewRefresh={async () => {
              const preview = await apiFetch(`${API_BASE}/api/loops/${encodeURIComponent(initialJob.id)}/draft?linked_workspace_dir=${encodeURIComponent(workspace.linked_workspace_dir ?? '')}`)
              if (!preview.ok) return
              const current = await readLoopDraft(preview)
              if (!current) throw new Error('Could not refresh the merge preview.')
              setStalePreview({ content: current.previewContent, conflicts: current.conflicts, currentSourceHash: current.currentSourceHash, source: current.currentSource })
              setError(null)
            }}
          /> : <div className="p-6 text-sm text-muted-foreground">The loop draft is being prepared or is unavailable.</div>}
        </TabsContent>
        <TabsContent value="handback" className="min-h-0 flex-1 overflow-auto p-4">
          <HandbackView handback={handback} jobStatus={job.status} busy={busy} onAccept={() => setTab('draft')} onReject={() => void act('reject')} error={error} />
        </TabsContent>
        <TabsContent value="log" className="min-h-0 flex-1 overflow-auto p-3">
          <div className="space-y-1" ref={logEndRef}>
            <GroupedEventView events={events} />
            {events.length === 0 && <p className="text-sm text-muted-foreground">Activity appears as the loop runs.</p>}
          </div>
        </TabsContent>
      </Tabs>}
      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this writing loop?</AlertDialogTitle>
            <AlertDialogDescription>The current run will stop. Its hidden draft remains separate from your document; you can reject it or retry where allowed.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep running</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { setConfirmCancel(false); void act('cancel') }}>Cancel loop</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function isLoopDetailPayload(value: unknown): value is LoopDetailPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const payload = value as Record<string, unknown>
  if (!payload.job || typeof payload.job !== 'object' || Array.isArray(payload.job)) return false
  const job = payload.job as Record<string, unknown>
  return typeof job.id === 'string' && typeof job.artifactPath === 'string'
    && (payload.draft === null || (Boolean(payload.draft) && typeof payload.draft === 'object'))
    && (payload.handback === null || (Boolean(payload.handback) && typeof payload.handback === 'object'))
}

async function readLoopDraft(response: Response): Promise<LoopDraft | null> {
  const value: unknown = await response.json().catch(() => null)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const draft = value as Record<string, unknown>
  if (typeof draft.content !== 'string' || typeof draft.base !== 'string'
    || typeof draft.currentSource !== 'string' || typeof draft.currentSourceHash !== 'string'
    || typeof draft.previewContent !== 'string' || typeof draft.path !== 'string'
    || typeof draft.stale !== 'boolean' || typeof draft.conflicts !== 'number') return null
  return { ...draft, invalidDraft: draft.invalidDraft === true } as unknown as LoopDraft
}

async function responseError(response: Response, fallback: string): Promise<Error> {
  const value: unknown = await response.json().catch(() => null)
  if (value && typeof value === 'object' && !Array.isArray(value) && typeof (value as Record<string, unknown>).detail === 'string') {
    return new Error(String((value as Record<string, unknown>).detail))
  }
  return new Error(`${fallback} (${response.status}).`)
}



function NeedsInputCard({ needsInput, value, onChange, onResume, onCancel, busy, error }: { needsInput?: Handback['needsInput']; value: string; onChange: (value: string) => void; onResume: () => void; onCancel: () => void; busy: boolean; error: string | null }) {
  return <section className="rounded-md border border-amber-500/40 bg-amber-500/5 p-4"><h3 className="text-sm font-semibold">The loop needs a decision</h3><p className="mt-1 text-sm">{needsInput?.question ?? 'A material choice is blocking the next step.'}</p>{!!needsInput?.options?.length && <div className="mt-2 flex flex-wrap gap-2">{needsInput.options.map((option) => <Button key={option} type="button" size="sm" variant="outline" onClick={() => onChange(option)}>{option}</Button>)}</div>}<Textarea aria-label="Answer for the loop" className="mt-3" value={value} onChange={(event) => onChange(event.target.value)} rows={3} placeholder="Write your answer or choose an option above…" /><div className="mt-3 flex justify-end gap-2"><Button variant="outline" onClick={onCancel} disabled={busy}>Cancel loop</Button><Button onClick={onResume} disabled={busy || !value.trim()}>Resume loop</Button></div>{error && <p className="mt-2 text-xs text-destructive" role="alert">{error}</p>}</section>
}

function HandbackView({ handback, jobStatus, busy, onAccept, onReject, error }: { handback: Handback | null; jobStatus: string; busy: boolean; onAccept: () => void; onReject: () => void; error: string | null }) {
  return <div className="space-y-5">
    {!handback ? <p className="text-sm text-muted-foreground">The loop handback is not available yet.</p> : <>
      <section><h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Outcome</h3><p className="mt-1 text-sm">Stopped because: <strong>{handback.stoppingReason}</strong> · {handback.roundsCompleted} review rounds completed.</p></section>
      <section><h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Changes by round</h3><ul className="mt-1 list-inside list-disc space-y-1 text-sm">{(handback.changesByRound ?? []).map((change, i) => <li key={i}>{change}</li>)}{!handback.changesByRound?.length && <li className="list-none text-muted-foreground">No round summary supplied.</li>}</ul></section>
      <section><h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Open defects</h3><div className="mt-2 space-y-2">{(handback.openDefects ?? []).map((defect, i) => <div key={i} className="rounded border border-border p-3 text-sm"><p>{defect.defect}</p>{defect.consequence && <p className="mt-1 text-xs text-muted-foreground">Consequence: {defect.consequence}</p>}<div className="mt-2 flex flex-wrap gap-1">{(defect.options ?? []).map((option) => <span key={option} className="rounded bg-muted px-2 py-1 text-xs">{option}</span>)}</div></div>)}{!handback.openDefects?.length && <p className="text-sm text-muted-foreground">No open defects were reported.</p>}</div></section>
      {!!handback.authorDecisions?.length && <section><h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Author decisions</h3>{handback.authorDecisions.map((decision, i) => <div key={i} className="mt-2 rounded border p-3 text-sm"><p>{decision.question}</p><p className="mt-1 text-xs text-muted-foreground">Options: {decision.options.join(' · ')}</p></div>)}</section>}
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {jobStatus === 'ready' && <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4"><Button variant="outline" onClick={onReject} disabled={busy}>Reject draft</Button><Button onClick={onAccept} disabled={busy}>Review diff and accept…</Button></div>}
  </div>
}

function StatusDot({ status }: { status: 'running' | 'done' | 'error' | undefined }) {
  if (status === 'error') return <span className="size-1.5 rounded-full bg-destructive" />
  if (status === 'done') return <span className="size-1.5 rounded-full bg-green-500" />
  if (status === 'running') return <span className="size-1.5 animate-pulse rounded-full bg-amber-400" />
  return null
}

function statusTone(status: string | undefined): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'error') return 'destructive'
  if (status === 'done') return 'default'
  if (status === 'running') return 'secondary'
  return 'outline'
}

function EventRow({ event }: { event: LoopEvent }) {
  const parsedAt = new Date(event.at)
  const timestamp = Number.isNaN(parsedAt.getTime()) ? event.at : parsedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })
  const status = event.payload.status as string | undefined
  const spawnId = event.payload.spawnId as string | undefined
  const role = event.payload.role as string | undefined
  return (
    <div className="grid grid-cols-[5rem_8rem_minmax(0,1fr)] gap-2 rounded px-2 py-1.5 font-mono text-[11px] odd:bg-muted/30">
      <time className="text-muted-foreground">{timestamp}</time>
      <span className="font-medium capitalize">{event.type.replaceAll('_', ' ')}</span>
      <span className="truncate text-muted-foreground">
        {role && <><Badge variant={statusTone(status)} className="mr-1">{role}</Badge></>}
        {spawnId && <Badge variant="outline" className="mr-1 text-xs">#{spawnId.slice(0, 6)}</Badge>}
        {status && <StatusDot status={status as 'running' | 'done' | 'error'} />}
        {Object.entries(event.payload)
          .filter(([key]) => !['role', 'spawnId', 'status', 'callId', 'durationMs', 'error', 'argsSummary', 'blind', 'ok', 'reason'].includes(key))
          .map(([key, value]) => `${key}: ${String(value)}`)
          .join(' · ')}
        {event.payload.argsSummary && <span className="ml-1 text-muted-foreground/80">({String(event.payload.argsSummary)})</span>}
        {event.payload.error && <span className="ml-1 text-destructive">error: {String(event.payload.error)}</span>}
      </span>
    </div>
  )
}

/** Group events into rows, merging tool_started/tool_finished by callId and
 * spawn_started/spawn_done by spawnId. The newest event in each group wins.
 * Standalone events (round_started, status, handback, etc.) pass through. */
function GroupedEventView({ events }: { events: LoopEvent[] }) {
  const rows = groupEvents(events)
  return <>{rows.map((event) => <EventRow key={event.seq} event={event} />)}</>
}

